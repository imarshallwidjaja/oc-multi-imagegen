import { z } from "zod"
import type { CredentialSpec, KeyCredential } from "./credential"
import type { OutputFormat } from "./image-format"
import {
  defineImageTool,
  defineInfoTool,
  describeEditTool,
  describeGenerationTool,
  type EditToolSpec,
  type GenerationToolSpec,
} from "./imagegen"
import { toolDetail } from "./models"
import { decodeImage, type ProviderImages } from "./provider-images"
import {
  GENERATION_MOVED_ARGUMENTS,
  IMAGEEDIT_TOOL,
  IMAGEGEN_TOOL,
  MODELS_TOOL,
  NO_REFERENCES,
  outField,
  PROMPT_DESCRIPTION,
  previewField,
  REFERENCE_ENTRIES,
  strictArgs,
} from "./schema"
import type { Backend } from "./types"

// Google Gemini API generateContent with Nano Banana 3. One request per call, in the documented JSON form: references
// and the mask as inlineData parts, the prompt as a text part, and the image controls in generationConfig.imageConfig.
// https://ai.google.dev/gemini-api/docs/image-generation
const MODELS = ["gemini-nano-banana-3"] as const
const DEFAULT_MODEL = MODELS[0]
const endpoint = (model: string) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`

// The model sends nothing until the image is done (an 8K PNG took about a minute), and Bun's fetch fails a request
// after 300 s without traffic. Bun's per-request `timeout` replaces that idle deadline; the host signal still cancels.
const IDLE_TIMEOUT_MS = 15 * 60 * 1000

const ASPECT_RATIOS = [
  "1:1",
  "1:4",
  "1:8",
  "2:3",
  "3:2",
  "3:4",
  "4:1",
  "4:3",
  "4:5",
  "5:4",
  "8:1",
  "9:16",
  "16:9",
  "21:9",
] as const
const RESOLUTION_PRESETS = ["1K", "2K", "4K", "8K"] as const
type Preset = (typeof RESOLUTION_PRESETS)[number]
const isPreset = (value: string): value is Preset => (RESOLUTION_PRESETS as readonly string[]).includes(value)
const BACKGROUNDS = ["auto", "opaque", "transparent"] as const
const THINKING_LEVELS = ["minimal", "medium", "high"] as const
const OUTPUT_FORMATS = ["png", "jpeg", "svg"] as const satisfies readonly OutputFormat[]
const RESPONSE_MIME_TYPES = { png: "IMAGE_PNG", jpeg: "IMAGE_JPEG" } as const

// Reference limits: up to 14 PNG, JPEG or WebP images, each data URL as long as the OpenAI Images API allows.
const MAX_REFERENCE_IMAGES = 14
const MAX_DATA_URL_LENGTH = 20971520
const REFERENCE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const

// Plugin limits on the response size: an 8K PNG measured 116 MB. 8K edits are upscales of exactly one image, and an
// upscale to 4K takes at most four.
const MAX_4K_UPSCALE_IMAGES = 4

// A custom size is WIDTHxHEIGHT in pixels with an aspect ratio between 1:8 and 8:1; Google enforces the pixel area.
const CUSTOM_SIZE = /^([1-9]\d{0,4})x([1-9]\d{0,4})$/
const CUSTOM_RULE = "WIDTHxHEIGHT in pixels with an aspect ratio between 1:8 and 8:1, for example 1536x864"

const resolutionField = z
  .string()
  .superRefine((value, ctx) => {
    if (isPreset(value)) return
    const match = CUSTOM_SIZE.exec(value)
    const problem = !match
      ? `Use 1K, 2K, 4K, 8K or ${CUSTOM_RULE}.`
      : Number(match[1]) > Number(match[2]) * 8 || Number(match[2]) > Number(match[1]) * 8
        ? `The aspect ratio must be between 1:8 and 8:1 (${CUSTOM_RULE}).`
        : undefined
    if (problem)
      ctx.addIssue({ code: "custom", message: `Unsupported resolution ${JSON.stringify(value)}. ${problem}` })
  })
  .nullish()
  .describe(
    `Optional output size: 1K, 2K, 4K or 8K, or a custom ${CUSTOM_RULE}, sent unchanged; Google rejects a custom size whose area is outside its limits (roughly 512x512 to 2048x2048 pixels). Omitted, nothing is sent and the API uses 1K. A custom size takes no aspect_ratio. 8K makes a PNG of over 100 MB.`,
  )

const generateControls = {
  model: z
    .enum(MODELS)
    .nullish()
    .describe(`Optional model, ${DEFAULT_MODEL} (Nano Banana 3, the default and the only model this provider takes).`),
  aspect_ratio: z
    .enum(ASPECT_RATIOS)
    .nullish()
    .describe(
      "Optional aspect ratio. Omitted, nothing is sent and the model picks one, which varies between calls: set it whenever the shape matters.",
    ),
  resolution: resolutionField,
  background: z
    .enum(BACKGROUNDS)
    .nullish()
    .describe(
      "Optional background: auto, opaque or transparent. Omitted, nothing is sent and the model decides. transparent makes a cut-out with alpha; it needs PNG output, so it refuses output_format jpeg and svg (for an SVG with a clear background, ask for it in the prompt). The tool reports measured PNG alpha without modifying pixels.",
    ),
  output_format: z
    .enum(OUTPUT_FORMATS)
    .nullish()
    .describe(
      "Optional output format: png, jpeg or svg. Omitted, nothing is sent and the API returns JPEG for an opaque image and PNG for a transparent one (unlike providers that default to PNG). svg asks for layered vector artwork: the response holds the SVG and a flattened PNG preview, both saved (the SVG as out, the PNG as out-1.png); it takes resolution 1K or 2K only, and no transparent background.",
    ),
  thinking_level: z
    .enum(THINKING_LEVELS)
    .nullish()
    .describe(
      "Optional thinking level before rendering: minimal, medium or high. Omitted, nothing is sent and the model uses medium. Thinking tokens are billed.",
    ),
  preview: previewField(),
}

const generateShape = {
  prompt: z.string().min(1, "Write a prompt describing the image.").describe(PROMPT_DESCRIPTION.generate),
  out: outField(OUTPUT_FORMATS),
  ...generateControls,
}

const MASK_RULE =
  "a PNG without any transparency and the same pixel dimensions as images[0] after EXIF orientation, checked before the request: white pixels (above 127) mark the area to edit and black pixels the area to keep. This is the opposite of an alpha mask, where transparent pixels mark the edit."

const editShape = {
  prompt: z
    .string()
    .describe(
      `${PROMPT_DESCRIPTION.edit} Required: describe the edit for an ordinary edit, and pass an empty string "" with task upscale, because Google refuses text with upscaling.`,
    ),
  out: outField(OUTPUT_FORMATS),
  images: z
    .array(z.string().min(1), {
      error: (issue) => (issue.input == null ? `Missing images. ${NO_REFERENCES}` : undefined),
    })
    .min(1, NO_REFERENCES)
    .max(MAX_REFERENCE_IMAGES, `${IMAGEEDIT_TOOL} takes at most ${MAX_REFERENCE_IMAGES} reference images.`)
    .describe(
      `Required reference images, 1 to ${MAX_REFERENCE_IMAGES}: ${REFERENCE_ENTRIES}. They are sent in order, so call them Image 1, Image 2 in the prompt. Each file must be PNG, JPEG or WebP, and each encoded data URL, including a mask's, is limited to ${MAX_DATA_URL_LENGTH} characters. Their contents are uploaded to Google.`,
    ),
  mask: z
    .string()
    .min(1)
    .nullish()
    .describe(
      `Optional inpainting mask for images[0], a local path or https URL like images: ${MASK_RULE} The output keeps the base image's size, so a mask takes no aspect_ratio, resolution only 1K or 2K, no task and no svg output. Google also needs at least one white pixel and an opaque base image between 512x512 pixels and the 2K budget.`,
    ),
  task: z
    .enum(["upscale"])
    .nullish()
    .describe(
      `Optional task. upscale returns one image per reference, in order, at resolution 2K, 4K or 8K, which it requires; send prompt "" and no aspect_ratio, mask, background, thinking_level or svg output. 4K takes at most ${MAX_4K_UPSCALE_IMAGES} images and 8K exactly one (plugin limits on response size); Google needs a 2K-tier input for 8K, so upscale to 2K first.`,
    ),
  ...generateControls,
}

