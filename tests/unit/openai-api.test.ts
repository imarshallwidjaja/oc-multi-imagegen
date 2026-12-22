import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { z } from "zod"
import type { ImageCredential, KeyCredential } from "../../src/credential"
import { readReferenceImages } from "../../src/input-image"
import { openaiApiBackend, openaiApiImageedit, openaiApiImagegen, openaiApiModels } from "../../src/openai-api"
import { lookUpOpenAiModels } from "../../src/openai-models"
import { isolateEnvironment, JPEG_BUFFER, PNG_BASE64, PNG_BUFFER, solidPng } from "./fixtures"
import { loadV2Tool } from "./hosts"

isolateEnvironment()

type GenerateArgs = z.output<typeof openaiApiImagegen.schema>
type EditArgs = z.output<typeof openaiApiImageedit.schema>

function imagesResponse(data: Array<{ b64_json: string }>): Response {
  return new Response(JSON.stringify({ created: 0, data }))
}

function generateArgs(overrides: Partial<GenerateArgs> = {}): GenerateArgs {
  return { prompt: "a cat", out: "cat.png", size: "1536x864", ...overrides }
}

function editArgs(overrides: Partial<EditArgs> = {}): EditArgs {
  return { prompt: "a cat", out: "cat.png", size: "1536x864", images: ["ref.png"], ...overrides }
}

const signal = new AbortController().signal
const key: KeyCredential = { type: "key", key: "sk-images" }

function callApi(args: GenerateArgs) {
  return openaiApiImagegen.request(key, args, signal)
}

function callEdit(args: EditArgs, dataUrls: string[]) {
  return openaiApiImageedit.request(key, args, dataUrls, signal)
}

// Runs imagegen through the shared flow, which checks the credential, with a host that allows everything.
function runImagegen(credential: ImageCredential, args = generateArgs(), directory = "/nonexistent") {
  const tool = openaiApiBackend.tools.find((candidate) => candidate.name === "imagegen")
  if (tool?.kind !== "image") throw new Error("imagegen is not an image tool")
  return tool.run(args, {
    signal,
    authorize: async () => {},
    authorizeFetch: async () => {},
    resolveDirectory: async () => directory,
    resolveCredential: async () => credential,
  })
}

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})

