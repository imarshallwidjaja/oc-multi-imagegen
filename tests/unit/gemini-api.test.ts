import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { ImageCredential } from "../../src/credential"
import { geminiApiBackend } from "../../src/gemini-api"
import { ImageBatchError } from "../../src/output-image"
import type { ImageTool, ImageToolHost } from "../../src/types"
import {
  isolateEnvironment,
  JPEG_BUFFER,
  PNG_BUFFER,
  rawPng,
  rejectionOf,
  SVG_BUFFER,
  solidPng,
  WEBP_BUFFER,
} from "./fixtures"
import { GEMINI_URL, loadV2Tool } from "./hosts"

// Gemini API-specific behavior: the request each tool sends, the argument combinations refused before any request,
// how the response parts are read, and the local information tool. Behavior shared with the other backends
// (permission order, cancellation, versioning, credentials) is covered in imagegen.test.ts and v2.test.ts. The wire
// shapes follow recorded Gemini API probes; every request here goes to a mocked fetch.
isolateEnvironment()
const originalFetch = globalThis.fetch
let dir: string
// Distinct opaque PNGs of the same size, so a request shows which file went where.
const BASE_PNG = solidPng(4, 2)
const MASK_PNG = rawPng(4, 2, 2, [255, 255, 255])

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "gemini-"))
  await writeFile(path.join(dir, "ref.png"), PNG_BUFFER)
  await writeFile(path.join(dir, "photo.jpg"), JPEG_BUFFER)
  await writeFile(path.join(dir, "base.png"), BASE_PNG)
  await writeFile(path.join(dir, "mask.png"), MASK_PNG)
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  await rm(dir, { recursive: true, force: true })
})

const KEY = "gemini-test-key"
const key: ImageCredential = { type: "key", key: KEY }
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64")
const part = (bytes: Uint8Array, mimeType = "image/png") => ({ inlineData: { mimeType, data: base64(bytes) } })
const candidate = (parts: unknown[], extra: Record<string, unknown> = {}) => ({
  candidates: [{ content: { role: "model", parts }, finishReason: "STOP", index: 0, ...extra }],
})