type Issue = (path: string, message: string) => void
const issuer =
  (ctx: z.RefinementCtx): Issue =>
  (path, message) =>
    ctx.addIssue({ code: "custom", path: [path], message })

type Controls = z.output<z.ZodObject<typeof generateControls>>

// The rules both tools apply to the output controls.
function checkControls(args: Controls, issue: Issue) {
  const resolution = args.resolution
  const custom = resolution != null && !isPreset(resolution)
  if (custom && args.aspect_ratio != null) {
    issue(
      "aspect_ratio",
      "A custom WIDTHxHEIGHT resolution sets the shape; omit aspect_ratio or use a preset resolution.",
    )
  }
  if (args.background === "transparent" && args.output_format === "jpeg") {
    issue("background", "A transparent background needs PNG output, not jpeg. Use output_format png or omit it.")
  }
  if (args.output_format === "svg") {
    if (args.background === "transparent") {
      issue(
        "background",
        "svg output takes no transparent background. For an SVG with a clear background, omit background and ask in the prompt for no background rectangle or canvas fill.",
      )
    }
    if (resolution != null && resolution !== "1K" && resolution !== "2K") {
      issue("resolution", "svg output takes resolution 1K or 2K only, because its embedded layers stop at 2K.")
    }
  }
}

const generateSchema = strictArgs(IMAGEGEN_TOOL, generateShape, {
  ...GENERATION_MOVED_ARGUMENTS,
  mask: `A mask applies to an existing image; use ${IMAGEEDIT_TOOL}.`,
  task: `Upscaling applies to existing images; use ${IMAGEEDIT_TOOL} with task upscale.`,
  size: "This provider takes resolution (1K, 2K, 4K, 8K or WIDTHxHEIGHT) and aspect_ratio instead of size.",
}).superRefine((args, ctx) => checkControls(args, issuer(ctx)))