function stubImage(image = PNG_BASE64) {
  const fetchMock = mock(async (_url: string, _init: RequestInit) => imagesResponse([{ b64_json: image }]))
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

describe("OpenAI Images API backend request", () => {
  test("imagegen posts the documented generation body with the key as a bearer token and decodes the image", async () => {
    const fetchMock = stubImage()

    const result = await callApi(generateArgs({ prompt: "a mountain lake" }))

    expect(await result.images[0]()).toEqual(PNG_BUFFER)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://api.openai.com/v1/images/generations")
    expect(init.method).toBe("POST")
    expect(init.headers).toEqual({ "Content-Type": "application/json", Authorization: "Bearer sk-images" })
    expect(JSON.parse(init.body as string)).toEqual({
      model: "gpt-image-2.6-sunburst",
      prompt: "a mountain lake",
      size: "1536x864",
      quality: "auto",
      background: "opaque",
      n: 1,
      output_format: "png",
      stream: false,
    })
  })

  test("imageedit posts the same body with the references as data URLs to the edits endpoint", async () => {
    const fetchMock = stubImage()
    const dataUrls = ["data:image/png;base64,AAA", "data:image/webp;base64,BBB"]

    await callEdit(editArgs({ background: "transparent" }), dataUrls)

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://api.openai.com/v1/images/edits")
    expect(JSON.parse(init.body as string)).toEqual({
      model: "gpt-image-2.6-sunburst",
      prompt: "a cat",
      size: "1536x864",
      quality: "auto",
      background: "transparent",
      n: 1,
      output_format: "png",
      stream: false,
      images: [{ image_url: dataUrls[0] }, { image_url: dataUrls[1] }],
    })
  })

  test("sends an explicit model and quality unchanged, and the defaults when they are null", async () => {
    const fetchMock = stubImage()

    await callApi(generateArgs({ model: "gpt-image-3-preview", quality: "xhigh" }))
    await callApi(generateArgs({ model: null, quality: null }))

    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body as string))
    expect(bodies.map(({ model, quality }) => ({ model, quality }))).toEqual([
      { model: "gpt-image-3-preview", quality: "xhigh" },
      { model: "gpt-image-2.6-sunburst", quality: "auto" },
    ])
  })

  test("sends complexity and output_compression unchanged on both endpoints, including 0, and nothing when null", async () => {
    const fetchMock = stubImage()
    const base = { prompt: "a cat", size: "1536x864", quality: "auto", n: 1, stream: false }

    await callApi(generateArgs({ output_format: "jpeg", output_compression: 0, complexity: "low" }))
    await callEdit(
      editArgs({ model: "gpt-image-2.6-flare", output_format: "webp", output_compression: 100, complexity: "high" }),
      ["data:image/png;base64,AAA"],
    )
    await callApi(generateArgs({ output_compression: null, complexity: null }))
    await callEdit(editArgs({ output_compression: null, complexity: null }), ["data:image/png;base64,AAA"])

    const calls = fetchMock.mock.calls.map(([url, init]) => [url, JSON.parse(init.body as string)])
    expect(calls).toEqual([
      [
        "https://api.openai.com/v1/images/generations",
        {
          ...base,
          model: "gpt-image-2.6-sunburst",
          background: "opaque",
          output_format: "jpeg",
          output_compression: 0,
          complexity: "low",
        },
      ],
      [
        "https://api.openai.com/v1/images/edits",
        {
          ...base,
          model: "gpt-image-2.6-flare",
          background: "opaque",
          output_format: "webp",
          output_compression: 100,
          complexity: "high",
          images: [{ image_url: "data:image/png;base64,AAA" }],
        },
      ],
      [
        "https://api.openai.com/v1/images/generations",
        { ...base, model: "gpt-image-2.6-sunburst", background: "opaque", output_format: "png" },
      ],
      [
        "https://api.openai.com/v1/images/edits",
        {
          ...base,
          model: "gpt-image-2.6-sunburst",
          background: "opaque",
          output_format: "png",
          images: [{ image_url: "data:image/png;base64,AAA" }],
        },
      ],
    ])
  })

  // Rasters keep stream: false and the opaque default; GIF and SVG send neither unless a background is set.
  const formatCases = [
    ["jpeg", {}, { output_format: "jpeg", background: "opaque", stream: false }],
    ["webp", { background: "transparent" }, { output_format: "webp", background: "transparent", stream: false }],
    [
      "gif",
      { frame_count: 4, frame_duration_ms: 120 },
      { output_format: "gif", frame_count: 4, frame_duration_ms: 120 },
    ],
    ["gif", { background: "opaque" }, { output_format: "gif", background: "opaque" }],
    ["gif", { size: "auto" }, { output_format: "gif", size: "auto" }],
    ["svg", { svg_model: "author-model" }, { output_format: "svg", svg: { model: "author-model" } }],
    [
      "svg",
      { svg_model: "author-model", svg_reasoning_effort: "xhigh", quality: "low", complexity: "low" },
      {
        output_format: "svg",
        svg: { model: "author-model", reasoning: { effort: "xhigh" } },
        quality: "low",
        complexity: "low",
      },
    ],
    ["svg", { svg_reasoning_effort: null }, { output_format: "svg" }],
    ["svg", {}, { output_format: "svg" }],
  ] as const
  const references = ["data:image/png;base64,AAA"]

  describe.each([
    ["imagegen", "generations", (extra: object) => callApi(generateArgs(extra)), {}],
    [
      "imageedit",
      "edits",
      (extra: object) => callEdit(editArgs(extra), references),
      { images: [{ image_url: references[0] }] },
    ],
  ] as const)("%s", (_tool, endpoint, call, sentReferences) => {
    test.each(formatCases)(
      "sends output_format %s with only the fields that belong to it",
      async (format, extra, expected) => {
        const fetchMock = stubImage()

        await call({ output_format: format, ...extra })

        expect(fetchMock).toHaveBeenCalledTimes(1)
        const [url, init] = fetchMock.mock.calls[0]
        expect(url).toBe(`https://api.openai.com/v1/images/${endpoint}`)
        expect(JSON.parse(init.body as string)).toEqual({
          model: "gpt-image-2.6-sunburst",
          prompt: "a cat",
          size: "1536x864",
          quality: "auto",
          n: 1,
          ...sentReferences,
          ...expected,
        })
      },
    )
  })

  test("trims svg_model before sending it", async () => {
    const parsed = openaiApiImagegen.schema.parse(
      generateArgs({ output_format: "svg", svg_model: " author-model " }),
    ) as GenerateArgs
    const fetchMock = stubImage()

    await callApi(parsed)

    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).svg).toEqual({ model: "author-model" })
  })

  test("never sends the legacy response_format or an organization header", async () => {
    const fetchMock = stubImage()

    await callApi(generateArgs())

    const [, init] = fetchMock.mock.calls[0]
    expect(JSON.parse(init.body as string)).not.toHaveProperty("response_format")
    expect(Object.keys(init.headers as Record<string, string>)).toEqual(["Content-Type", "Authorization"])
  })

  test("refuses a credential of another kind before any request", async () => {
    const fetchMock = stubImage()

    await expect(runImagegen({ type: "oauth", access: "tok" })).rejects.toThrow(
      "The backend needs a key credential but received oauth.",
    )

    expect(fetchMock).not.toHaveBeenCalled()
  })

  test.each(["sk bad", "sk-bad\n", "sk-é"])(
    "refuses a key that cannot be an HTTP header value without quoting it",
    async (bad) => {
      const fetchMock = stubImage()

      const error = await runImagegen({ type: "key", key: bad }).catch((caught: Error) => caught)

      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toBe(
        "The OpenAI Images API key contains characters that cannot be sent in an HTTP header.",
      )
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  test("reports the status and response body with the key removed", async () => {
    globalThis.fetch = mock(
      async (_url: string, _init: RequestInit) =>
        new Response('{"error":{"message":"Incorrect API key provided: sk-images."}}', { status: 401 }),
    ) as unknown as typeof fetch

    const act = callApi(generateArgs())

    await expect(act).rejects.toThrow(
      'openai-api images request failed: 401 {"error":{"message":"Incorrect API key provided: [redacted]."}}',
    )
  })

  describe("a rejected SVG request that names the svg field", () => {
    const rejection = (param: string | null, padding = 0, text = "SVG generation requires 'svg.model'.") =>
      JSON.stringify({
        error: {
          message: `${text} sk-images ${"x".repeat(padding)}`,
          type: "invalid_request_error",
          param,
          code: "missing_required_parameter",
        },
      })
    const reject = (body: string) => {
      const fetchMock = mock(async (_url: string, _init: RequestInit) => new Response(body, { status: 400 }))
      globalThis.fetch = fetchMock as unknown as typeof fetch
      return fetchMock
    }
    const failure = (act: Promise<unknown>) =>
      act.then(
        () => undefined,
        (error: Error) => error.message,
      )
    const lookup = 'imagegen_models({ provider: "openai-api" }) reports svgAuthor.recommended'

    test.each([
      ["imagegen", (extra: object) => callApi(generateArgs(extra))],
      ["imageedit", (extra: object) => callEdit(editArgs(extra), ["data:image/png;base64,AAA"])],
    ] as const)(
      "%s without svg_model says to set svg_model and where to find the author, once",
      async (_tool, call) => {
        // The param sits after a long message that does not name svg.model, beyond the bounded detail, and is still
        // recognised.
        const fetchMock = reject(rejection("svg.model", 800, "An author model is required."))

        const message = await failure(call({ output_format: "svg" }))

        expect(fetchMock).toHaveBeenCalledTimes(1)
        expect(message).toStartWith("openai-api images request failed: 400 ")
        expect(message).not.toContain("sk-images")
        expect(message).not.toContain('"param"')
        expect(message).toContain("This project requires an SVG author: set svg_model with output_format svg.")
        expect(message).toContain(lookup)
        expect(message).toContain("billed separately")
      },
    )

    test("with a rejected svg_model says when to omit it, without repeating it", async () => {
      reject(rejection("svg.model"))

      const message = await failure(callApi(generateArgs({ output_format: "svg", svg_model: "gpt-6.1-terra" })))

      expect(message).toContain("OpenAI rejected this svg_model.")
      expect(message).not.toContain("gpt-6.1-terra")
      expect(message).toContain("If this project has no SVG author selection, omit svg_model and svg_reasoning_effort")
      expect(message).toContain(lookup)
    })

    test.each([
      ["the svg.reasoning.effort param", rejection("svg.reasoning.effort")],
      ["text naming it under the bare svg param", rejection("svg", 0, "Unsupported svg.reasoning.effort 'max'.")],
      ["text naming it without a param", rejection(null, 0, "Unsupported svg.reasoning.effort 'max'.")],
    ])("with a rejected reasoning effort says to omit or change it, from %s", async (_case, body) => {
      reject(body)

      const message = await failure(
        callApi(generateArgs({ output_format: "svg", svg_model: "author", svg_reasoning_effort: "max" })),
      )

      expect(message).toContain("OpenAI rejected svg_reasoning_effort for this author.")
      expect(message).not.toContain("rejected this svg_model")
    })

    test.each([
      ["a bare svg param whose text names no svg field", rejection("svg", 0, "Invalid svg object.")],
      // A specific param decides even when the text names the other field.
      ["the svg.model param over text naming svg.reasoning", rejection("svg.model", 0, "See svg.reasoning.effort.")],
    ])("treats %s as an author rejection", async (_case, body) => {
      reject(body)

      const message = await failure(callApi(generateArgs({ output_format: "svg" })))

      expect(message).toContain("This project requires an SVG author")
    })

    test.each([
      ["another field", "svg", rejection("size")],
      ["another field whose text names svg.reasoning", "svg", rejection("size", 0, "See svg.reasoning.effort.")],
      ["a generic failure without a param", "svg", rejection(null, 0, "The server had an error processing your SVG.")],
      ["a body that is not JSON", "svg", "upstream boom"],
      ["a raster request", "png", rejection("svg.model")],
    ] as const)("adds no SVG advice for %s", async (_case, output_format, body) => {
      reject(body)

      const message = await failure(callApi(generateArgs({ output_format })))

      expect(message).toStartWith("openai-api images request failed: 400 ")
      expect(message).not.toContain("svg_model")
      expect(message).not.toContain("svg_reasoning_effort")
    })
  })
})