function stubFetch(respond: () => Response | Promise<Response> = () => Response.json(candidate([part(PNG_BUFFER)]))) {
  const fetchMock = mock(async (_url: string, _init: RequestInit) => respond())
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

const bodyOf = (fetchMock: ReturnType<typeof stubFetch>) =>
  JSON.parse(fetchMock.mock.calls[0][1].body as string) as {
    contents: Array<{ role: string; parts: Array<Record<string, unknown>> }>
    generationConfig: Record<string, unknown>
  }

function tool(name: string): ImageTool {
  const found = geminiApiBackend.tools.find((candidate) => candidate.name === name)
  if (found?.kind !== "image") throw new Error(`${name} is not an image tool`)
  return found
}

// Runs a tool through the shared flow with a host that allows everything, recording each permission request.
function run(name: string, args: unknown, credential: ImageCredential = key) {
  const authorized: string[] = []
  const host: ImageToolHost = {
    signal: new AbortController().signal,
    authorize: async (action) => void authorized.push(action),
    authorizeFetch: async () => {},
    resolveDirectory: async () => dir,
    resolveCredential: async () => credential,
  }
  return { authorized, result: tool(name).run(args, host) }
}

const generate = (extra: Record<string, unknown> = {}) => run("imagegen", { prompt: "a cat", out: "cat.png", ...extra })
const edit = (extra: Record<string, unknown> = {}) =>
  run("imageedit", { prompt: "make it orange", out: "cat.png", images: ["ref.png"], ...extra })
const listed = async () =>
  (await readdir(dir)).filter((name) => !["ref.png", "photo.jpg", "base.png", "mask.png"].includes(name))

describe("Gemini API requests", () => {
  test("posts the prompt alone to the model's generateContent with the key in x-goog-api-key", async () => {
    const fetchMock = stubFetch()

    await generate().result

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(GEMINI_URL)
    expect(url).not.toContain(KEY)
    expect(init.method).toBe("POST")
    expect(init.headers).toEqual({ "Content-Type": "application/json", "x-goog-api-key": KEY })
    // Nothing the plugin does not ask for: no candidate count, thoughts, tools or default controls.
    expect(bodyOf(fetchMock)).toEqual({
      contents: [{ role: "user", parts: [{ text: "a cat" }] }],
      generationConfig: { responseModalities: ["IMAGE"] },
    })
  })

  test("replaces Bun's 300 s fetch idle deadline with 15 minutes and keeps the host signal", async () => {
    const fetchMock = stubFetch()

    await generate().result

    const init = fetchMock.mock.calls[0][1] as RequestInit & { timeout?: unknown }
    expect(init.timeout).toBe(900_000)
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  test("sends every set control in generationConfig, upper-casing the background", async () => {
    const fetchMock = stubFetch()

    await generate({
      aspect_ratio: "16:9",
      resolution: "4K",
      background: "transparent",
      output_format: "png",
      thinking_level: "high",
    }).result

    expect(bodyOf(fetchMock).generationConfig).toEqual({
      responseModalities: ["IMAGE"],
      responseFormat: { image: { mimeType: "IMAGE_PNG" } },
      imageConfig: { aspectRatio: "16:9", imageSize: "4K", background: "TRANSPARENT" },
      thinkingConfig: { thinkingLevel: "high" },
    })
  })

  test.each([
    [
      { output_format: "jpeg", background: "opaque" },
      { responseFormat: { image: { mimeType: "IMAGE_JPEG" } } },
      { background: "OPAQUE" },
    ],
    [
      { background: "auto", thinking_level: "minimal" },
      { thinkingConfig: { thinkingLevel: "minimal" } },
      { background: "AUTO" },
    ],
    [{ resolution: "1536x864" }, {}, { imageSize: "1536x864" }],
    [{ resolution: "8K", aspect_ratio: "21:9" }, {}, { imageSize: "8K", aspectRatio: "21:9" }],
  ])("sends %p as the documented fields", async (args, config, imageConfig) => {
    const fetchMock = stubFetch()

    await generate(args).result

    expect(bodyOf(fetchMock).generationConfig).toEqual({ responseModalities: ["IMAGE"], ...config, imageConfig })
  })

  test("asks for SVG layering with output_format svg, without a response MIME type", async () => {
    const fetchMock = stubFetch(() => Response.json(candidate([part(SVG_BUFFER, "image/svg+xml")])))

    await generate({ output_format: "svg", resolution: "2K", aspect_ratio: "1:1", out: "logo.svg" }).result

    expect(bodyOf(fetchMock).generationConfig).toEqual({
      responseModalities: ["IMAGE"],
      imageConfig: { aspectRatio: "1:1", imageSize: "2K", task: "SVG_LAYERING" },
    })
  })

  test.each([
    ["web", { googleSearch: {} }],
    ["web_and_image", { googleSearch: { searchTypes: { webSearch: {}, imageSearch: {} } } }],
  ])("sends grounding %p as the Google Search tool, on both tools", async (grounding, searchTool) => {
    const fetchMock = stubFetch()

    await generate({ grounding }).result
    await edit({ grounding }).result

    for (const [, init] of fetchMock.mock.calls) {
      const body = JSON.parse(init.body as string)
      expect(body.tools).toEqual([searchTool])
      expect(body.generationConfig).toEqual({ responseModalities: ["IMAGE"] })
    }
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  test("sends references as inlineData parts in order, split from their data URLs, then the prompt", async () => {
    await writeFile(path.join(dir, "third.webp"), WEBP_BUFFER)
    const fetchMock = stubFetch()

    await edit({ images: ["photo.jpg", "ref.png", "third.webp"] }).result

    expect(bodyOf(fetchMock).contents).toEqual([
      {
        role: "user",
        parts: [
          { inlineData: { mimeType: "image/jpeg", data: base64(JPEG_BUFFER) } },
          { inlineData: { mimeType: "image/png", data: base64(PNG_BUFFER) } },
          { inlineData: { mimeType: "image/webp", data: base64(WEBP_BUFFER) } },
          { text: "make it orange" },
        ],
      },
    ])
  })

  test("tags images[0] as the base image and sends the mask right after it", async () => {
    const fetchMock = stubFetch()

    await edit({ images: ["base.png", "ref.png"], mask: "mask.png", resolution: "2K" }).result

    expect(bodyOf(fetchMock).contents[0].parts).toEqual([
      { inlineData: { mimeType: "image/png", data: base64(BASE_PNG) }, imageMetadata: { referenceType: "BASE_IMAGE" } },
      { inlineData: { mimeType: "image/png", data: base64(MASK_PNG) }, imageMetadata: { referenceType: "MASK" } },
      { inlineData: { mimeType: "image/png", data: base64(PNG_BUFFER) } },
      { text: "make it orange" },
    ])
    expect(bodyOf(fetchMock).generationConfig).toEqual({
      responseModalities: ["IMAGE"],
      imageConfig: { imageSize: "2K" },
    })
  })

  test("refuses an alpha mask, which the Gemini API would read differently, before any request", async () => {
    await writeFile(path.join(dir, "alpha.png"), solidPng(4, 2, 0))
    const fetchMock = stubFetch()

    await expect(edit({ images: ["base.png"], mask: "alpha.png" }).result).rejects.toThrow(
      "mask image must be a PNG without transparency",
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  // Google refuses any text with upscaling: "Upsampling doesn't accept text in the request; send only images."
  test("sends an upscale as the images alone, with task UPSCALE and the target size", async () => {
    const fetchMock = stubFetch(() => Response.json(candidate([part(PNG_BUFFER), part(JPEG_BUFFER, "image/jpeg")])))

    const { outputs } = await edit({ prompt: "", task: "upscale", resolution: "2K", images: ["photo.jpg", "ref.png"] })
      .result

    expect(bodyOf(fetchMock)).toEqual({
      contents: [
        {
          role: "user",
          parts: [
            { inlineData: { mimeType: "image/jpeg", data: base64(JPEG_BUFFER) } },
            { inlineData: { mimeType: "image/png", data: base64(PNG_BUFFER) } },
          ],
        },
      ],
      generationConfig: { responseModalities: ["IMAGE"], imageConfig: { imageSize: "2K", task: "UPSCALE" } },
    })
    // One image per input, in input order.
    expect(outputs.map(({ out }) => path.basename(out))).toEqual(["cat.png", "cat-1.jpg"])
  })

  test.each([
    ["imagegen at 8K", () => generate({ resolution: "8K" })],
    ["an edit at 4K", () => edit({ resolution: "4K" })],
    ["an upscale of one image to 8K", () => edit({ prompt: "", task: "upscale", resolution: "8K" })],
    [
      "an upscale of four images to 4K",
      () => edit({ prompt: "", task: "upscale", resolution: "4K", images: Array(4).fill("ref.png") }),
    ],
    ["a mask at 1K", () => edit({ images: ["base.png"], mask: "mask.png", resolution: "1K" })],
    ["a custom size", () => generate({ resolution: "1024x8192" })],
  ])("accepts %s", async (_name, call) => {
    const fetchMock = stubFetch()

    await call().result

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe("Gemini API argument validation", () => {
  // Each case is otherwise valid, so only the named rule can refuse it.
  test.each([
    [
      "an aspect ratio with a custom size",
      () => generate({ resolution: "1536x864", aspect_ratio: "16:9" }),
      "aspect_ratio",
    ],
    ["a transparent JPEG", () => generate({ background: "transparent", output_format: "jpeg" }), "needs PNG output"],
    ["a transparent SVG", () => generate({ background: "transparent", output_format: "svg" }), "ask in the prompt"],
    ["SVG at 4K", () => generate({ output_format: "svg", resolution: "4K" }), "svg output takes resolution 1K or 2K"],
    ["SVG at 8K", () => generate({ output_format: "svg", resolution: "8K" }), "svg output takes resolution 1K or 2K"],
    ["SVG at a custom size", () => generate({ output_format: "svg", resolution: "1024x1024" }), "1K or 2K"],
    ["the 512 size", () => generate({ resolution: "512" }), 'Unsupported resolution "512"'],
    ["a lower-case preset", () => generate({ resolution: "2k" }), 'Unsupported resolution "2k"'],
    ["a custom size beyond 8:1", () => generate({ resolution: "4500x500" }), "between 1:8 and 8:1"],
    ["an undocumented aspect ratio", () => generate({ aspect_ratio: "2:1" }), "at aspect_ratio"],
    ["an undocumented thinking level", () => generate({ thinking_level: "low" }), "at thinking_level"],
    ["an upper-case background", () => generate({ background: "TRANSPARENT" }), "at background"],
    ["another model", () => generate({ model: "gemini-nano-banana-pro" }), "at model"],
    ["webp output", () => generate({ output_format: "webp" }), "at output_format"],
    ["a size", () => generate({ size: "1024x1024" }), "takes resolution (1K, 2K, 4K, 8K or WIDTHxHEIGHT)"],
    ["a mask on imagegen", () => generate({ mask: "mask.png" }), "A mask applies to an existing image; use imageedit."],
    ["a task on imagegen", () => generate({ task: "upscale" }), "use imageedit with task upscale"],
    ["an empty prompt", () => generate({ prompt: "" }), "Write a prompt"],
    ["an edit without a prompt text", () => edit({ prompt: "" }), "Only task upscale takes an empty prompt"],
    [
      "an upscale with a prompt",
      () => edit({ task: "upscale", resolution: "2K" }),
      "task upscale takes an empty prompt",
    ],
    ["an upscale without a resolution", () => edit({ prompt: "", task: "upscale" }), "needs resolution 2K, 4K or 8K"],
    [
      "an upscale to 1K",
      () => edit({ prompt: "", task: "upscale", resolution: "1K" }),
      "needs resolution 2K, 4K or 8K",
    ],
    [
      "an upscale to a custom size",
      () => edit({ prompt: "", task: "upscale", resolution: "2048x2048" }),
      "needs resolution 2K, 4K or 8K",
    ],
    [
      "an upscale with an aspect ratio",
      () => edit({ prompt: "", task: "upscale", resolution: "2K", aspect_ratio: "1:1" }),
      "omit aspect_ratio",
    ],
    [
      "an upscale with a mask",
      () => edit({ prompt: "", task: "upscale", resolution: "2K", images: ["base.png"], mask: "mask.png" }),
      "task upscale takes no mask",
    ],
    [
      "an upscale to SVG",
      () => edit({ prompt: "", task: "upscale", resolution: "2K", output_format: "svg" }),
      "returns raster images",
    ],
    [
      "an upscale with a background",
      () => edit({ prompt: "", task: "upscale", resolution: "2K", background: "opaque" }),
      "takes no background",
    ],
    [
      "an upscale with a thinking level",
      () => edit({ prompt: "", task: "upscale", resolution: "2K", thinking_level: "high" }),
      "takes no thinking_level",
    ],
    [
      "an upscale of five images to 4K",
      () => edit({ prompt: "", task: "upscale", resolution: "4K", images: Array(5).fill("ref.png") }),
      "at most 4 images",
    ],
    [
      "an edit at 8K",
      () => edit({ resolution: "8K" }),
      "8K on imageedit is only for task upscale with exactly one image",
    ],
    [
      "an upscale of two images to 8K",
      () => edit({ prompt: "", task: "upscale", resolution: "8K", images: ["ref.png", "ref.png"] }),
      "exactly one image",
    ],
    [
      "a mask with SVG output",
      () => edit({ images: ["base.png"], mask: "mask.png", output_format: "svg" }),
      "svg output takes no mask",
    ],
    [
      "a mask at 4K",
      () => edit({ images: ["base.png"], mask: "mask.png", resolution: "4K" }),
      "use resolution 1K or 2K",
    ],
    [
      "a mask at a custom size",
      () => edit({ images: ["base.png"], mask: "mask.png", resolution: "1024x512" }),
      "use resolution 1K or 2K",
    ],
    [
      "a mask with an aspect ratio it does not change",
      () => edit({ images: ["base.png"], mask: "mask.png", aspect_ratio: "1:1" }),
      "keeps the base image's shape",
    ],
    [
      "grounding with SVG output",
      () => generate({ grounding: "web", output_format: "svg" }),
      "svg output takes no grounding",
    ],
    [
      "grounding with SVG output on imageedit",
      () => edit({ grounding: "web_and_image", output_format: "svg" }),
      "svg output takes no grounding",
    ],
    [
      "an upscale with grounding",
      () => edit({ prompt: "", task: "upscale", resolution: "2K", grounding: "web" }),
      "task upscale takes no grounding",
    ],
    ["an unknown grounding mode", () => generate({ grounding: "image" }), "at grounding"],
    ["an unknown task", () => edit({ task: "segment" }), "at task"],
    ["a size on imageedit", () => edit({ size: "1024x1024" }), "takes resolution"],
  ])("refuses %s before permission or any request", async (_name, call, message) => {
    const fetchMock = stubFetch()
    const { authorized, result } = call()

    await expect(result).rejects.toThrow(message)

    expect(authorized).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("Gemini API responses", () => {
  const thoughtSignature = "x".repeat(4096)

  test("skips thought, text, tool call and tool response parts and saves each image part", async () => {
    stubFetch(() =>
      Response.json(
        candidate([
          { text: "**Design the apple**", thought: true },
          { ...part(JPEG_BUFFER, "image/jpeg"), thought: true },
          { thoughtSignature, toolCall: { toolType: "MEDIA_PROCESSING", id: "call_1" } },
          { thoughtSignature, toolResponse: { toolType: "MEDIA_PROCESSING", id: "call_1" } },
          { text: "Here is your image." },
          { ...part(PNG_BUFFER), thoughtSignature },
        ]),
      ),
    )

    const { outputs, message } = await generate().result

    expect(outputs).toEqual([{ out: path.join(dir, "cat.png"), versioned: false }])
    expect(await readFile(path.join(dir, "cat.png"))).toEqual(PNG_BUFFER)
    expect(await listed()).toEqual(["cat.png"])
    expect(message).not.toContain("Design the apple")
    expect(message).not.toContain("Here is your image")
  })

  test("saves SVG layering as the SVG first and its PNG preview second", async () => {
    stubFetch(() =>
      Response.json(candidate([part(SVG_BUFFER, "image/svg+xml"), { ...part(PNG_BUFFER), thoughtSignature }])),
    )

    const { outputs } = await generate({ output_format: "svg", out: "logo.svg" }).result

    expect(outputs).toEqual([
      { out: path.join(dir, "logo.svg"), versioned: false },
      { out: path.join(dir, "logo-1.png"), versioned: false },
    ])
    expect(await readFile(path.join(dir, "logo.svg"))).toEqual(SVG_BUFFER)
    expect(await readFile(path.join(dir, "logo-1.png"))).toEqual(PNG_BUFFER)
  })

  test("keeps the PNG preview when the SVG is refused, and rejects with an indexed error", async () => {
    // A raster layer whose bytes do not match its declared type is still refused.
    const rasterSvg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><image href="data:image/png;base64,${base64(JPEG_BUFFER)}" width="8" height="8"/></svg>`,
    )
    stubFetch(() => Response.json(candidate([part(rasterSvg, "image/svg+xml"), part(PNG_BUFFER)])))

    const error = await rejectionOf(generate({ output_format: "svg", out: "logo.svg" }).result)

    expect(error).toBeInstanceOf(ImageBatchError)
    expect((error as ImageBatchError).outputs).toEqual([{ out: path.join(dir, "logo.png"), versioned: false }])
    expect(error.message).toContain("Image 1: the backend returned an SVG this plugin will not save")
    expect(error.message).toContain(path.join(dir, "logo.png"))
    expect(error.message).toContain("Google may already have billed this generation.")
    expect(error.message).not.toContain(base64(JPEG_BUFFER))
    expect(await listed()).toEqual(["logo.png"])
  })

  test("keeps the images before a finish other than STOP and reports the stop as the last image's failure", async () => {
    stubFetch(() => Response.json(candidate([part(PNG_BUFFER)], { finishReason: "MAX_TOKENS" })))

    const error = await rejectionOf(generate().result)

    expect((error as ImageBatchError).outputs).toEqual([{ out: path.join(dir, "cat.png"), versioned: false }])
    expect(error.message).toContain("Image 2: Gemini API stopped before finishing (finishReason MAX_TOKENS)")
    expect(error.message).toContain("Do not repeat the call unchanged.")
    expect(await listed()).toEqual(["cat.png"])
  })

  test("refuses a blocked prompt, naming the block reason, even when an image part came back", async () => {
    stubFetch(() =>
      Response.json({ ...candidate([part(PNG_BUFFER)]), promptFeedback: { blockReason: "PROHIBITED_CONTENT" } }),
    )

    await expect(generate().result).rejects.toThrow(
      "Gemini API returned no image (blockReason PROHIBITED_CONTENT, finishReason STOP). Nothing was saved. Google may already have billed this generation. Do not repeat the call unchanged.",
    )
    expect(await listed()).toEqual([])
  })

  test("refuses a response without an image, naming the finish reason and a bounded message without the key", async () => {
    const finishMessage = `Unable to show the generated image (key ${KEY}). ${"y".repeat(1000)}`
    stubFetch(() =>
      Response.json({
        candidates: [
          { content: { parts: [{ text: "I can't do that." }] }, finishReason: "IMAGE_SAFETY", finishMessage },
        ],
      }),
    )

    const error = await rejectionOf(generate().result)

    expect(error.message).toStartWith(
      'Gemini API returned no image (finishReason IMAGE_SAFETY): "Unable to show the generated image (key [redacted]).',
    )
    expect(error.message).not.toContain(KEY)
    expect(error.message).not.toContain("I can't do that")
    expect(error.message.length).toBeLessThan(500)
  })

  test("names only enum-shaped reasons", async () => {
    stubFetch(() => Response.json({ candidates: [{ content: { parts: [] }, finishReason: "not <an> enum" }] }))

    await expect(generate().result).rejects.toThrow(
      /^Gemini API returned no image \(an unrecognized finishReason\)\. Nothing was saved\./,
    )
  })

  // Whether a reason refuses or stops the batch depends on its presence alone, never on whether it can be shown.
  test("refuses images under a block reason that is not enum-shaped", async () => {
    stubFetch(() => Response.json({ ...candidate([part(PNG_BUFFER)]), promptFeedback: { blockReason: "blocked <x>" } }))

    await expect(generate().result).rejects.toThrow(
      "Gemini API returned no image (an unrecognized blockReason, finishReason STOP). Nothing was saved.",
    )
    expect(await listed()).toEqual([])
  })

  for (const finishReason of ["stopped early", ""]) {
    test(`keeps the images before a finish reason that is not enum-shaped (${JSON.stringify(finishReason)}) and reports the stop`, async () => {
      stubFetch(() => Response.json(candidate([part(PNG_BUFFER)], { finishReason })))

      const error = await rejectionOf(generate().result)

      expect((error as ImageBatchError).outputs).toEqual([{ out: path.join(dir, "cat.png"), versioned: false }])
      expect(error.message).toContain("Image 2: Gemini API stopped before finishing (an unrecognized finishReason)")
      expect(await listed()).toEqual(["cat.png"])
    })
  }

  // An enum-shaped key would pass the reason filter, so only redaction keeps it out of those fields.
  const enumKey = "GEMINI_SECRET_KEY"
  const generateWithEnumKey = () => run("imagegen", { prompt: "a cat", out: "cat.png" }, { type: "key", key: enumKey })

  test("removes the key from every shown reason, and from the finish message before cutting it to length", async () => {
    const finishMessage = `${"y".repeat(295)}${enumKey} ${"y".repeat(100)}`
    stubFetch(() =>
      Response.json({
        promptFeedback: { blockReason: enumKey },
        candidates: [{ content: { parts: [] }, finishReason: enumKey, finishMessage }],
      }),
    )

    const error = await rejectionOf(generateWithEnumKey().result)

    expect(error.message).toContain(
      `(an unrecognized blockReason, an unrecognized finishReason): "${"y".repeat(295)}[reda"`,
    )
    expect(error.message).not.toContain(enumKey.slice(0, 5))
  })

  test("removes the key from Google's error status", async () => {
    stubFetch(() => Response.json({ error: { code: 400, message: "Bad request.", status: enumKey } }, { status: 400 }))

    const error = await rejectionOf(generateWithEnumKey().result)

    expect(error.message).toStartWith("Gemini API request failed (HTTP 400): Bad request.")
    expect(error.message).not.toContain(enumKey)
  })

  test("saves image parts around an inline part of another MIME type, reporting that part by index", async () => {
    stubFetch(() =>
      Response.json(
        candidate([part(PNG_BUFFER), part(Buffer.from("not an image"), "text/plain"), part(JPEG_BUFFER, "image/jpeg")]),
      ),
    )

    const error = await rejectionOf(generate().result)

    expect(error).toBeInstanceOf(ImageBatchError)
    const saved = (error as ImageBatchError).outputs.map(({ out }) => path.basename(out))
    expect(saved).toEqual(["cat.png", "cat-1.jpg"])
    expect(error.message).toContain("Image 2: ")
    expect(error.message).toContain("unsupported image type")
    expect((await listed()).sort()).toEqual([...saved].sort())
  })

  test("saves the images of a candidate without a finish reason", async () => {
    stubFetch(() => Response.json({ candidates: [{ content: { parts: [part(PNG_BUFFER)] } }] }))

    const { outputs } = await generate().result

    expect(outputs).toEqual([{ out: path.join(dir, "cat.png"), versioned: false }])
  })

  test("reads only the first candidate", async () => {
    stubFetch(() =>
      Response.json({
        candidates: [
          { content: { parts: [part(PNG_BUFFER)] }, finishReason: "STOP" },
          { content: { parts: [part(JPEG_BUFFER, "image/jpeg")] }, finishReason: "IMAGE_SAFETY" },
        ],
      }),
    )

    const { outputs } = await generate().result

    expect(outputs).toEqual([{ out: path.join(dir, "cat.png"), versioned: false }])
    expect(await listed()).toEqual(["cat.png"])
  })

  test("reports a rejected key with the status, Google's message and operator advice, without a retry", async () => {
    // The recorded answer to an invalid key.
    const fetchMock = stubFetch(() =>
      Response.json(
        {
          error: {
            code: 400,
            message: `API key not valid. Please pass a valid API key ${KEY}.`,
            status: "INVALID_ARGUMENT",
            details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID" }],
          },
        },
        { status: 400 },
      ),
    )

    const error = await rejectionOf(generate().result)

    expect(error.message).toBe(
      "Gemini API request failed (HTTP 400 INVALID_ARGUMENT): API key not valid. Please pass a valid API key [redacted]. Do not retry; the operator needs to check the Gemini API key.",
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test.each(["!", "?"])("ends a message closing with %p in one full stop before the hint", async (mark) => {
    stubFetch(() =>
      Response.json(
        { error: { code: 400, message: `Request rejected${mark}`, status: "INVALID_ARGUMENT" } },
        { status: 400 },
      ),
    )

    const error = await rejectionOf(generate().result)

    expect(error.message).toContain("(HTTP 400 INVALID_ARGUMENT): Request rejected. ")
    expect(error.message).not.toContain(`rejected${mark}`)
  })

  test("reports another rejection with Google's bounded message", async () => {
    const message = `Mask dimensions (512x512) must match base image dimensions (1024x1024). ${"z".repeat(1000)}`
    stubFetch(() => Response.json({ error: { code: 400, message, status: "INVALID_ARGUMENT" } }, { status: 400 }))

    const error = await rejectionOf(generate().result)

    expect(error.message).toStartWith(
      "Gemini API request failed (HTTP 400 INVALID_ARGUMENT): Mask dimensions (512x512) must match base image dimensions (1024x1024).",
    )
    expect(error.message).toEndWith("Do not repeat the call unchanged.")
    expect(error.message.length).toBeLessThan(600)
  })

  test("reports a transport failure by stage, without the runtime's message", async () => {
    globalThis.fetch = mock(async () => {
      throw new Error(`socket closed ${KEY}`)
    }) as unknown as typeof fetch

    const error = await rejectionOf(generate().result)

    expect(error.message).toStartWith("Gemini API failed while sending the request")
    expect(error.message).not.toContain("socket closed")
    expect(error.message).not.toContain(KEY)
  })

  test("refuses inline data that is not base64, naming the image without the payload", async () => {
    stubFetch(() =>
      Response.json(candidate([{ inlineData: { mimeType: "image/png", data: `${base64(PNG_BUFFER)}!SECRET` } }])),
    )

    const error = await rejectionOf(generate().result)

    expect(error.message).toContain("Invalid base64 image data.")
    expect(error.message).not.toContain("SECRET")
  })
})

describe("Gemini API grounding responses", () => {
  const SUGGESTIONS =
    '<style>.container{display:flex}</style><div class="container"><a class="chip" href="https://www.google.com/search?q=highest+grossing+film+2025">highest grossing film 2025</a></div>\n'
  const redirect = (token: string) => `https://vertexaisearch.cloud.google.com/grounding-api-redirect/${token}`
  const grounded =
    (metadata: Record<string, unknown>, parts: unknown[] = [part(PNG_BUFFER)]) =>
    () =>
      Response.json(candidate(parts, { groundingMetadata: metadata }))
  const entryPoint = { searchEntryPoint: { renderedContent: SUGGESTIONS } }
  const duty =
    "Show these Google Search Suggestions to the user together with the image, unmodified (Gemini API Terms)."

  test("saves the Search Suggestions unmodified beside the image and tells the agent to show them", async () => {
    stubFetch(grounded(entryPoint))

    const { outputs, message } = await generate({ grounding: "web" }).result

    const html = path.join(dir, "cat.search.html")
    expect(await readFile(html, "utf8")).toBe(SUGGESTIONS)
    // The HTML file is not an image: outputs lists the image alone, so the result keeps its single-image shape.
    expect(outputs).toEqual([{ out: path.join(dir, "cat.png"), versioned: false }])
    expect(message).toContain(`Google Search Suggestions (HTML) saved to ${html}. ${duty}`)
    expect((await listed()).sort()).toEqual(["cat.png", "cat.search.html"])
  })

  test("keeps the instruction when an inline preview is requested", async () => {
    stubFetch(grounded(entryPoint))

    const { message, preview } = await generate({ grounding: "web_and_image", preview: true }).result

    expect(preview?.bytes).toEqual(PNG_BUFFER)
    expect(message).toContain(duty)
  })

  test("versions the Search Suggestions name instead of overwriting an existing file", async () => {
    await writeFile(path.join(dir, "cat.search.html"), "earlier")
    stubFetch(grounded(entryPoint))

    const { message } = await generate({ grounding: "web" }).result

    expect(await readFile(path.join(dir, "cat.search.html"), "utf8")).toBe("earlier")
    expect(await readFile(path.join(dir, "cat-v2.search.html"), "utf8")).toBe(SUGGESTIONS)
    expect(message).toContain(`saved to ${path.join(dir, "cat-v2.search.html")}.`)
  })

  test("shows up to five web sources, dropping titles and links outside their forms, and counts image sources", async () => {
    const token = "AUZIYQEgsUybILquGO-Zgr7ubc7lnshmt2t2l6WtVH9O_tgjoHkF"
    const chunks = [
      { web: { uri: redirect(token), title: "youtube.com" } },
      { web: { uri: "https://evil.example/page?q=1", title: "Box office (2025)" } },
      { web: { uri: redirect(`${token}?x=1`), title: `<b>${KEY}</b>` } },
      { web: { uri: redirect(KEY), title: KEY } },
      { web: { title: "box office ".repeat(10).slice(0, 101) } },
      { web: { uri: redirect("sixth"), title: "sixth.example" } },
      { image: { uri: "https://images.example/a.png" } },
      { image: { uri: "https://images.example/b.png" } },
    ]
    stubFetch(
      grounded({
        ...entryPoint,
        groundingChunks: chunks,
        webSearchQueries: ["highest grossing film of 2025 secret-query"],
      }),
    )

    const { message } = await generate({ grounding: "web_and_image" }).result

    expect(message).toContain(`Web sources: "youtube.com" ("${redirect(token)}"), "Box office (2025)".`)
    expect(message).toContain("4 more web sources were not shown.")
    expect(message).toContain("2 image-search sources were returned.")
    for (const hidden of [KEY, "evil.example", "images.example", "sixth", "secret-query", "<b>", "?x=1"]) {
      expect(message).not.toContain(hidden)
    }
  })

  test.each([
    "sk-proj-abc123",
    "Bearer abc123",
    "token",
    "my secret value",
    "api key",
    "A".repeat(40),
    "https://evil.example/page",
    "evil.example:8080",
  ])("drops the source title %p and counts a source with nothing left to show", async (title) => {
    stubFetch(grounded({ ...entryPoint, groundingChunks: [{ web: { title: "Kept title" } }, { web: { title } }] }))

    const { message } = await generate({ grounding: "web" }).result

    expect(message).toContain('Web sources: "Kept title". 1 more web source was not shown.')
    expect(message).not.toContain(title)
  })

  test.each([
    ["a newline after the token", `${redirect("abc")}\n`],
    ["a prefix", `x${redirect("abc")}`],
    ["a suffix path", `${redirect("abc")}/evil`],
    ["a query", `${redirect("abc")}?q=1`],
    ["a fragment", `${redirect("abc")}#top`],
    ["a port", "https://vertexaisearch.cloud.google.com:443/grounding-api-redirect/abc"],
    ["an uppercase scheme", "HTTPS://vertexaisearch.cloud.google.com/grounding-api-redirect/abc"],
    ["a 513-character token", redirect("a".repeat(513))],
  ])("shows the title alone when the source link has %s", async (_, uri) => {
    stubFetch(grounded({ ...entryPoint, groundingChunks: [{ web: { uri, title: "Box office" } }] }))

    const { message } = await generate({ grounding: "web" }).result

    expect(message).toContain('Web sources: "Box office".')
    expect(message).not.toContain("grounding-api-redirect")
  })

  test("shows a source link with a 512-character token", async () => {
    const uri = redirect("a".repeat(512))
    stubFetch(grounded({ ...entryPoint, groundingChunks: [{ web: { uri, title: "Box office" } }] }))

    const { message } = await generate({ grounding: "web" }).result

    expect(message).toContain(`Web sources: "Box office" ("${uri}").`)
  })

  test("says no Search Suggestions were returned and saves no file when the model did not search", async () => {
    stubFetch()

    const { message } = await generate({ grounding: "web" }).result

    expect(message).toContain("Grounding was requested, but no Search Suggestions were returned, so none were saved.")
    expect(message).not.toContain(duty)
    expect(await listed()).toEqual(["cat.png"])
  })

  test.each([
    ["an object", { html: SUGGESTIONS }],
    ["an empty string", ""],
  ])("treats Search Suggestions given as %s as not returned", async (_, renderedContent) => {
    stubFetch(grounded({ searchEntryPoint: { renderedContent } }))

    const { message } = await generate({ grounding: "web" }).result

    expect(message).toContain("no Search Suggestions were returned")
    expect(message).not.toContain(duty)
    expect(await listed()).toEqual(["cat.png"])
  })

  test("saves no Search Suggestions when no image was saved", async () => {
    // Two images, so the batch path runs to its end with nothing saved.
    const bad = part(Buffer.from("not an image"))
    stubFetch(grounded(entryPoint, [bad, bad]))

    const error = await rejectionOf(generate({ grounding: "web" }).result)

    expect(error.message).toContain("unsupported image type")
    expect(error.message).not.toContain(duty)
    expect(await listed()).toEqual([])
  })

  test("keeps the image and rejects with its path when the Search Suggestions are over 64 KiB", async () => {
    stubFetch(grounded({ searchEntryPoint: { renderedContent: "x".repeat(64 * 1024 + 1) } }))

    const error = await rejectionOf(generate({ grounding: "web" }).result)

    expect(error).toBeInstanceOf(ImageBatchError)
    expect((error as ImageBatchError).outputs).toEqual([{ out: path.join(dir, "cat.png"), versioned: false }])
    expect(error.message).toContain(
      "Search Suggestions: they are 65537 bytes, over the 65536-byte limit, and were not saved",
    )
    expect(error.message).toContain("Do not repeat the call unchanged.")
    expect(await listed()).toEqual(["cat.png"])
  })

  // "€" is three UTF-8 bytes, so these sizes are bytes, not characters.
  test.each([
    ["ASCII", "x".repeat(64 * 1024)],
    ["multi-byte", `${"€".repeat(21845)}x`],
  ])("saves exactly 64 KiB of %s Search Suggestions", async (_, text) => {
    stubFetch(grounded({ searchEntryPoint: { renderedContent: text } }))

    await generate({ grounding: "web" }).result

    expect(await readFile(path.join(dir, "cat.search.html"), "utf8")).toBe(text)
  })

  test("measures the 64 KiB limit in UTF-8 bytes", async () => {
    stubFetch(grounded({ searchEntryPoint: { renderedContent: "€".repeat(21846) } }))

    const error = await rejectionOf(generate({ grounding: "web" }).result)

    expect(error.message).toContain("Search Suggestions: they are 65538 bytes, over the 65536-byte limit")
    expect(await listed()).toEqual(["cat.png"])
  })
})

describe("imagegen_models for the Gemini API", () => {
  // The default load shares the tools between providers, so per-provider tool descriptions do not reach the agent;
  // the structured answer has to carry the guidance.
  test("answers locally with the one model, its operations, each tool's arguments and its guidance", async () => {
    const fetchMock = stubFetch()
    const loaded = await loadV2Tool({ directory: dir })

    const { output, text } = await loaded.models({ provider: "gemini-api", model: "gemini-nano-banana-3" })

    const [info] = output.providers
    expect(info).toMatchObject({
      provider: "gemini-api",
      source: "local",
      defaultModel: "gemini-nano-banana-3",
      models: [{ id: "gemini-nano-banana-3", operations: ["generate", "edit"] }],
    })
    expect(info.details?.map((detail) => detail.tool)).toEqual(["imagegen", "imageedit"])
    for (const detail of info.details ?? []) {
      expect(loaded.toolNamed(detail.tool).input.safeParse(detail.example).success).toBe(true)
    }
    const edit = info.details?.find((detail) => detail.tool === "imageedit")
    expect(edit?.properties.task).toMatchObject({ anyOf: [{ enum: ["upscale"] }, { type: "null" }] })
    expect(edit?.properties.images).toMatchObject({ maxItems: 14 })
    for (const cue of ["several candidates", "512 size"]) expect(info.guidance).toContain(cue)
    expect(info.models[0].controls).toContain("grounding")
    expect(edit?.properties.grounding).toMatchObject({
      description: expect.stringContaining("cannot search for people"),
    })
    const generateNotes = info.details?.find((detail) => detail.tool === "imagegen")?.notes
    expect(generateNotes).toContain("fetches those fonts from Google")
    expect(generateNotes).not.toContain("layer decomposition")
    for (const cue of ["fetches those fonts from Google", "layer decomposition", "segmentation"]) {
      expect(edit?.notes).toContain(cue)
    }
    expect(text).toContain("opposite of an alpha mask")
    expect([...loaded.calls.assert, ...loaded.calls.active, ...loaded.calls.resolve]).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  // Discovery without a provider keeps each provider's guidance but not its tool notes, so the guidance carries the
  // grounding duties.
  test("states the grounding duties in the multi-provider discovery answer", async () => {
    const loaded = await loadV2Tool({ directory: dir })

    const { output } = await loaded.models({})

    const info = output.providers.find((entry) => entry.provider === "gemini-api")
    expect(output.providers.length).toBeGreaterThan(1)
    expect(info?.details).toBeUndefined()
    const [offered, excluded] = info?.guidance.split("Not offered:") ?? []
    for (const cue of [
      "Opt-in grounding",
      "can bill Google Search requests",
      ".search.html must be shown to the user with the image, unmodified",
      "image search cannot search for people",
    ]) {
      expect(offered).toContain(cue)
    }
    expect(excluded).not.toContain("grounding")
  })

  // Another provider may be disabled, so the Gemini descriptions explain the contrast without naming one.
  test("describes its tools without naming another provider", async () => {
    const loaded = await loadV2Tool({ directory: dir, backend: "gemini-api" })

    for (const name of ["imagegen", "imageedit", "imagegen_models"]) {
      const tool = loaded.toolNamed(name)
      expect(`${tool.description} ${JSON.stringify(tool.input.toJSONSchema())}`).not.toMatch(/openai|codex|nano-gpt/)
    }
  })
})