const editSchema = strictArgs(IMAGEEDIT_TOOL, editShape, {
  size: "This provider takes resolution (1K, 2K, 4K, 8K or WIDTHxHEIGHT) and aspect_ratio instead of size.",
}).superRefine((args, ctx) => {
  const issue = issuer(ctx)
  checkControls(args, issue)
  const upscale = args.task === "upscale"
  const resolution = args.resolution
  if (upscale) {
    if (args.prompt !== "")
      issue("prompt", 'task upscale takes an empty prompt (""); Google refuses text with upscaling.')
    if (resolution == null || !["2K", "4K", "8K"].includes(resolution)) {
      issue("resolution", "task upscale needs resolution 2K, 4K or 8K.")
    }
    if (args.aspect_ratio != null) issue("aspect_ratio", "task upscale keeps each image's shape; omit aspect_ratio.")
    if (args.output_format === "svg") issue("output_format", "task upscale returns raster images; omit svg.")
    if (args.background != null) issue("background", "task upscale takes no background.")
    if (args.thinking_level != null) issue("thinking_level", "task upscale takes no thinking_level.")
    if (resolution === "4K" && args.images.length > MAX_4K_UPSCALE_IMAGES) {
      issue(
        "images",
        `task upscale to 4K takes at most ${MAX_4K_UPSCALE_IMAGES} images (a plugin limit on response size).`,
      )
    }
  } else if (args.prompt === "") {
    issue("prompt", "Describe the edit. Only task upscale takes an empty prompt.")
  }
  if (resolution === "8K" && (!upscale || args.images.length !== 1)) {
    issue(
      "resolution",
      "8K on imageedit is only for task upscale with exactly one image (a plugin limit on response size). Use 4K or less, or upscale one image to 8K.",
    )
  }
  if (args.mask != null) {
    if (upscale) issue("mask", "task upscale takes no mask.")
    if (args.output_format === "svg") issue("mask", "svg output takes no mask.")
    if (resolution != null && resolution !== "1K" && resolution !== "2K") {
      issue("mask", "A mask keeps the base image's size: use resolution 1K or 2K, or omit it.")
    }
    if (args.aspect_ratio != null) issue("mask", "A mask keeps the base image's shape; omit aspect_ratio.")
  }
})