describe("OpenAI Images API backend arguments", () => {
  const parse = (value: Record<string, unknown>) =>
    openaiApiImagegen.schema.safeParse({ prompt: "p", out: "o.png", ...value })

  test.each(["1536x864", "1024x1024", "16x48", "48x16", "3840x2160", "1280x720"])(
    "accepts the native size %s",
    (size) => {
      expect(parse({ size }).success).toBe(true)
    },
  )

  test.each([
    ["1000x1000", "multiple of 16"],
    ["1536x", "WIDTHxHEIGHT"],
    ["1536X864", "WIDTHxHEIGHT"],
    [" 1536x864", "WIDTHxHEIGHT"],
    ["auto", "WIDTHxHEIGHT"],
    ["0x1024", "WIDTHxHEIGHT"],
    ["-16x16", "WIDTHxHEIGHT"],
    ["1536x864x2", "WIDTHxHEIGHT"],
    ["16x64", "between 1:3 and 3:1"],
    ["4096x1024", "between 1:3 and 3:1"],
  ])("rejects the size %s before any request", (size, reason) => {
    const message = parse({ size }).error?.issues[0].message
    expect(message).toContain(`Unsupported size "${size}"`)
    expect(message).toContain(reason)
  })

  test("reports a missing or non-string size", () => {
    expect(parse({}).error?.issues[0].message).toContain("Missing size")
    expect(parse({ size: 1024 }).error?.issues[0].message).toContain("Unsupported size 1024")
  })

  test("leaves model-specific size limits to the API", () => {
    // Above the documented experimental range and a very small image: only the API knows the model's limits.
    expect(parse({ size: "4096x2304" }).success).toBe(true)
    expect(parse({ size: "16x16" }).success).toBe(true)
  })

  test("imageedit takes one to sixteen reference images", () => {
    const images = (count: number) =>
      openaiApiImageedit.schema.safeParse({
        prompt: "p",
        out: "o.png",
        size: "1536x864",
        images: Array(count).fill("a.png"),
      })
    expect(images(1).success).toBe(true)
    expect(images(16).success).toBe(true)
    expect(images(0).success).toBe(false)
    expect(images(17).success).toBe(false)
  })

  test("documents its defaults and limits without Codex caveats", () => {
    const generate = z.toJSONSchema(openaiApiImagegen.schema, { io: "input" }) as {
      properties: Record<string, { description: string }>
    }
    const edit = z.toJSONSchema(openaiApiImageedit.schema, { io: "input" }) as typeof generate
    const text = JSON.stringify([generate, edit]) + openaiApiImagegen.description + openaiApiImageedit.description

    for (const schema of [generate, edit]) {
      expect(schema.properties.model.description).toContain("gpt-image-2.6-sunburst")
      expect(schema.properties.quality.description).toContain("auto")
    }
    expect(edit.properties.images.description).toContain("1 to 16")
    expect(edit.properties.images.description).toContain("PNG, JPEG or WebP")
    expect(text).not.toMatch(/Codex|unverified|1254x1254|in the prompt sentence/)
  })

  const toolSchemas = [
    ["imagegen", openaiApiImagegen.schema, {}],
    ["imageedit", openaiApiImageedit.schema, { images: ["ref.png"] }],
  ] as const

  test("both tools publish the same output controls and descriptions", () => {
    type Properties = Record<string, { anyOf?: Array<{ enum?: string[] }>; description: string }>
    const [generate, edit] = toolSchemas.map(
      ([, schema]) => (z.toJSONSchema(schema, { io: "input" }) as { properties: Properties }).properties,
    )
    const controls = [
      "size",
      "out",
      "background",
      "quality",
      "output_format",
      "output_compression",
      "complexity",
      "frame_count",
      "frame_duration_ms",
      "svg_model",
      "svg_reasoning_effort",
    ]

    for (const name of controls) expect(edit[name], name).toEqual(generate[name])
    expect(edit.output_format.anyOf?.[0].enum).toEqual(["png", "jpeg", "webp", "gif", "svg"])
    expect(edit.svg_reasoning_effort.anyOf?.[0].enum).toEqual([
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ])
    expect(edit.out.description).toContain("PNG, JPEG, WebP, GIF or SVG bytes")
    expect(edit.images.description).toContain("PNG, JPEG or WebP, for every output format")
    expect(edit.mask.description).toContain("GIF output takes no mask")
  })

  describe.each(toolSchemas)("%s formats", (_name, schema, extra) => {
    const check = (value: Record<string, unknown>) =>
      schema.safeParse({ prompt: "p", out: "o.png", size: "1024x1024", ...extra, ...value })

    test("accepts every documented output format, the GIF limits at both ends and auto GIF frames", () => {
      for (const output_format of ["png", "jpeg", "webp", "gif", "svg"]) {
        expect(check({ output_format }).success).toBe(true)
      }
      for (const [frame_count, frame_duration_ms] of [
        [2, 20],
        [16, 2000],
      ]) {
        expect(check({ output_format: "gif", frame_count, frame_duration_ms }).success).toBe(true)
      }
      expect(check({ output_format: "gif", size: "auto" }).success).toBe(true)
      expect(check({ output_format: "webp", background: "transparent" }).success).toBe(true)
      for (const svg_reasoning_effort of ["none", "minimal", "low", "medium", "high", "xhigh", "max"]) {
        expect(check({ output_format: "svg", svg_model: "author", svg_reasoning_effort }).success).toBe(true)
      }
    })
  })

  test("imageedit accepts a mask with SVG output", () => {
    const result = openaiApiImageedit.schema.safeParse({
      ...editArgs({ output_format: "svg" }),
      mask: "mask.png",
    })
    expect(result.success).toBe(true)
  })

  test("documents the output controls, the GIF limits and the SVG author", () => {
    const schema = z.toJSONSchema(openaiApiImagegen.schema, { io: "input" }) as {
      properties: Record<string, { description: string }>
    }

    expect(schema.properties.size.description).toContain("Check the returned dimensions when they matter.")
    expect(schema.properties.size.description).toContain("auto lets the API choose a frame size")
    expect(schema.properties.out.description).toContain("PNG, JPEG, WebP, GIF or SVG")
    expect(schema.properties.frame_count.description).toContain("share the model's pixel budget")
    expect(schema.properties.frame_duration_ms.description).toContain("not a proven provider maximum")
    expect(schema.properties.svg_model.description).toContain("never guess an ID")
    expect(schema.properties.svg_model.description).toContain(
      'imagegen_models({ provider: "openai-api" }) reports svgAuthor.recommended',
    )
    expect(schema.properties.svg_reasoning_effort.description).toContain("depends on the author model")
    expect(schema.properties.background.description).toContain("transparent needs output_format png or webp")
    expect(schema.properties.background.description).toContain(
      "for an SVG with a clear background, omit it and ask in the prompt for no background rectangle or canvas fill",
    )
    expect(schema.properties.quality.description).toContain(
      "auto (the default), low, medium or high; GPT Image 2.5 and 2.6 Sunburst and Flare also take xhigh and max",
    )
  })

  describe.each(toolSchemas)("%s complexity and output_compression", (_name, schema, extra) => {
    const check = (value: Record<string, unknown>) =>
      schema.safeParse({ prompt: "p", out: "o.jpg", size: "1024x1024", ...extra, ...value })
    const problem = (value: Record<string, unknown>) => {
      const issue = check(value).error?.issues[0]
      return issue && { path: issue.path.join("."), message: issue.message }
    }

    test("accepts each complexity level with the default and Flare models and compression 0 to 100 with jpeg or webp", () => {
      for (const complexity of ["low", "medium", "high"]) {
        expect(check({ complexity }).success).toBe(true)
        expect(check({ complexity, model: "gpt-image-2.6-sunburst" }).success).toBe(true)
        expect(check({ complexity, model: "gpt-image-2.6-flare" }).success).toBe(true)
      }
      for (const output_format of ["jpeg", "webp"]) {
        for (const output_compression of [0, 55, 100]) {
          expect(check({ output_format, output_compression }).success).toBe(true)
        }
      }
    })

    test.each([
      ["complexity for another model", { complexity: "low", model: "gpt-image-2" }, "complexity", "documented only"],
      ["an undocumented complexity", { complexity: "xhigh" }, "complexity", ""],
      ["compression without an output format", { output_compression: 50 }, "output_compression", "jpeg or webp"],
      ["compression with png", { output_format: "png", output_compression: 50 }, "output_compression", "jpeg or webp"],
      ["compression below 0", { output_format: "jpeg", output_compression: -1 }, "output_compression", ""],
      ["compression above 100", { output_format: "webp", output_compression: 101 }, "output_compression", ""],
      ["fractional compression", { output_format: "jpeg", output_compression: 50.5 }, "output_compression", ""],
      ["compression with gif", { output_format: "gif", output_compression: 50 }, "output_compression", "jpeg or webp"],
      ["compression with svg", { output_format: "svg", output_compression: 50 }, "output_compression", "jpeg or webp"],
    ])("rejects %s", (_case, value, path, message) => {
      expect(problem(value)).toMatchObject({ path, message: expect.stringContaining(message) })
    })
  })

  test.each([
    { complexity: "low", model: "gpt-image-2" },
    { output_format: "jpeg", output_compression: 101 },
  ])("refuses an invalid control before any request: %o", async (value) => {
    const fetchMock = stubImage()

    await expect(runImagegen(key, generateArgs(value as Partial<GenerateArgs>))).rejects.toThrow()

    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("tool descriptions name the advanced controls, their limits and exact-ID lookup", () => {
    for (const description of [openaiApiImagegen.description, openaiApiImageedit.description]) {
      for (const term of [
        "transparent",
        "inpainting mask",
        "output_compression 0 to 100 for jpeg or webp",
        "complexity low, medium or high for gpt-image-2.6-sunburst (the default) or gpt-image-2.6-flare only",
        "separate from quality",
        "imagegen_models model set to that ID",
        "gif (animated; frame_count 2 to 16, frame_duration_ms 20 to 2000, size auto allowed)",
        "svg (static vector; svg_model and svg_reasoning_effort",
        "returns to its first pose, and check the last-to-first transition",
        'imagegen_models({ provider: "openai-api" }) reports svgAuthor.recommended',
        "ask in the prompt for no background rectangle or canvas fill",
        "a provider-reported background does not establish SVG transparency",
        "render the saved SVG on light and dark backgrounds",
      ]) {
        expect(description).toContain(term)
      }
    }
    // Only edits have references whose transparent background a prompt must keep.
    expect(openaiApiImageedit.description).toContain(
      "keep the background clear unless the operator asks for one: say so in the prompt of each call, corrections included",
    )
    expect(openaiApiImagegen.description).not.toContain("keep the background clear")
    expect(openaiApiImageedit.description).toStartWith(
      "Edit or combine images into one new image (raster, animated GIF or static SVG) via the OpenAI Images API",
    )
    expect(openaiApiImageedit.description).toContain("not an exact trace")
    expect(openaiApiImageedit.description).not.toMatch(/only from imagegen|generation-only/)
  })

  test("reports only the saved image in the result text, even with an explicit model and quality", async () => {
    stubImage()
    const dir = await mkdtemp(path.join(os.tmpdir(), "api-result-"))
    try {
      const saved = await runImagegen(key, generateArgs({ model: "gpt-image-3-preview", quality: "high" }), dir)

      expect(saved.message).toStartWith(
        `Generated image saved to ${path.join(dir, "cat.png")}. The image is PNG, 1x1 pixels`,
      )
      expect(saved.message).not.toContain("Requested")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe("OpenAI model lookup", () => {
  const listed = [
    { id: "gpt-4.1", object: "model", created: 1_700_000_000, owned_by: "system" },
    { id: "chatgpt-image-latest", object: "model", created: 1_790_000_000, owned_by: "system" },
    { id: "gpt-image-2.6-sunburst", object: "model", created: 1_800_000_000, owned_by: "system" },
    {
      id: "gpt-image-1",
      object: "model",
      created: 1_740_000_000,
      owned_by: "system",
      shutdown_date: "2026-10-23",
    },
    { id: "gpt-image-2.6-flare", object: "model", created: 1_800_000_000, owned_by: "system", shutdown_date: null },
  ]

  function stubModels(body: unknown = { object: "list", data: listed }, status = 200) {
    const fetchMock = mock(async (_url: string, _init: RequestInit) =>
      typeof body === "string" ? new Response(body, { status }) : new Response(JSON.stringify(body), { status }),
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch
    return fetchMock
  }

  const ask = (args: { model?: string; query?: string } = {}) =>
    lookUpOpenAiModels("sk-images", args, signal, "gpt-image-2.6-sunburst").then((result) => result.content)

  test("shows tool limits for exact image IDs without inferring controls for other IDs", async () => {
    stubModels()
    const { models, toolNamed } = await loadV2Tool()
    const provider = "openai-api"
    for (const model of ["gpt-image-2.6-sunburst", "gpt-image-2.6-flare", "gpt-image-1"]) {
      const { output, text } = await models({ provider, model })
      const info = output.providers[0]
      expect(info.models.map((m) => m.id)).toEqual([model])
      expect(info.guidance).toContain("not proof")
      expect(text).toContain("output_compression")
      expect(info.details?.map((d) => d.tool)).toEqual(["imagegen", "imageedit"])
      for (const entry of info.details ?? []) {
        expect(entry.example).toMatchObject({ provider, model })
        expect(toolNamed(entry.tool).input.safeParse(entry.example).success).toBe(true)
        expect("complexity" in entry.properties).toBe(model !== "gpt-image-1")
        expect("frame_count" in entry.properties).toBe(true)
        expect("svg_reasoning_effort" in entry.properties).toBe(true)
        expect("mask" in entry.properties).toBe(entry.tool === "imageedit")
        expect(entry.required).toEqual(expect.arrayContaining(["provider", "size", "prompt", "out"]))
      }
    }
    const listImages = `call imagegen_models({ provider: "openai-api" }) without model or filters to list its image models`
    const noOperations = "advertise no imagegen or imageedit operation"
    const svgAuthor = "can be named as svg_model; the listing does not show that the model supports SVG authoring"
    const detailsHint = "exact model for each tool's required fields"
    const visible = await models({ provider, model: "gpt-4.1" })
    const author = visible.output.providers[0]
    expect(author.models).toMatchObject([{ id: "gpt-4.1", operations: [] }])
    expect(author.details).toBeUndefined()
    const search = await models({ provider, query: "gpt 4" })
    for (const next of [visible.output.next, search.output.next]) {
      expect(next).toContain(noOperations)
      expect(next).toContain(svgAuthor)
      expect(next).toContain(listImages)
      expect(next).not.toContain("eligible")
    }
    expect(search.output.providers[0].models).toEqual(author.models)
    const mixed = await models({ provider, query: "gpt" })
    expect(mixed.output.providers[0].models.map((m) => m.operations.length > 0)).toContain(false)
    expect(mixed.output.next).toContain(detailsHint)
    expect(mixed.output.next).toContain(svgAuthor)
    expect(mixed.output.next).not.toContain(listImages)
    const unknown = await models({ provider, model: "unknown" })
    expect(unknown.output.providers[0].models).toEqual([])
    expect(unknown.output.next).toContain(`No model matched this lookup. To choose an image model, ${listImages}`)
    expect(unknown.output.next).not.toContain("svg_model")
    const unfiltered = (await models({ provider })).output.next
    expect(unfiltered).toContain(detailsHint)
    expect(unfiltered).not.toContain(noOperations)
  })

  describe("SVG author recommendation", () => {
    // Look-alike IDs that a prefix guess would pick, around the exact preferred IDs.
    const authors = [
      { id: "gpt-6.3-terra", created: 1_900_000_000 },
      { id: "gpt-6.2-sol-mini", created: 1_890_000_000 },
      { id: "gpt-6.1-terra", created: 1_850_000_000 },
      { id: "gpt-6.1-sol", created: 1_840_000_000 },
      { id: "gpt-6.2-sol", created: 1_830_000_000 },
    ]
    const recommendation = {
      recommended: "gpt-6.2-sol",
      alternatives: ["gpt-6.1-sol", "gpt-6.1-terra"],
      guidance: expect.stringContaining("only when the operator names an author or the project is known to have"),
    }
    // Guidance every answer carries, with or without a recommended author.
    const commonGuidance = [
      "Use the author the operator names",
      "The author's tokens are billed separately from the reference image.",
      "A listed ID is not proof that this key can author SVG with it.",
    ]

    test("comes from the whole list in preference order on every lookup, filtered or not", async () => {
      stubModels({ data: [...listed, ...authors] })
      const { models } = await loadV2Tool()
      const provider = "openai-api"

      for (const args of [{}, { model: "gpt-image-2.6-sunburst" }, { model: "gpt-4.1" }, { query: "flare" }]) {
        const { output, text } = await models({ provider, ...args })
        expect(output.providers[0].svgAuthor, JSON.stringify(args)).toEqual(recommendation)
        expect(text).toContain(
          "SVG author (svg_model): recommended gpt-6.2-sol; alternatives in order: gpt-6.1-sol, gpt-6.1-terra.",
        )
        // The filtered answer lists none of the authors as models; the recommendation still names them.
        if ("query" in args) expect(output.providers[0].models.map((m) => m.id)).toEqual(["gpt-image-2.6-flare"])
      }
    })

    test("guidance says when to use the recommended author, and its billing", async () => {
      stubModels({ data: [...listed, ...authors] })

      const answer = await lookUpOpenAiModels("sk-images", {}, signal, "gpt-image-2.6-sunburst")

      for (const text of commonGuidance) expect(answer.svgAuthor?.guidance).toContain(text)
      expect(answer.svgAuthor?.guidance).toContain("leaves the choice to you, use the recommended author")
      expect(answer.svgAuthor?.guidance).not.toContain("ask the operator")
    })

    test("skips a preferred ID the key does not list", async () => {
      stubModels({ data: [...listed, ...authors.filter((m) => m.id !== "gpt-6.2-sol")] })

      const answer = await lookUpOpenAiModels("sk-images", {}, signal, "gpt-image-2.6-sunburst")

      expect(answer.svgAuthor).toMatchObject({ recommended: "gpt-6.1-sol", alternatives: ["gpt-6.1-terra"] })
    })

    test("says so, and how to choose explicitly, when no preferred author is listed", async () => {
      stubModels({
        data: [...listed, ...authors.filter((m) => !["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra"].includes(m.id))],
      })

      const answer = await lookUpOpenAiModels("sk-images", {}, signal, "gpt-image-2.6-sunburst")

      expect(answer.svgAuthor).toEqual({
        recommended: null,
        alternatives: [],
        guidance: expect.stringContaining("None of gpt-6.2-sol, gpt-6.1-sol, gpt-6.1-terra is listed for this key"),
      })
      for (const text of commonGuidance) expect(answer.svgAuthor?.guidance).toContain(text)
      expect(answer.svgAuthor?.guidance).toEndWith(
        "so there is no recommended author: when selection is enabled and the operator has not named an author, ask the operator for an author ID. Do not guess an ID.",
      )
      expect(answer.content).toContain("SVG author (svg_model): no preferred author listed.")
      expect(answer.content).not.toContain("gpt-6.3-terra")
    })

    test("reaches the all:true index in text and structure", async () => {
      stubModels({ data: [...listed, ...authors] })
      const { models } = await loadV2Tool({ backend: "openai-api" })

      const index = await models({ all: true })

      expect(index.output.providers[0].svgAuthor).toEqual(recommendation)
      expect(index.text).toContain("SVG author (svg_model): recommended gpt-6.2-sol")
    })
  })

  test("does not offer the same unfiltered lookup when the key lists no image model", async () => {
    stubModels({ data: listed.filter((model) => !model.id.includes("image")) })
    const { models } = await loadV2Tool()

    const { output } = await models({ provider: "openai-api" })

    expect(output.providers[0].models).toEqual([])
    expect(output.next).toContain(
      "This provider listed no image model. Enable an image model or check the account's model access",
    )
    expect(output.next).not.toContain("without model or filters")
  })

  test("sends one GET to the documented endpoint with only the key as a bearer token", async () => {
    const fetchMock = stubModels()

    await ask()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://api.openai.com/v1/models")
    expect(init).toEqual({ method: "GET", headers: { Authorization: "Bearer sk-images" }, signal })
  })

  test("lists every image-family ID, newest first, marking the default, and says what the list does not prove", async () => {
    stubModels()

    const text = await ask()

    const lines = text.split("\n").filter((line) => line.startsWith("- "))
    expect(lines).toEqual([
      "- gpt-image-2.6-flare: created 2027-01-15, owned by system",
      "- gpt-image-2.6-sunburst (default): created 2027-01-15, owned by system",
      "- chatgpt-image-latest: created 2026-09-21, owned by system",
      "- gpt-image-1: created 2025-02-19, owned by system, shutdown date 2026-10-23",
    ])
    expect(text).toContain("(gpt-image-* and chatgpt-image-* IDs): 4 of 5 model IDs.")
    expect(text).toContain("not proof that it supports SVG, GIF, a size or any other feature")
    expect(text).toContain("imagegen and imageedit send any model ID unchanged, listed or not")
    expect(text).not.toContain("gpt-4.1")
    expect(text).not.toContain("is not in this list")
  })

  test("says when the default is not listed, and that both image tools still send it", async () => {
    stubModels({ data: listed.filter((model) => model.id !== "gpt-image-2.6-sunburst") })

    expect(await ask()).toContain(
      "The default gpt-image-2.6-sunburst is not in this list; imagegen and imageedit still send it when model is omitted.",
    )
  })

  test("searches every listed ID with query words, image models or not", async () => {
    stubModels()

    const text = await ask({ query: "GPT 4" })

    expect(text).toContain('that contain "gpt" and "4": 1 of 5 model IDs.')
    expect(text).toContain("- gpt-4.1: created 2023-11-14, owned by system")
    expect(await ask({ query: "no-such-model" })).toContain("0 of 5 model IDs")
  })

  test("checks one exact ID, listed or not", async () => {
    stubModels()

    const found = await ask({ model: "gpt-image-2.6-flare" })
    const missing = await ask({ model: "gpt-image-9" })

    expect(found).toContain("gpt-image-2.6-flare is listed by GET /v1/models for this key.")
    expect(found).toContain("not proof that it supports SVG")
    expect(missing).toContain("gpt-image-9 is not listed by GET /v1/models for this key (5 model IDs listed).")
    expect(missing).toContain("- gpt-image-2.6-sunburst (default)")
  })

  test("names how many entries a long list leaves out instead of dropping them silently", async () => {
    const many = Array.from({ length: 205 }, (_, index) => ({ id: `gpt-image-x${index}`, created: index }))
    stubModels({ data: many })

    const text = await ask()

    expect(text.split("\n").filter((line) => line.startsWith("- gpt-image-x"))).toHaveLength(200)
    expect(text).toContain("- ... and 5 more not shown; narrow the list with query.")
    expect(text).toContain("205 of 205 model IDs")
    const { models } = await loadV2Tool({ backend: "openai-api" })
    expect((await models({})).output.providers[0].models).toHaveLength(205)
    const index = await models({ all: true })
    expect(index.output.providers[0].models).toHaveLength(205)
    expect(index.text).toContain("155 more. Narrow with provider and query")
  })

  test.each([
    ["a body that is not JSON", "<html>oops sk-images</html>", "the body is not JSON"],
    ["no data list", { object: "list" }, "data is not a list"],
    ["an entry without an id", { data: [{ object: "model" }] }, "data[0] has no usable id"],
    ["an id with spaces", { data: [{ id: "gpt image" }] }, "data[0] has no usable id"],
    [
      "a non-numeric created",
      { data: [{ id: "gpt-image-2", created: "today" }] },
      "data[0].created is not a representable Unix timestamp",
    ],
    // JSON.parse accepts 1e300, but a Date cannot hold it, so showing it would throw a RangeError.
    [
      "a created time no date can hold",
      { data: [{ id: "gpt-image-2", created: 1e300 }] },
      "data[0].created is not a representable Unix timestamp",
    ],
    ["a non-string owner", { data: [{ id: "gpt-image-2", owned_by: 7 }] }, "data[0].owned_by is not a string"],
    [
      "a non-string shutdown date",
      { data: [{ id: "gpt-image-2", shutdown_date: 7 }] },
      "data[0].shutdown_date is not a string or null",
    ],
  ])("refuses a response with %s without quoting it", async (_name, body, reason) => {
    stubModels(body)

    const error = (await ask().catch((caught: Error) => caught)) as Error

    expect(error.message).toBe(`openai-api models response is malformed: ${reason}. The model list could not be read.`)
  })

  test("reports a rejected request with the status and a bounded body without the key", async () => {
    stubModels(`{"error":{"message":"Incorrect API key provided: sk-images."}}${"x".repeat(1000)}`, 401)

    const error = (await ask().catch((caught: Error) => caught)) as Error

    expect(error.message).toStartWith(
      'openai-api models request failed: 401 {"error":{"message":"Incorrect API key provided: [redacted]."}}',
    )
    expect(error.message.length).toBeLessThan(600)
  })

  test("refuses a key that cannot be an HTTP header value before any request", async () => {
    const fetchMock = stubModels()
    const host = {
      signal,
      authorize: async () => {},
      authorizeFetch: async () => {},
      resolveCredential: async () => ({ type: "key" as const, key: "sk bad" }),
    }

    await expect(openaiApiModels.run({}, host)).rejects.toThrow(
      "The OpenAI Images API key contains characters that cannot be sent in an HTTP header.",
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("describes a listed model as no proof of capability", () => {
    expect(openaiApiModels.description).toContain("not proof that it supports SVG, GIF")
  })
})

describe("OpenAI Images API reference images", () => {
  let dir: string | undefined
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true })
    dir = undefined
  })

  async function reference(name: string, bytes: Buffer) {
    dir ??= await mkdtemp(path.join(os.tmpdir(), "api-ref-"))
    await writeFile(path.join(dir, name), bytes)
    return dir
  }

  const load = async (entries: string[], directory: string) =>
    (
      await readReferenceImages(
        entries,
        { directory, signal, authorizeFetch: async () => {} },
        openaiApiImageedit.referenceRules(),
      )
    ).references

  test.each([
    ["PNG", "image/png", PNG_BUFFER],
    ["JPEG", "image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0])],
    ["WebP", "image/webp", Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")])],
  ])("accepts %s", async (_name, mime, bytes) => {
    const where = await reference("ref", bytes)

    expect(await load(["ref"], where)).toEqual([`data:${mime};base64,${bytes.toString("base64")}`])
  })

  test("rejects a GIF, which the API does not take", async () => {
    const where = await reference("ref.gif", Buffer.from("GIF89a"))

    await expect(load(["ref.gif"], where)).rejects.toThrow(
      `unsupported reference image type image/gif: ${path.join(where, "ref.gif")}. Use image/png, image/jpeg, image/webp.`,
    )
  })

  test("rejects a reference whose data URL exceeds the documented length", async () => {
    // 15,728,640 bytes encode to 20,971,520 base64 characters; the data URL prefix pushes it over the limit.
    const where = await reference("big.png", Buffer.concat([PNG_BUFFER, Buffer.alloc(15_728_640 - PNG_BUFFER.length)]))

    await expect(load(["big.png"], where)).rejects.toThrow("reference image is too large")
  })

  test("accepts a reference whose data URL is just under the documented length", async () => {
    const where = await reference("max.png", Buffer.concat([PNG_BUFFER, Buffer.alloc(15_728_610 - PNG_BUFFER.length)]))

    const [dataUrl] = await load(["max.png"], where)

    expect(dataUrl.length).toBeLessThanOrEqual(20_971_520)
    expect(dataUrl.length).toBeGreaterThan(20_971_480)
  })

  test("stops downloading a URL reference at the largest size whose data URL can fit", async () => {
    // 15,728,640 bytes is the most that base64-encodes within 20,971,520 characters.
    const chunk = new Uint8Array(512 * 1024)
    let pulled = 0
    globalThis.fetch = mock(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                if (pulled >= 16 * 1024 * 1024) return controller.close()
                pulled += chunk.length
                controller.enqueue(chunk)
              },
            },
            { highWaterMark: 0 },
          ),
        ),
    ) as unknown as typeof fetch

    await expect(load(["https://cdn.example.com/big.png"], "/nonexistent")).rejects.toThrow(
      "could not download reference image https://cdn.example.com/big.png: it is larger than the limit of 15728640 bytes.",
    )
    expect(pulled).toBeLessThan(16 * 1024 * 1024)
  })
})

// A baseline JPEG header whose EXIF orientation is `orientation` and whose frame is coded `width` x `height`: enough for
// type detection and header dimensions, without image data.
function orientedJpeg(width: number, height: number, orientation: number): Buffer {
  const segment = (marker: number, data: Buffer) => {
    const header = Buffer.from([0xff, marker, 0, 0])
    header.writeUInt16BE(data.length + 2, 2)
    return Buffer.concat([header, data])
  }
  // A big-endian TIFF header and one IFD entry: tag 0x0112 (orientation), type SHORT, one value.
  const exif = Buffer.from([
    ...Buffer.from("Exif\0\0", "ascii"),
    ...[0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08],
    ...[0x00, 0x01],
    ...[0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00],
    ...[0x00, 0x00, 0x00, 0x00],
  ])
  const frame = Buffer.from([8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0])
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe1, exif),
    segment(0xc0, frame),
    Buffer.from([0xff, 0xd9]),
  ])
}

describe("OpenAI Images API inpainting mask", () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "api-mask-"))
    await writeFile(path.join(dir, "photo.png"), solidPng(4, 2, 255))
    await writeFile(path.join(dir, "mask.png"), solidPng(4, 2, 0))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  // Runs a tool through the shared flow, recording the URLs the host is asked to allow fetching.
  function run(name: string, args: Record<string, unknown>, fetched: string[] = []) {
    const tool = openaiApiBackend.tools.find((candidate) => candidate.name === name)
    if (tool?.kind !== "image") throw new Error(`${name} is not an image tool`)
    return tool.run(
      { prompt: "remove the sign", out: "out.png", size: "1024x1024", ...args },
      {
        signal,
        authorize: async () => {},
        authorizeFetch: async (url) => void fetched.push(url),
        resolveDirectory: async () => dir,
        resolveCredential: async () => key,
      },
    )
  }

  test("sends a PNG mask with alpha and the first image's size as mask.image_url", async () => {
    const fetchMock = stubImage()

    await run("imageedit", { images: ["photo.png"], mask: "mask.png" })

    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string)
    expect(body.mask).toEqual({ image_url: `data:image/png;base64,${solidPng(4, 2, 0).toString("base64")}` })
    expect(body.images).toEqual([{ image_url: `data:image/png;base64,${solidPng(4, 2, 255).toString("base64")}` }])
  })

  test("loads a mask from an https URL after the host allows fetching it", async () => {
    const fetchMock = stubImage()
    fetchMock.mockImplementationOnce(async () => new Response(solidPng(4, 2, 0)))
    const fetched: string[] = []

    await run("imageedit", { images: ["photo.png"], mask: "https://cdn.example.com/mask.png" }, fetched)

    expect(fetched).toEqual(["https://cdn.example.com/mask.png"])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string).mask).toEqual({
      image_url: `data:image/png;base64,${solidPng(4, 2, 0).toString("base64")}`,
    })
  })

  test.each([
    ["a JPEG mask", JPEG_BUFFER, "unsupported reference image type image/jpeg"],
    ["a PNG without an alpha channel", solidPng(4, 2), "mask image must be a PNG with an alpha channel"],
    ["a mask of another size", solidPng(2, 2, 0), "mask is 2x2 pixels but the first image is 4x2"],
  ])("refuses %s before any request", async (_name, bytes, message) => {
    const fetchMock = stubImage()
    await writeFile(path.join(dir, "bad-mask"), bytes)

    await expect(run("imageedit", { images: ["photo.png"], mask: "bad-mask" })).rejects.toThrow(message)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("refuses a mask for a first image whose WebP header is cut short before its dimensions", async () => {
    const fetchMock = stubImage()
    // RIFF and WEBP, then a VP8L chunk header with no signature or dimension bytes: 20 bytes in all.
    const truncated = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8L"), Buffer.alloc(4)])
    await writeFile(path.join(dir, "cut.webp"), truncated)
    await writeFile(path.join(dir, "mask-1x1.png"), solidPng(1, 1, 0))

    await expect(run("imageedit", { images: ["cut.webp"], mask: "mask-1x1.png" })).rejects.toThrow(
      "could not read the pixel dimensions of the mask or the first image.",
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("compares the mask with a JPEG's size after its EXIF orientation", async () => {
    const fetchMock = stubImage()
    // Coded 4x2 and rotated by orientation 6, so the image displays as 2x4.
    await writeFile(path.join(dir, "rotated.jpg"), orientedJpeg(4, 2, 6))
    await writeFile(path.join(dir, "mask-2x4.png"), solidPng(2, 4, 0))

    await run("imageedit", { images: ["rotated.jpg"], mask: "mask-2x4.png" })
    await expect(run("imageedit", { images: ["rotated.jpg"], mask: "mask.png" })).rejects.toThrow(
      "mask is 4x2 pixels but the first image is 2x4; they must match.",
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test("imagegen refuses a mask and points to imageedit", async () => {
    const fetchMock = stubImage()

    await expect(run("imagegen", { mask: "mask.png" })).rejects.toThrow(
      "Unsupported argument: mask. A mask applies to an existing image; use imageedit.",
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
