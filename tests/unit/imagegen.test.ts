import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import { existsSync } from "node:fs"
import { type FileHandle, mkdtemp, open, readdir, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  ANIMATED_GIF_BUFFER,
  isolateEnvironment,
  JPEG_BUFFER,
  LOSSLESS_WEBP_BUFFER,
  LOSSY_WEBP_BUFFER,
  PNG_BASE64,
  PNG_BUFFER,
  rejectionOf,
  SVG_BUFFER,
  solidPng,
  WEBP_BUFFER,
} from "./fixtures"
import { v2Harness as create, ENVIRONMENT_KEY, FLAVOURS, type Flavour, imageResponse } from "./hosts"

// Exercise each tool that calls its provider over HTTP through the plugin.
// Wire-level request details live in codex.test.ts, openai-api.test.ts, nano-gpt.test.ts and gemini-api.test.ts.
isolateEnvironment()
const originalFetch = globalThis.fetch
let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "imagegen-"))
  // The reference image of the calls that edit.
  await Bun.write(path.join(dir, "ref.png"), PNG_BUFFER)
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  await rm(dir, { recursive: true, force: true })
})

function imagesResponse(b64Json: string): Response {
  return new Response(JSON.stringify({ created: 0, data: [{ b64_json: b64Json }] }))
}