type GenerateArgs = z.output<typeof generateSchema>
type EditArgs = z.output<typeof editSchema>

const geminiCredential = {
  type: "key",
  provider: "google-images",
  label: "Google Gemini API",
  environmentVariable: "OC_MULTI_IMAGEGEN_GEMINI_API_KEY",
} as const satisfies CredentialSpec

// Appended to failures once the request has gone out, when Google may already have billed it.
const CHARGE_NOTE = "Google may already have billed this generation."
const NOTHING_SAVED = `Nothing was saved. ${CHARGE_NOTE}`
const NO_REPEAT = "Do not repeat the call unchanged."
const UNUSABLE = "Gemini API returned a response this plugin cannot use"

const MAX_DETAIL_LENGTH = 500
const MAX_FINISH_MESSAGE_LENGTH = 300
// The key is removed from every provider field shown, before any cut to length.
const redacted = (text: string, key: string) => text.replaceAll(key, "[redacted]")
const shown = (text: string, key: string, limit: number) => redacted(text, key).slice(0, limit)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

// Only enum-shaped values from a response are shown, such as IMAGE_SAFETY or INVALID_ARGUMENT. This filters the display
// alone: whether a reason is present never depends on its shape.
const enumValue = (value: unknown, key: string) => {
  const text = typeof value === "string" ? redacted(value, key) : undefined
  return text !== undefined && /^[A-Z][A-Z0-9_]{0,63}$/.test(text) ? text : undefined
}
const present = (value: unknown) => value !== undefined && value !== null && value !== ""
const describeReason = (field: string, value: unknown, key: string) => {
  const name = enumValue(value, key)
  return name ? `${field} ${name}` : `an unrecognized ${field}`
}

// A reference data URL as an inlineData part's MIME type and base64 data.
function inlineData(dataUrl: string) {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl)
  // readReferenceImages builds every data URL in this form, so a miss means the loader changed.
  if (!match) throw new Error("A reference image is not a base64 data URL.")
  return { mimeType: match[1], data: match[2] }
}

function imageConfig(args: GenerateArgs | EditArgs) {
  const task = args.output_format === "svg" ? "SVG_LAYERING" : "task" in args && args.task ? "UPSCALE" : undefined
  return {
    ...(args.aspect_ratio != null ? { aspectRatio: args.aspect_ratio } : {}),
    ...(args.resolution != null ? { imageSize: args.resolution } : {}),
    ...(args.background != null ? { background: args.background.toUpperCase() } : {}),
    ...(task ? { task } : {}),
  }
}

// Every control is sent only when set, so the API keeps its defaults. Thoughts, tools and candidate counts are never
// asked for.
function generationConfig(args: GenerateArgs | EditArgs) {
  const format = args.output_format
  const config = imageConfig(args)
  return {
    responseModalities: ["IMAGE"],
    ...(format === "png" || format === "jpeg"
      ? { responseFormat: { image: { mimeType: RESPONSE_MIME_TYPES[format] } } }
      : {}),
    ...(Object.keys(config).length ? { imageConfig: config } : {}),
    ...(args.thinking_level != null ? { thinkingConfig: { thinkingLevel: args.thinking_level } } : {}),
  }
}

// References first, in order; with a mask, images[0] is tagged as the base image and the mask follows it. The prompt
// comes last, except for an upscale, which Google refuses with any text part.
function contentParts(args: GenerateArgs | EditArgs, references: string[], mask?: string) {
  const parts: Record<string, unknown>[] = references.map((dataUrl, index) => ({
    inlineData: inlineData(dataUrl),
    ...(mask && index === 0 ? { imageMetadata: { referenceType: "BASE_IMAGE" } } : {}),
  }))
  if (mask) parts.splice(1, 0, { inlineData: inlineData(mask), imageMetadata: { referenceType: "MASK" } })
  if (!("task" in args && args.task === "upscale")) parts.push({ text: args.prompt })
  return parts
}

// Google reports errors as { error: { code, message, status, details } }. The key is removed before the message is
// cut to length; anything that is not that shape is shown as bounded text.
function describeFailure(status: number, text: string, key: string): string {
  let code: string | undefined
  let detail = text
  let invalidKey = false
  try {
    const body: unknown = JSON.parse(text)
    const error = isRecord(body) && isRecord(body.error) ? body.error : undefined
    code = enumValue(error?.status, key)
    if (typeof error?.message === "string") detail = error.message
    invalidKey =
      Array.isArray(error?.details) &&
      error.details.some((entry) => isRecord(entry) && entry.reason === "API_KEY_INVALID")
  } catch {
    // Not JSON: the text is shown as it is.
  }
  const message = shown(detail, key, MAX_DETAIL_LENGTH)
  const hint =
    invalidKey || status === 401 || status === 403
      ? "Do not retry; the operator needs to check the Gemini API key."
      : status === 429
        ? "Do not retry; the quota or rate limit needs the operator."
        : NO_REPEAT
  return `Gemini API request failed (HTTP ${status}${code ? ` ${code}` : ""})${message ? `: ${message}` : ""}. ${hint}`
}

// Image parts are read in order. Thought parts, text, tool calls and tool responses are skipped; every inlineData part
// becomes one image, decoded only when it is saved, and the saver refuses a format the tool does not save.
function readImages(body: unknown, key: string): ProviderImages {
  if (!isRecord(body)) throw new Error(`${UNUSABLE}: the body is not a JSON object. ${NOTHING_SAVED}`)
  const blockReason = isRecord(body.promptFeedback) ? body.promptFeedback.blockReason : undefined
  const candidate = Array.isArray(body.candidates) && isRecord(body.candidates[0]) ? body.candidates[0] : undefined
  const finishReason = candidate?.finishReason
  const blocked = present(blockReason)
  // Any reported finish reason other than STOP, an empty one included, means the response may be incomplete.
  const finished = finishReason !== undefined && finishReason !== null
  const unfinished = finished && finishReason !== "STOP"
  const finishMessage =
    typeof candidate?.finishMessage === "string" ? shown(candidate.finishMessage, key, MAX_FINISH_MESSAGE_LENGTH) : ""
  const parts = isRecord(candidate?.content) && Array.isArray(candidate.content.parts) ? candidate.content.parts : []
  const inline = parts.filter(
    (part) => isRecord(part) && part.thought !== true && part.inlineData !== undefined && part.inlineData !== null,
  ) as Array<{ inlineData: unknown }>
  const reasons = [
    ...(blocked ? [describeReason("blockReason", blockReason, key)] : []),
    ...(finished ? [describeReason("finishReason", finishReason, key)] : []),
  ].join(", ")
  const because = `${reasons ? ` (${reasons})` : ""}${finishMessage ? `: ${JSON.stringify(finishMessage)}` : ""}`
  if (blocked || !inline.length) {
    throw new Error(`Gemini API returned no image${because}. ${NOTHING_SAVED} ${NO_REPEAT}`)
  }
  const images: ProviderImages["images"] = inline.map(({ inlineData }, index) => () => {
    const data = isRecord(inlineData) ? inlineData.data : undefined
    return decodeImage(data, `${UNUSABLE}: image ${index + 1} has no base64 data.`)
  })
  if (unfinished) {
    images.push(() => {
      throw new Error(`Gemini API stopped before finishing${because}; any images before this one were kept.`)
    })
  }
  return { images, report: "" }
}