function stubFetch(
  respond: (url: string, init: RequestInit) => Response | Promise<Response> = () => imagesResponse(PNG_BASE64),
) {
  const fetchMock = mock(async (url: string, init: RequestInit) => respond(url, init))
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

const matrix = FLAVOURS.flatMap((flavour) =>
  flavour.operations.map((operation) => [flavour.backend, operation.tool, flavour, operation] as const),
)

// The files the tests did not put there themselves.
const listed = async () => (await readdir(dir)).filter((name) => name !== "ref.png")

describe.each(matrix)("OpenCode 2 with the %s backend calling %s", (_backend, _tool, flavour, operation) => {
  const args = operation.args
  const createHarness = (directory: string) => create(directory, flavour, operation.tool)
  const stub = (respond: Parameters<typeof stubFetch>[0] = () => imageResponse(flavour, PNG_BUFFER)) =>
    stubFetch(respond)
  const respondWith = (bytes: Uint8Array) => () => imageResponse(flavour, bytes)
  const { body, entry, broken } = flavour.response
  const { formats } = operation

  test("saves the generated image under the host directory and reports it", async () => {
    const fetchMock = stub()
    const harness = await createHarness(dir)

    const result = await harness.execute(args)

    const savedPath = path.join(dir, "cat.png")
    expect(await readFile(savedPath)).toEqual(PNG_BUFFER)
    // PNG_BASE64 is a 1x1 image. The message reports the size of the saved image, not the requested size.
    expect(result).toEqual({
      message: `Generated image saved to ${savedPath}. The image is PNG, 1x1 pixels, alpha not measured (truncated PNG chunk).`,
      out: savedPath,
      versioned: false,
    })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(operation.url)
    expect((init.headers as Record<string, string>)[flavour.auth.header]).toBe(flavour.authorization)
  })

  test("saves all returned files in order and reports each file's actual format and dimensions", async () => {
    const fetchMock = stub(() => imageResponse(flavour, PNG_BUFFER, JPEG_BUFFER))
    const harness = await createHarness(dir)
    const result = await harness.execute(args)

    expect((await listed()).sort()).toEqual(["cat-1.jpg", "cat.png"])
    expect(await readFile(path.join(dir, "cat.png"))).toEqual(PNG_BUFFER)
    expect(await readFile(path.join(dir, "cat-1.jpg"))).toEqual(JPEG_BUFFER)
    expect(result.message).toContain(`${path.join(dir, "cat.png")}. The image is PNG, 1x1 pixels`)
    expect(result.message).toContain(`${path.join(dir, "cat-1.jpg")}. The image is JPEG, 3x2 pixels`)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test("keeps valid siblings around invalid fields, base64 and headers without exposing payloads", async () => {
    const entries = [
      broken,
      entry(PNG_BASE64),
      entry(`${PNG_BASE64}!SECRET`),
      entry(PNG_BUFFER.subarray(0, 16).toString("base64")),
      entry(JPEG_BUFFER.toString("base64")),
    ]
    const fetchMock = stub(() => Response.json(body(entries)))
    const harness = await createHarness(dir)
    const error = await rejectionOf(harness.execute(args))

    expect(error).toBeInstanceOf(Error)
    expect(error.message).toContain("Image 1:")
    expect(error.message).toMatch(/Image 3: .*base64/)
    expect(error.message).toMatch(/Image 4: .*malformed image\/png/)
    expect(error.message).toContain("Do not repeat")
    expect(error.message).not.toMatch(/SECRET|nothing was saved/i)
    for (const name of ["cat.png", "cat-1.jpg"]) expect(error.message).toContain(path.join(dir, name))
    expect((await listed()).sort()).toEqual(["cat-1.jpg", "cat.png"])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test("versions the output path when it already exists", async () => {
    stub()
    const harness = await createHarness(dir)
    await harness.execute(args)

    const second = await harness.execute(args)

    expect(second.out).toBe(path.join(dir, "cat-v2.png"))
    expect(second.versioned).toBe(true)
    expect(second.message).toContain(`The target path ${path.join(dir, "cat.png")} already existed`)
    expect(await readFile(path.join(dir, "cat.png"))).toEqual(PNG_BUFFER)
  })

  test.each(
    (
      [
        ["PNG", PNG_BUFFER, "png", "1x1", "png"],
        ["JPEG", JPEG_BUFFER, "jpg", "3x2", "jpeg"],
        ["WebP", WEBP_BUFFER, "webp", "3x2", "webp"],
        ["WebP", LOSSLESS_WEBP_BUFFER, "webp", "3x2", "webp"],
        ["WebP", LOSSY_WEBP_BUFFER, "webp", "3x2", "webp"],
      ] as const
    ).filter(([, , , , format]) => formats.includes(format)),
  )("saves native %s bytes with matching extension and dimensions", async (format, bytes, ext, size) => {
    stub(respondWith(bytes))
    const harness = await createHarness(dir)

    const result = await harness.execute({ ...args, out: "nested/image" })

    expect(result.out).toBe(path.join(dir, `nested/image.${ext}`))
    expect(await readFile(path.join(dir, `nested/image.${ext}`))).toEqual(bytes)
    expect(result.versioned).toBe(false)
    expect(result.message).toContain(`The image is ${format}, ${size} pixels`)
    expect(result.message).toContain(`was adjusted to ${result.out} to match the ${format} bytes`)
    expect(result.message).not.toContain("already existed")
  })

  test.each(
    (
      [
        ["image.jpg", PNG_BUFFER, "image.png", ["png"]],
        ["image.jpeg", WEBP_BUFFER, "image.webp", ["webp"]],
        ["image.PNG", JPEG_BUFFER, "image.jpg", ["jpeg"]],
        ["image.webp", PNG_BUFFER, "image.png", ["png", "webp"]],
        ["image.JPEG", JPEG_BUFFER, "image.JPEG", ["jpeg"]],
        ["image.JPG", JPEG_BUFFER, "image.JPG", ["jpeg"]],
        ["image.PNG", PNG_BUFFER, "image.PNG", ["png"]],
        ["image.WEBP", WEBP_BUFFER, "image.WEBP", ["webp"]],
        ["image.data", JPEG_BUFFER, "image.data.jpg", ["jpeg"]],
      ] as const
    ).filter(([, , , needs]) => needs.every((format) => formats.includes(format))),
  )("adjusts or preserves %s according to the bytes", async (out, bytes, target) => {
    stub(respondWith(bytes))
    await Bun.write(path.join(dir, "session/ref.png"), PNG_BUFFER)
    const harness = await createHarness(path.join(dir, "session"))

    const result = await harness.execute({ ...args, out: path.join(dir, out) })

    expect(result.out).toBe(path.join(dir, target))
    expect(result.versioned).toBe(false)
    expect(await readFile(path.join(dir, target))).toEqual(bytes)
    expect(result.message.includes("was adjusted")).toBe(out !== target)
  })

  test("versions the format-adjusted target, distinguishing extension adjustment from collision", async () => {
    stub(respondWith(JPEG_BUFFER))
    const harness = await createHarness(dir)
    // The requested path and both earlier JPEG targets belong to existing outputs.
    for (const file of ["cat.png", "cat.jpg", "cat-v2.jpg"]) await Bun.write(path.join(dir, file), PNG_BUFFER)

    const result = await harness.execute(args)

    expect(result.out).toBe(path.join(dir, "cat-v3.jpg"))
    expect(result.versioned).toBe(true)
    expect(await readFile(path.join(dir, "cat-v3.jpg"))).toEqual(JPEG_BUFFER)
    expect(result.message).toContain(`was adjusted to ${path.join(dir, "cat.jpg")} to match the JPEG bytes`)
    expect(result.message).toContain(`The target path ${path.join(dir, "cat.jpg")} already existed`)
    for (const file of ["cat.png", "cat.jpg", "cat-v2.jpg"]) {
      expect(await readFile(path.join(dir, file))).toEqual(PNG_BUFFER)
    }
  })

  test("an existing requested path alone does not cause collision versioning after extension adjustment", async () => {
    stub(respondWith(JPEG_BUFFER))
    const harness = await createHarness(dir)
    await Bun.write(path.join(dir, "cat.png"), PNG_BUFFER)

    const result = await harness.execute(args)

    expect(result.out).toBe(path.join(dir, "cat.jpg"))
    expect(result.versioned).toBe(false)
    expect(await readFile(path.join(dir, "cat.png"))).toEqual(PNG_BUFFER)
  })

  // GIF and SVG are saved only by the tools that declare them; every other image tool refuses both like any other
  // unsupported type.
  const formatRows = (
    [
      [
        "GIF",
        "gif",
        ANIMATED_GIF_BUFFER,
        "GIF, 3x2 pixels (the header's logical screen size; frames and animation are not checked)",
      ],
      [
        "SVG",
        "svg",
        SVG_BUFFER,
        "SVG, a vector document with viewBox 0 0 24 12, width 240 and height 120 (vector units, not pixels)",
      ],
    ] as const
  ).flatMap(([format, ext, bytes, description]) => {
    const request = operation.formatRequests[ext]
    return request ? [[format, request.args, request.sent, bytes, ext, description] as const] : []
  })
  if (formatRows.length) {
    test.each(formatRows)(
      "requests %s output and saves the native bytes with a matching extension",
      async (format, requested, sent, bytes, ext, description) => {
        const fetchMock = stub(respondWith(bytes))
        const harness = await createHarness(dir)

        const result = await harness.execute({ ...args, ...requested, out: "nested/image" })

        // The host carries the format controls into the request; each backend's suite owns the exact body.
        expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toMatchObject(sent)
        expect(result.out).toBe(path.join(dir, `nested/image.${ext}`))
        expect(await readFile(path.join(dir, `nested/image.${ext}`))).toEqual(bytes)
        expect(result.versioned).toBe(false)
        expect(result.message).toContain(`The image is ${description}.`)
        expect(result.message).toContain(`was adjusted to ${result.out} to match the ${format} bytes`)
      },
    )
  }

  const gifOrSvgPaths = (
    [
      ["image.png", SVG_BUFFER, "image.svg", "svg"],
      ["image.svg", PNG_BUFFER, "image.png", "svg"],
      ["image.gif", JPEG_BUFFER, "image.jpg", "gif"],
      ["image.webp", ANIMATED_GIF_BUFFER, "image.gif", "gif"],
      ["image.SVG", SVG_BUFFER, "image.SVG", "svg"],
      ["image.GIF", ANIMATED_GIF_BUFFER, "image.GIF", "gif"],
      ["image.vector", SVG_BUFFER, "image.vector.svg", "svg"],
    ] as const
  ).filter(([, , , format]) => formats.includes(format))
  if (gifOrSvgPaths.length) {
    test.each(gifOrSvgPaths)(
      "adjusts or preserves %s according to the GIF or SVG bytes",
      async (out, bytes, target) => {
        stub(respondWith(bytes))
        const harness = await createHarness(dir)

        const result = await harness.execute({ ...args, out })

        expect(result.out).toBe(path.join(dir, target))
        expect(result.versioned).toBe(false)
        expect(await readFile(path.join(dir, target))).toEqual(bytes)
      },
    )
  }

  // The OpenAI Images API can report background transparent for an SVG whose canvas is filled. The plugin renders no
  // SVG, so a filled and an unfilled document get the same statement: neither verified transparent nor reported opaque.
  if (flavour.backend === "openai-api") {
    const svgDocument = (body: string) =>
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8">${body}<circle cx="4" cy="4" r="2"/></svg>`,
      )
    test.each([
      ["a cream canvas rectangle", svgDocument('<rect width="8" height="8" fill="#f5ecd7"/>')],
      ["no background shape", svgDocument("")],
    ])("says a saved SVG with %s has unverified transparency despite the provider's report", async (_case, bytes) => {
      stub(() =>
        Response.json({
          background: "transparent",
          output_format: "svg",
          data: [{ b64_json: bytes.toString("base64") }],
        }),
      )
      const harness = await createHarness(dir)

      const result = await harness.execute({ ...args, output_format: "svg", out: "emblem.svg" })

      expect(await readFile(path.join(dir, "emblem.svg"))).toEqual(bytes)
      expect(result.message).toBe(
        `Generated image saved to ${path.join(dir, "emblem.svg")}. ` +
          "The image is SVG, a vector document with viewBox 0 0 8 8 (vector units, not pixels). " +
          "Its background transparency is not verified: the plugin does not render SVG, and a provider-reported background does not establish it. " +
          "Render the saved file on light and dark backgrounds and look for a background rectangle or fill. " +
          "Provider reported: background transparent, format svg.",
      )
    })
  }

  test("treats optional arguments that are null as omitted", async () => {
    const fetchMock = stub()
    const harness = await createHarness(dir)
    // Some models fill unused optional arguments with null.
    await harness.execute({ ...args, ...operation.nulls })

    expect(fetchMock.mock.calls[0][0]).toBe(operation.url)
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string)
    expect(body).toMatchObject(operation.nullBody)
    for (const field of operation.absentWhenNull) expect(body).not.toHaveProperty(field)
  })

  test("an inline preview request changes the result only, never the provider request", async () => {
    const fetchMock = stub()
    const harness = await createHarness(dir)

    await harness.execute(args)
    await harness.execute({ ...args, preview: true, out: "previewed.png" })

    const [plain, previewed] = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body as string))
    expect(previewed).toEqual(plain)
  })

  const TRANSPARENCY_WARNING =
    'Warning: background "transparent" was requested, but the saved PNG has no transparent pixels.'
  test.each([
    ["a fully opaque RGBA PNG", true, solidPng(2, 2, 255), true],
    ["an RGB PNG without alpha", true, solidPng(2, 2), true],
    ["a fully transparent PNG", true, solidPng(2, 2, 0), false],
    ["an opaque PNG without a transparent request", false, solidPng(2, 2, 255), false],
  ] as const)(
    "reports whether a requested transparent background is missing for %s",
    async (_name, transparent, bytes, warns) => {
      stub(respondWith(bytes))
      const harness = await createHarness(dir)

      const result = await harness.execute(transparent ? operation.transparentArgs : args)

      expect(result.message.includes(TRANSPARENCY_WARNING)).toBe(warns)
    },
  )

  test.each(operation.invalid)(
    "rejects %s before asking permission or calling the backend",
    async (_name, invalid, message) => {
      const fetchMock = stub()
      const harness = await createHarness(dir)

      await expect(harness.execute(invalid)).rejects.toThrow(message)

      expect(harness.permissionRequests).toHaveLength(0)
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  test("asks permission once for the whole operation before calling the backend", async () => {
    const harness = await createHarness(dir)
    const fetchMock = stubFetch(() => {
      expect(harness.permissionRequests).toHaveLength(1)
      return imageResponse(flavour, PNG_BUFFER)
    })

    await harness.execute(args)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(harness.permissionRequests).toHaveLength(1)
  })

  test("a denied permission stops before credentials, reference images or the backend are touched", async () => {
    if (flavour.key) process.env[flavour.key.variable] = ""
    const fetchMock = stub()
    const harness = await createHarness(dir)
    harness.denyPermission(new Error("denied by the host"))

    // The reference image does not exist: reading it first would fail with a different error. A tool that takes no
    // references has none to read.
    const act = harness.execute(operation.tool === "imageedit" ? { ...args, images: ["missing.png"] } : args)

    await expect(act).rejects.toThrow("denied by the host")
    expect(fetchMock).not.toHaveBeenCalled()
    expect(existsSync(path.join(dir, "cat.png"))).toBe(false)
  })

  test("does nothing when the call is cancelled before it starts", async () => {
    const fetchMock = stub()
    const harness = await createHarness(dir)
    const controller = new AbortController()
    controller.abort(new Error("stopped before start"))

    const act = harness.execute(args, controller.signal)

    await expect(act).rejects.toThrow("stopped before start")
    expect(harness.permissionRequests).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("cancelling during the provider request rejects without retrying or saving", async () => {
    const controller = new AbortController()
    const fetchMock = stub(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason))
          controller.abort(new Error("stopped during request"))
        }),
    )
    const harness = await createHarness(dir)

    const act = harness.execute(args, controller.signal)

    await expect(act).rejects.toThrow("stopped during request")
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // The cancellation reaches the request itself, so the transport stops too.
    expect(fetchMock.mock.calls[0][1].signal?.aborted).toBe(true)
    expect(await listed()).toEqual([])
  })

  test("does not save an image whose request finished after cancellation", async () => {
    const controller = new AbortController()
    const fetchMock = stub(() => {
      controller.abort(new Error("stopped after response"))
      return imageResponse(flavour, PNG_BUFFER)
    })
    const harness = await createHarness(dir)

    const act = harness.execute(args, controller.signal)

    await expect(act).rejects.toThrow("stopped after response")
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await listed()).toEqual([])
  })

  test("propagates a provider failure once, without saving or trying another backend", async () => {
    const fetchMock = stubFetch(() => new Response("upstream boom", { status: 500 }))
    const harness = await createHarness(dir)

    const act = harness.execute(args)

    await expect(act).rejects.toThrow(operation.failure)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await listed()).toEqual([])
  })

  test("keeps the cancellation reason when the call is cancelled while a failed response is read", async () => {
    const controller = new AbortController()
    const fetchMock = stubFetch(
      (_url, init) =>
        new Response(
          new ReadableStream({
            start(stream) {
              init.signal?.addEventListener("abort", () => stream.error(init.signal?.reason))
              controller.abort(new Error("stopped while reading the failure"))
            },
          }),
          { status: 500 },
        ),
    )
    const harness = await createHarness(dir)

    await expect(harness.execute(args, controller.signal)).rejects.toThrow("stopped while reading the failure")

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await listed()).toEqual([])
  })

  test("refuses a successful response that is not JSON, once, without quoting it", async () => {
    // The runtime's JSON parser quotes an unexpected identifier such as SECRET in its own message.
    const fetchMock = stubFetch(() => new Response("SECRET sk-secret https://secret.example/?sig=1"))
    const harness = await createHarness(dir)

    const error = (await harness.execute(args).catch((caught: Error) => caught)) as Error

    expect(error).toBeInstanceOf(Error)
    expect(error.message).toContain("not JSON")
    expect(error.message.length).toBeLessThan(400)
    expect(error.message).not.toMatch(/secret|SECRET|https:/)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await listed()).toEqual([])
  })

  const zeroWidthPng = Buffer.from(PNG_BUFFER)
  zeroWidthPng.writeUInt32BE(0, 16)
  const zeroWidthGif = Buffer.from(ANIMATED_GIF_BUFFER)
  zeroWidthGif.writeUInt16LE(0, 6)
  // One SVG for each way inspectSvg refuses (a refused form, a parser error, the root geometry); output-image.test.ts
  // covers the reasons themselves.
  const svgRefusal = (reason: string) => `the backend returned an SVG this plugin will not save: ${reason}`
  const svgBytes = (markup: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"${markup}</svg>`)
  // Each format is refused as unsupported when the tool does not save it, and checked for malformed bytes when it does.
  const gifCases: Array<[string, Buffer, string]> = formats.includes("gif")
    ? [
        ["truncated GIF", ANIMATED_GIF_BUFFER.subarray(0, 8), "malformed image/gif"],
        ["zero GIF width", zeroWidthGif, "malformed image/gif"],
      ]
    : [["GIF", ANIMATED_GIF_BUFFER, "unsupported image type (image/gif)"]]
  const svgCases: Array<[string, Buffer, string]> = formats.includes("svg")
    ? [
        [
          "an SVG with a script",
          svgBytes(' viewBox="0 0 1 1"><script>fetch("https://secret.example/?sig=SECRET")</script>'),
          svgRefusal("it contains a <script> element"),
        ],
        [
          "malformed SVG markup",
          svgBytes(' viewBox="0 0 1 1"><g secret="SECRET">'),
          svgRefusal("it is not well-formed XML"),
        ],
        [
          "an SVG without a size",
          svgBytes('><rect width="1" height="1"/>'),
          svgRefusal("its root has neither a viewBox nor a positive width and height"),
        ],
      ]
    : [
        [
          "SVG",
          Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>'),
          "unsupported image type (unknown)",
        ],
        ["SVG with an XML declaration", SVG_BUFFER, "unsupported image type (application/xml)"],
      ]
  const webpCases: Array<[string, Buffer, string]> = formats.includes("webp")
    ? [
        ["truncated VP8X WebP", WEBP_BUFFER.subarray(0, 16), "malformed image/webp"],
        ["truncated VP8 WebP", LOSSY_WEBP_BUFFER.subarray(0, 29), "malformed image/webp"],
        ["truncated VP8X dimensions", WEBP_BUFFER.subarray(0, 29), "malformed image/webp"],
        ["truncated VP8L WebP", Buffer.from("5249464608000000574542505650384c", "hex"), "malformed image/webp"],
        ["truncated VP8L dimensions", LOSSLESS_WEBP_BUFFER.subarray(0, 24), "malformed image/webp"],
      ]
    : [["WebP", WEBP_BUFFER, "unsupported image type (image/webp)"]]
  test.each([
    ["unknown bytes", Buffer.from("https://secret.example/?sig=SECRET sk-secret"), "unsupported image type (unknown)"],
    ...gifCases,
    ...svgCases,
    ...webpCases,
    ["truncated PNG", PNG_BUFFER.subarray(0, 16), "malformed image/png"],
    ["truncated JPEG", JPEG_BUFFER.subarray(0, 20), "malformed image/jpeg"],
    ["zero PNG width", zeroWidthPng, "malformed image/png"],
  ])("saves nothing, not even the output directory, for %s", async (_name, bytes, diagnostic) => {
    const fetchMock = stub(respondWith(bytes))
    const harness = await createHarness(dir)

    const error = (await harness.execute({ ...args, out: "nested/cat.png" }).catch((caught: Error) => caught)) as Error

    expect(error).toBeInstanceOf(Error)
    expect(error.message).toContain(diagnostic)
    expect(error.message.length).toBeLessThan(400)
    expect(error.message).not.toMatch(/secret|SECRET|https:/)
    if (flavour.chargeNote) expect(error.message).toContain(`The image was not saved. ${flavour.chargeNote}`)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await listed()).toEqual([])
  })

  // Buffer.from decodes an array or a serialized Buffer, so the PNG bytes below would pass the format check if the
  // response boundary accepted them. An empty image would otherwise write a 0-byte file.
  const malformedResponses: Array<[string, unknown]> = [
    ["no image", body([])],
    ["an empty image", body([entry("")])],
    ["a null body", null],
    ["a numeric array of PNG bytes", body([entry([...PNG_BUFFER])])],
    ["a serialized Buffer of PNG bytes", body([entry({ type: "Buffer", data: [...PNG_BUFFER] })])],
  ]
  test.each(malformedResponses)(
    "rejects %s from the backend after one request, saving nothing, not even the output directory",
    async (_name, body) => {
      const fetchMock = stubFetch(() => new Response(JSON.stringify(body)))
      const harness = await createHarness(dir)

      const act = harness.execute({ ...args, out: "nested/cat.png" })

      await expect(act).rejects.toThrow(operation.unusableResponse)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(await listed()).toEqual([])
    },
  )
})