// Sends one request. Nothing is retried and no other model is tried.
async function requestImages(
  { key }: KeyCredential,
  args: GenerateArgs | EditArgs,
  signal: AbortSignal,
  references: string[] = [],
  mask?: string,
): Promise<ProviderImages> {
  const body = JSON.stringify({
    contents: [{ role: "user", parts: contentParts(args, references, mask) }],
    generationConfig: generationConfig(args),
  })
  // Bun's fetch takes `timeout` as its idle deadline; the DOM RequestInit type does not declare it.
  const init: RequestInit & { timeout: number } = {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body,
    signal,
    timeout: IDLE_TIMEOUT_MS,
  }
  // A failed step is reported by stage alone: the runtime's message is not the provider's and adds nothing usable.
  const step = async <T>(stage: string, run: () => Promise<T>) => {
    try {
      return await run()
    } catch {
      signal.throwIfAborted()
      throw new Error(`Gemini API failed while ${stage}. ${NOTHING_SAVED} ${NO_REPEAT}`)
    }
  }
  const res = await step(
    `sending the request (the connection failed or stayed silent for ${IDLE_TIMEOUT_MS / 60000} minutes)`,
    () => fetch(endpoint(args.model ?? DEFAULT_MODEL), init),
  )
  const text = await step("reading the response", () => res.text())
  signal.throwIfAborted()
  if (!res.ok) throw new Error(describeFailure(res.status, text, key))
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    // The parser's message quotes the body, so only the fact is reported.
    throw new Error(`${UNUSABLE}: it is not JSON. ${NOTHING_SAVED}`)
  }
  return readImages(parsed, key)
}

const SUBJECT = "the Google Gemini API (Nano Banana 3)"
const DISCOVERY = `Call ${MODELS_TOOL} first with provider "gemini-api" for the controls and limits.`
const KEY_DETAIL = `The key is ${geminiCredential.environmentVariable} in the OpenCode process environment, else the saved ${geminiCredential.provider} credential.`
const requires = (sent: string) => `Needs a Google Gemini API key; ${sent} sent to Google, which bills the account.`
const CONTROLS = `Controls: aspect_ratio (${ASPECT_RATIOS.join(", ")}; omitted, the model picks one, so set it when the shape matters); resolution 1K (the default), 2K, 4K, 8K or a custom WIDTHxHEIGHT; background auto, opaque or transparent (transparent needs PNG output); output_format png, jpeg or svg (omitted, JPEG for an opaque image and PNG for a transparent one); thinking_level minimal, medium (the default) or high, billed as tokens.`
const SVG_OUTPUT =
  "output_format svg asks for layered vector artwork at 1K or 2K and also returns a flattened PNG preview; both are saved, the SVG first. SVG layering from text often embeds raster layers or web-font imports, which this plugin refuses while keeping the PNG preview; for a pure vector SVG, pass a reference image to imageedit with output_format svg."
const RESULT_FORMATS =
  "The result reports pixel dimensions for PNG and JPEG and the viewBox or width and height for SVG. An SVG is refused unless it is a static vector document without scripts, external resources or embedded rasters."
const PROMPT_TECHNIQUES =
  'Prompt-driven techniques: layer decomposition (omit background or use auto and set output_format png; layer 0 is the opaque inpainted background, so a "no transparent pixels" warning on it is expected), object segmentation (background transparent), dense perception such as depth, normal or instance maps, and image-to-SVG vectorization (output_format svg). Several returned images are all saved, listed in outputs.'

const geminiApiImagegen = {
  operation: "generate",
  description: describeGenerationTool({
    subject: SUBJECT,
    what: "one image (raster or layered SVG)",
    discovery: DISCOVERY,
    requires: requires("the prompt is"),
    critical: NO_REPEAT,
    details: [
      KEY_DETAIL,
      CONTROLS,
      `8K makes a PNG of over 100 MB. Masks, upscaling and reference images belong to ${IMAGEEDIT_TOOL}.`,
      SVG_OUTPUT,
      RESULT_FORMATS,
    ],
  }),
  schema: generateSchema,
  credential: geminiCredential,
  outputFormats: OUTPUT_FORMATS,
  request: (credential, args, signal) => requestImages(credential, args, signal),
  saveFailureNote: CHARGE_NOTE,
} satisfies GenerationToolSpec<typeof generateSchema, typeof geminiCredential>

const geminiApiImageedit = {
  operation: "edit",
  description: describeEditTool({
    subject: SUBJECT,
    what: "one or more new images (raster or layered SVG)",
    discovery: DISCOVERY,
    requires: requires("the prompt and images are"),
    critical: NO_REPEAT,
    details: [
      KEY_DETAIL,
      `Takes 1 to ${MAX_REFERENCE_IMAGES} PNG, JPEG or WebP reference images. ${CONTROLS}`,
      `An optional mask for images[0] is ${MASK_RULE} With a mask, use resolution 1K or 2K and no aspect_ratio.`,
      `task upscale (prompt "") returns one image per reference at resolution 2K, 4K or 8K; 4K takes at most ${MAX_4K_UPSCALE_IMAGES} images and 8K exactly one, and 8K needs a 2K-tier input, so upscale to 2K first. Other edits go up to 4K (plugin limits on response size).`,
      SVG_OUTPUT,
      PROMPT_TECHNIQUES,
      RESULT_FORMATS,
    ],
  }),
  schema: editSchema,
  credential: geminiCredential,
  outputFormats: OUTPUT_FORMATS,
  referenceRules: () => ({ mimeTypes: REFERENCE_MIME_TYPES, maxDataUrlLength: MAX_DATA_URL_LENGTH }),
  mask: (args) =>
    args.mask
      ? { entry: args.mask, kind: "binary", rules: { mimeTypes: ["image/png"], maxDataUrlLength: MAX_DATA_URL_LENGTH } }
      : undefined,
  request: (credential, args, references, signal, mask) => requestImages(credential, args, signal, references, mask),
  saveFailureNote: CHARGE_NOTE,
} satisfies EditToolSpec<typeof editSchema, typeof geminiCredential>

const EXCLUDED =
  "Not offered: Google Search grounding (its results must show Search Suggestions to the end user), multi-turn editing and thought signatures, the Interactions and Batch APIs, several candidates, video input, thought text, the 512 size and other Gemini image models."
const guidance = `Use provider "gemini-api" with a Google Gemini API key (${geminiCredential.environmentVariable} or the saved ${geminiCredential.provider} credential). ${DEFAULT_MODEL} is the only model and the default. ${EXCLUDED}`

const models = defineInfoTool({
  name: MODELS_TOOL,
  description: `Read the local Gemini API model, controls and limits before choosing a model for ${IMAGEGEN_TOOL} or ${IMAGEEDIT_TOOL}. It answers from data inside the plugin: no key, permission prompt, network request or cost.`,
  schema: strictArgs(MODELS_TOOL, {
    model: z.enum(MODELS).nullish().describe(`The model to describe; ${DEFAULT_MODEL} is the only one.`),
  }),
  answer: () => ({
    defaultModel: DEFAULT_MODEL,
    guidance,
    models: [
      {
        id: DEFAULT_MODEL,
        name: "Nano Banana 3",
        family: "Gemini",
        purpose:
          "Generation and reference edits with transparent backgrounds, binary inpainting masks, upscaling to 8K and layered SVG.",
        operations: ["generate", "edit"],
        controls: ["aspect_ratio", "resolution", "background", "output_format", "thinking_level", "mask", "task"],
      },
    ],
    details: [
      { ...toolDetail("generate", generateSchema, {}), notes: SVG_OUTPUT },
      { ...toolDetail("edit", editSchema, {}), notes: `${SVG_OUTPUT} ${PROMPT_TECHNIQUES}` },
    ],
    content: [
      guidance,
      CONTROLS,
      `${IMAGEEDIT_TOOL} takes 1 to ${MAX_REFERENCE_IMAGES} references, a binary mask (white edits, black keeps; the opposite of an alpha mask) and task upscale.`,
    ].join(" "),
  }),
})

export const geminiApiBackend = {
  id: "gemini-api",
  summary:
    "Google Gemini API, Nano Banana 3, with transparent backgrounds, binary masks, upscaling to 8K and layered SVG",
  credential: geminiCredential,
  tools: [defineImageTool(geminiApiImagegen), defineImageTool(geminiApiImageedit), models],
} satisfies Backend