describe.each(FLAVOURS)("reference images through OpenCode 2 with the $backend backend", (flavour) => {
  const stub = (respond: Parameters<typeof stubFetch>[0] = () => imageResponse(flavour, PNG_BUFFER)) =>
    stubFetch(respond)
  test.each(
    (
      [
        ["JPEG", JPEG_BUFFER, "image/jpeg", "jpeg"],
        ["WebP", WEBP_BUFFER, "image/webp", "webp"],
      ] as const
    ).filter(([, , , format]) => flavour.operations[0].formats.includes(format)),
  )("chains the returned %s output path into the next edit", async (_format, bytes, mime) => {
    const fetchMock = stub(() => imageResponse(flavour, bytes))
    const [generation, edit] = flavour.operations
    const generator = await create(dir, flavour, generation.tool)
    const editor = await create(dir, flavour, edit.tool)
    const generated = await generator.execute(generation.args)
    if (typeof generated.out !== "string") throw new Error("the image tool returned no saved path")

    await editor.execute({ ...edit.args, images: [generated.out], out: "edit.png" })

    const body = JSON.parse(fetchMock.mock.calls[1][1].body as string)
    expect(flavour.editReferences(body)).toEqual([`data:${mime};base64,${bytes.toString("base64")}`])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  test("are sent to the editing endpoint in the order given", async () => {
    const fetchMock = stub()
    const second = Buffer.concat([PNG_BUFFER, Buffer.from("trailer")])
    await Bun.write(path.join(dir, "first.png"), PNG_BUFFER)
    await Bun.write(path.join(dir, "second.png"), second)
    const edit = flavour.operations[1]
    const harness = await create(dir, flavour, edit.tool)

    await harness.execute({ ...edit.args, images: ["first.png", "second.png"] })

    expect(fetchMock.mock.calls[0][0]).toBe(edit.url)
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string)
    expect(flavour.editReferences(body)).toEqual([
      `data:image/png;base64,${PNG_BASE64}`,
      `data:image/png;base64,${second.toString("base64")}`,
    ])
  })

  const REFERENCE_URL = "https://cdn.example.com/ref.png?sig=token"
  // The download answers the reference URL; every other request is the provider's.
  const stubDownload = () =>
    stub((url) =>
      String(url).startsWith("https://cdn.example.com/")
        ? new Response(PNG_BUFFER)
        : imageResponse(flavour, PNG_BUFFER),
    )

  test("downloads an https reference after the tool permission and a webfetch permission, and sends it like a file", async () => {
    const edit = flavour.operations[1]
    const harness = await create(dir, flavour, edit.tool)
    const fetchMock = stubDownload()

    await harness.execute({ ...edit.args, images: [REFERENCE_URL] })

    expect(harness.permissionRequests).toHaveLength(2)
    expect(harness.webfetchUrls()).toEqual([REFERENCE_URL])
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([REFERENCE_URL, edit.url])
    const body = JSON.parse(fetchMock.mock.calls[1][1].body as string)
    expect(flavour.editReferences(body)).toEqual([`data:image/png;base64,${PNG_BASE64}`])
  })

  test("a denied webfetch permission stops before the download or the provider", async () => {
    const edit = flavour.operations[1]
    const harness = await create(dir, flavour, edit.tool)
    const fetchMock = stubDownload()
    harness.denyWebfetch(new Error("webfetch denied"))

    await expect(harness.execute({ ...edit.args, images: [REFERENCE_URL] })).rejects.toThrow("webfetch denied")

    expect(fetchMock).not.toHaveBeenCalled()
    expect(await listed()).toEqual([])
  })
})

const keyFlavours = FLAVOURS.filter((flavour) => flavour.key)
const codexFlavour = FLAVOURS.find((flavour) => flavour.backend === "codex") as Flavour

async function filePrototype(): Promise<FileHandle> {
  const probe = await open(os.devNull)
  await probe.close()
  return Object.getPrototypeOf(probe)
}

// Aborts `controller` as soon as the first saved file closes. Restore the returned spy in a finally block.
async function abortAfterFirstClose(controller: AbortController) {
  const prototype = await filePrototype()
  const close = prototype.close
  return spyOn(prototype, "close").mockImplementationOnce(async function (this: FileHandle) {
    await close.call(this)
    controller.abort(new Error("stopped after save"))
  })
}

// Fails the `failAt`-th file write with "disk full". Restore the returned spy in a finally block.
async function failWrite(failAt: number) {
  const prototype = await filePrototype()
  const write = prototype.writeFile
  let count = 0
  return spyOn(prototype, "writeFile").mockImplementation(async function (this: FileHandle, bytes) {
    if (++count === failAt) throw new Error("disk full")
    await write.call(this, bytes)
  })
}

describe("saving a batch through OpenCode 2", () => {
  test("cancellation as a file closes retains it and skips the next save", async () => {
    const controller = new AbortController()
    const data = [{ b64_json: PNG_BASE64 }, { b64_json: PNG_BASE64 }]
    stubFetch(() => Response.json({ data }))
    const harness = await create(dir, codexFlavour)
    const closing = await abortAfterFirstClose(controller)
    try {
      const act = harness.execute(codexFlavour.operations[0].args, controller.signal)
      const error = await rejectionOf(act)
      expect(error.message).toContain("stopped after save")
      expect(error.message).toContain(path.join(dir, "cat.png"))
      expect(await listed()).toEqual(["cat.png"])
    } finally {
      closing.mockRestore()
    }
  })

  test.each([1, 2])("a write failure on image %i leaves the other images in consecutive slots", async (failAt) => {
    const data = [PNG_BUFFER, JPEG_BUFFER, WEBP_BUFFER].map((bytes) => ({ b64_json: bytes.toString("base64") }))
    const fetchMock = stubFetch(() => Response.json({ data }))
    const harness = await create(dir, codexFlavour)
    const failing = await failWrite(failAt)
    try {
      const act = harness.execute(codexFlavour.operations[0].args)
      const error = await rejectionOf(act)
      expect(error.message).toContain(`Image ${failAt}: disk full`)
      const primary = failAt === 1 ? "cat.jpg" : "cat.png"
      for (const name of [primary, "cat-1.webp"]) expect(error.message).toContain(path.join(dir, name))
      expect((await listed()).sort()).toEqual(["cat-1.webp", primary])
      expect(await readFile(path.join(dir, "cat-1.webp"))).toEqual(WEBP_BUFFER)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      failing.mockRestore()
    }
  })
})

// A provider's companion text file, the Gemini API's Search Suggestions, is saved beside the first saved image after
// the images. The Gemini suite owns its content; these cases own how it is saved with a batch.
describe("saving a companion file through OpenCode 2", () => {
  const geminiFlavour = FLAVOURS.find((flavour) => flavour.backend === "gemini-api") as Flavour
  const args = { ...geminiFlavour.operations[0].args, grounding: "web" }
  const SUGGESTIONS = "<div>search chips</div>"
  const grounded = (images: Uint8Array[]) => () =>
    Response.json({
      candidates: [
        {
          content: { parts: images.map((bytes) => ({ inlineData: { mimeType: "image/png", data: base64(bytes) } })) },
          finishReason: "STOP",
          groundingMetadata: { searchEntryPoint: { renderedContent: SUGGESTIONS } },
        },
      ],
    })
  const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64")

  test("still saves the companion when cancellation arrives after an image was saved, and rejects with both paths", async () => {
    const controller = new AbortController()
    stubFetch(grounded([PNG_BUFFER, JPEG_BUFFER]))
    const harness = await create(dir, geminiFlavour)
    const closing = await abortAfterFirstClose(controller)
    try {
      const error = await rejectionOf(harness.execute(args, controller.signal))

      expect(error.message).toContain("Cancelled: stopped after save")
      expect(error.message).toContain(path.join(dir, "cat.png"))
      expect(error.message).toContain(`saved to ${path.join(dir, "cat.search.html")}`)
      expect((await listed()).sort()).toEqual(["cat.png", "cat.search.html"])
      expect(await readFile(path.join(dir, "cat.search.html"), "utf8")).toBe(SUGGESTIONS)
    } finally {
      closing.mockRestore()
    }
  })

  test("rejects with the saved image path when the companion cannot be written", async () => {
    stubFetch(grounded([PNG_BUFFER]))
    const harness = await create(dir, geminiFlavour)
    const failing = await failWrite(2)
    try {
      const error = await rejectionOf(harness.execute(args))

      expect(error.message).toContain(`Generated image saved to ${path.join(dir, "cat.png")}`)
      expect(error.message).toContain("Search Suggestions: disk full")
      expect(error.message).toContain("Do not repeat the call unchanged.")
      expect(await listed()).toEqual(["cat.png"])
    } finally {
      failing.mockRestore()
    }
  })

  test("names the companion after the first saved image when an earlier image failed", async () => {
    await Bun.write(path.join(dir, "cat.png"), "earlier")
    stubFetch(grounded([Buffer.from("not an image"), PNG_BUFFER]))
    const harness = await create(dir, geminiFlavour)

    const error = await rejectionOf(harness.execute(args))

    expect(error.message).toContain("Image 1: ")
    expect(error.message).toContain(`saved to ${path.join(dir, "cat-v2.search.html")}`)
    expect((await listed()).sort()).toEqual(["cat-v2.png", "cat-v2.search.html", "cat.png"])
  })
})

describe.each(keyFlavours)("API key source through OpenCode 2 with the $backend backend", (flavour) => {
  const { variable, saved } = flavour.key as NonNullable<Flavour["key"]>
  const args = flavour.operations[0].args
  const authorizations = (fetchMock: ReturnType<typeof stubFetch>) =>
    fetchMock.mock.calls.map(([, init]) => (init.headers as Record<string, string>)[flavour.auth.header])
  const stub = () => stubFetch(() => imageResponse(flavour, PNG_BUFFER))

  test(`uses ${variable} ahead of the saved key, and the next call after it changes`, async () => {
    const fetchMock = stub()
    const harness = await create(dir, flavour)

    process.env[variable] = ENVIRONMENT_KEY
    await harness.execute(args)
    process.env[variable] = "sk-rotated"
    await harness.execute({ ...args, out: "second.png" })
    delete process.env[variable]
    await harness.execute({ ...args, out: "third.png" })

    expect(authorizations(fetchMock)).toEqual([
      flavour.auth.value(ENVIRONMENT_KEY),
      flavour.auth.value("sk-rotated"),
      flavour.auth.value(saved),
    ])
  })

  test.each([
    ["is empty", "", "is set but empty"],
    ["cannot be an HTTP header value", "sk bad\nkey", "contains characters that cannot be sent in an HTTP header"],
  ])("fails when the variable %s, without using the saved key or sending a request", async (_name, value, message) => {
    const fetchMock = stub()
    const harness = await create(dir, flavour)
    process.env[variable] = value

    const error = await harness.execute(args).catch((caught: Error) => caught)

    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain(message)
    expect((error as Error).message).not.toContain("sk bad")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("a key that cannot be an HTTP header value fails before any reference image is read", async () => {
    const fetchMock = stub()
    const edit = flavour.operations[1]
    const harness = await create(dir, flavour, edit.tool)
    process.env[variable] = "sk bad\nkey"

    // The reference does not exist: reading it first would fail with a different error.
    const error = await harness.execute({ ...edit.args, images: ["missing.png"] }).catch((caught: Error) => caught)

    expect((error as Error).message).toBe(
      `The ${(flavour.key as NonNullable<Flavour["key"]>).label} key contains characters that cannot be sent in an HTTP header.`,
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("a rejected request is reported once, without a second request with the saved key", async () => {
    const fetchMock = stubFetch(() => new Response("denied", { status: 401 }))
    const harness = await create(dir, flavour)
    process.env[variable] = ENVIRONMENT_KEY

    await expect(harness.execute(args)).rejects.toThrow("401")

    expect(authorizations(fetchMock)).toEqual([flavour.auth.value(ENVIRONMENT_KEY)])
  })

  test("ignores the variable of every other backend", async () => {
    const fetchMock = stub()
    const harness = await create(dir, flavour)
    for (const other of keyFlavours) {
      if (other !== flavour) process.env[(other.key as NonNullable<Flavour["key"]>).variable] = ENVIRONMENT_KEY
    }

    await harness.execute(args)

    expect(authorizations(fetchMock)).toEqual([flavour.auth.value(saved)])
  })
})

describe("the Codex backend through OpenCode 2", () => {
  test("reports allowlisted response fields separately and omits the credential from warnings", async () => {
    stubFetch(() =>
      Response.json({
        data: [{ b64_json: PNG_BASE64 }],
        quality: "low",
        output_format: "jpeg",
        size: "SECRET",
        warnings: ["Default size applied", "The credential was tok"],
      }),
    )
    const harness = await create(dir, codexFlavour)
    const { message } = await harness.execute({ ...codexFlavour.operations[0].args, quality: "high" })
    expect(message).toContain("Provider reported: quality low, format jpeg.")
    expect(message).toContain("Requested quality high")
    expect(message).toContain("The image is PNG, 1x1 pixels")
    expect(message).toContain("Default size applied")
    expect(message).not.toMatch(/credential was tok|SECRET|does not report/)
  })

  test("ignores every image API key variable and keeps its ChatGPT sign-in", async () => {
    const fetchMock = stubFetch()
    const harness = await create(dir, codexFlavour)
    for (const flavour of keyFlavours)
      process.env[(flavour.key as NonNullable<Flavour["key"]>).variable] = ENVIRONMENT_KEY

    await harness.execute(codexFlavour.operations[0].args)

    expect(fetchMock.mock.calls[0][0]).toBe(codexFlavour.operations[0].url)
    expect(fetchMock.mock.calls.map(([, init]) => (init.headers as Record<string, string>).Authorization)).toEqual([
      codexFlavour.authorization,
    ])
  })
})

describe.each(FLAVOURS)("backend choice through OpenCode 2 with the $backend backend", (flavour) => {
  test("stays the backend the plugin loaded with when the variable changes later", async () => {
    const fetchMock = stubFetch(() => imageResponse(flavour, PNG_BUFFER))
    const harness = await create(dir, flavour)
    process.env.OC_MULTI_IMAGEGEN_BACKEND = flavour.backend === "codex" ? "openai-api" : "codex"

    await harness.execute(flavour.operations[0].args)

    expect(fetchMock.mock.calls[0][0]).toBe(flavour.operations[0].url)
  })
})

// The OpenAI Images API's imagegen_models asks OpenAI for the key's model list. It shares the image flow's order
// (validation, cancellation, permission, credential) but needs no session directory and touches no file. The exact
// request and the answer's wording are covered in openai-api.test.ts.
const openaiFlavour = FLAVOURS.find((flavour) => flavour.backend === "openai-api") as Flavour
const modelList = {
  object: "list",
  data: [{ id: "gpt-image-2.6-sunburst", object: "model", created: 1, owned_by: "system" }],
}

describe("the OpenAI model lookup through OpenCode 2", () => {
  const lookup = () => create(dir, openaiFlavour, "imagegen_models")

  test("asks permission once, then sends one GET with the image key and returns text, writing nothing", async () => {
    const harness = await lookup()
    const fetchMock = stubFetch(() => {
      expect(harness.permissionRequests).toHaveLength(1)
      return new Response(JSON.stringify(modelList))
    })

    const result = await harness.execute({})

    expect(result.message).toContain("- gpt-image-2.6-sunburst (default)")
    expect(result.out).toBeUndefined()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://api.openai.com/v1/models")
    expect(init.method).toBe("GET")
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer sk-images")
    expect(await listed()).toEqual([])
  })

  test("uses the environment key ahead of the saved one", async () => {
    const fetchMock = stubFetch(() => new Response(JSON.stringify(modelList)))
    const harness = await lookup()
    process.env.OC_MULTI_IMAGEGEN_OPENAI_API_KEY = ENVIRONMENT_KEY

    await harness.execute({})

    const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>
    expect(headers.Authorization).toBe(`Bearer ${ENVIRONMENT_KEY}`)
  })

  test.each([
    ["model with query", { model: "gpt-image-2.6-sunburst", query: "image" }, "model cannot be combined with query"],
    ["an unknown argument", { limit: 5 }, "limit"],
    ["an empty query", { query: "" }, "at query"],
  ])("rejects %s before asking permission or calling OpenAI", async (_name, invalid, message) => {
    const fetchMock = stubFetch()
    const harness = await lookup()

    await expect(harness.execute(invalid)).rejects.toThrow(message)

    expect(harness.permissionRequests).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("a denied permission stops before the credential or the network is touched", async () => {
    process.env.OC_MULTI_IMAGEGEN_OPENAI_API_KEY = ""
    const fetchMock = stubFetch()
    const harness = await lookup()
    harness.denyPermission(new Error("denied by the host"))

    await expect(harness.execute({})).rejects.toThrow("denied by the host")

    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("does nothing when the call is cancelled before it starts", async () => {
    const fetchMock = stubFetch()
    const harness = await lookup()
    const controller = new AbortController()
    controller.abort(new Error("stopped before start"))

    await expect(harness.execute({}, controller.signal)).rejects.toThrow("stopped before start")

    expect(harness.permissionRequests).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("cancelling during the request rejects with the reason, without retrying", async () => {
    const controller = new AbortController()
    const fetchMock = stubFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason))
          controller.abort(new Error("stopped during request"))
        }),
    )
    const harness = await lookup()

    await expect(harness.execute({}, controller.signal)).rejects.toThrow("stopped during request")

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][1].signal?.aborted).toBe(true)
  })

  test("does not answer when the list arrived after cancellation", async () => {
    const controller = new AbortController()
    stubFetch(() => {
      controller.abort(new Error("stopped after response"))
      return new Response(JSON.stringify(modelList))
    })
    const harness = await lookup()

    await expect(harness.execute({}, controller.signal)).rejects.toThrow("stopped after response")
  })

  test("propagates a rejected request once, with the key removed", async () => {
    process.env.OC_MULTI_IMAGEGEN_OPENAI_API_KEY = ENVIRONMENT_KEY
    const fetchMock = stubFetch(() => new Response(`{"error":"bad key ${ENVIRONMENT_KEY}"}`, { status: 401 }))
    const harness = await lookup()

    const error = (await harness.execute({}).catch((caught: Error) => caught)) as Error

    expect(error.message).toBe('openai-api models request failed: 401 {"error":"bad key [redacted]"}')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
