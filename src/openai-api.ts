import { z } from "zod"
import type { CredentialSpec, KeyCredential } from "./credential"
import { listFormatNames, type OutputFormat, RASTER_FORMATS } from "./image-format"
import {
  defineImageTool,
  defineLookupTool,
  describeEditTool,
  describeGenerationTool,
  type EditToolSpec,
  type GenerationToolSpec,
} from "./imagegen"
import { postImagesRequest } from "./images-request"
import { toolDetail } from "./models"
import { lookUpOpenAiModels, openaiModelsSchema } from "./openai-models"
import {
  type ArgsSpec,
  editShape,
  GENERATION_MOVED_ARGUMENTS,
  generationShape,
  IMAGEEDIT_TOOL,
  IMAGEGEN_TOOL,
  MODELS_TOOL,
  strictArgs,
} from "./schema"
import type { Backend } from "./types"

// Official OpenAI Images API: generations for imagegen, edits for imageedit. The documented JSON body for edits takes
// references as images[].image_url data URLs.
// https://developers.openai.com/api/reference/resources/images/methods/generate
// https://developers.openai.com/api/reference/resources/images/methods/edit
const GENERATIONS_ENDPOINT = "https://api.openai.com/v1/images/generations"
const EDITS_ENDPOINT = "https://api.openai.com/v1/images/edits"

// https://developers.openai.com/api/docs/models/gpt-image-2.6-sunburst
const DEFAULT_MODEL = "gpt-image-2.6-sunburst"
const DEFAULT_QUALITY = "auto"

// The documented output formats, each requested with output_format and saved as returned. GIF and SVG come from the
// generations endpoint only, so imageedit saves the raster formats alone, and only the raster formats keep the opaque
// background default. A transparent background needs PNG or WebP.
// https://developers.openai.com/api/docs/guides/image-generation#generate-svg-output
// https://developers.openai.com/api/docs/guides/image-generation#generate-animated-gif-output
const EDIT_OUTPUT_FORMATS = RASTER_FORMATS
const GENERATION_ONLY_FORMATS = ["gif", "svg"] as const satisfies readonly OutputFormat[]
const OUTPUT_FORMATS = [...EDIT_OUTPUT_FORMATS, ...GENERATION_ONLY_FORMATS] as const
const DEFAULT_OUTPUT_FORMAT = "png"
const TRANSPARENT_FORMATS: readonly OutputFormat[] = ["png", "webp"]
const generationOnlyFormats: readonly string[] = GENERATION_ONLY_FORMATS
const isGenerationOnly = (format: string) => generationOnlyFormats.includes(format)

// "png (default), jpeg or webp": the output_format values, as an agent passes them.
function outputFormatValues(formats: readonly OutputFormat[]): string {
  const values = formats.map((format) => (format === DEFAULT_OUTPUT_FORMAT ? `${format} (default)` : format))
  return `${values.slice(0, -1).join(", ")} or ${values[values.length - 1]}`
}

// GIF frame controls. The guide documents 2 to 64 frames and the API reference 2 to 16; the reference caps the encoded
// delay far above the guide's 2000 ms. These are the tool's limits, the range both sources share, not proven provider
// maxima.
const FRAME_COUNT = { min: 2, max: 16 }
const FRAME_DURATION_MS = { min: 20, max: 2000 }

// Documented reference limits: up to 16 images, and an image_url of at most 20971520 characters.
const MAX_REFERENCE_IMAGES = 16
const MAX_DATA_URL_LENGTH = 20971520
const REFERENCE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const

// The documented size syntax: WIDTHxHEIGHT, both multiples of 16, aspect ratio between 1:3 and 3:1. Pixel and edge
// limits depend on the model and are left to the API to enforce.
const SIZE_PATTERN = /^([1-9]\d{0,4})x([1-9]\d{0,4})$/
const SIZE_RULE = "WIDTHxHEIGHT in pixels, each a multiple of 16, with an aspect ratio between 1:3 and 3:1"

function sizeProblem(size: string): string | undefined {
  const match = SIZE_PATTERN.exec(size)
  if (!match) return `Use ${SIZE_RULE}, for example 1536x864.`
  const [width, height] = [Number(match[1]), Number(match[2])]
  if (width % 16 !== 0 || height % 16 !== 0) return `Width and height must each be a multiple of 16 (${SIZE_RULE}).`
  if (width > height * 3 || height > width * 3) return `The aspect ratio must be between 1:3 and 3:1 (${SIZE_RULE}).`
  return undefined
}

function sizeField(note = "") {
  return z
    .string({
      error: (issue) =>
        issue.input == null
          ? `Missing size. Use ${SIZE_RULE}, for example 1536x864.`
          : `Unsupported size ${JSON.stringify(issue.input)}. Use ${SIZE_RULE}, for example 1536x864.`,
    })
    .superRefine((size, ctx) => {
      const problem = sizeProblem(size)
      if (problem) ctx.addIssue({ code: "custom", message: `Unsupported size "${size}". ${problem}` })
    })
    .describe(
      `Requested image size as ${SIZE_RULE}, for example 1536x864. It is sent to the API unchanged; choose it by aspect ratio. Larger sizes cost more, resolutions above 2560x1440 are experimental, and the API rejects sizes the model does not support. Check the returned dimensions when they matter.${note}`,
    )
}

// Complexity sets how much the model plans before rendering. The guide documents low, medium and high for Sunburst and
// Flare only, with high used when it is omitted; other models are refused rather than sent a field they may not take.
// https://developers.openai.com/api/docs/guides/image-generation#set-image-complexity
const COMPLEXITY_LEVELS = ["low", "medium", "high"] as const
const COMPLEXITY_MODELS: readonly string[] = [DEFAULT_MODEL, "gpt-image-2.6-flare"]
const COMPLEXITY_MODEL_NAMES = `${COMPLEXITY_MODELS[0]} (the default) or ${COMPLEXITY_MODELS[1]}`

// output_compression is documented as 0 to 100 percent for jpeg and webp output only, defaulting to 100.
const COMPRESSION = { min: 0, max: 100 }
const COMPRESSED_FORMATS: readonly OutputFormat[] = ["jpeg", "webp"]

const complexityField = z
  .enum(COMPLEXITY_LEVELS)
  .nullish()
  .describe(
    `Optional complexity, how much the model plans before rendering: low, medium or high, only with model ${COMPLEXITY_MODEL_NAMES}. Omitted, nothing is sent and the API uses high. Lower can suit focused edits such as changing a background or a sign; higher can help with dense text and complex layouts but adds latency and can introduce unwanted changes. It is separate from quality and has no separate fee.`,
  )

const compressionField = z
  .number()
  .int()
  .min(COMPRESSION.min)
  .max(COMPRESSION.max)
  .nullish()
  .describe(
    `Optional output compression level, an integer ${COMPRESSION.min} to ${COMPRESSION.max} (percent), only with output_format jpeg or webp set explicitly. Omitted, nothing is sent and the API uses 100. It is separate from quality.`,
  )

const MODEL = `Optional model name, sent to the API unchanged. Defaults to ${DEFAULT_MODEL}; ${MODELS_TOOL} lists image model IDs visible to this key.`
const QUALITY = `Optional quality value, sent to the API unchanged. Defaults to ${DEFAULT_QUALITY}.`

const generationArgs: ArgsSpec = {
  size: sizeField(" For gif it is the size of each frame."),
  outputFormats: OUTPUT_FORMATS,
  background:
    "Optional background. For png, jpeg and webp it defaults to opaque, and transparent needs output_format png or webp; use it for a cut-out instead of asking for one in the prompt. For gif and svg it is sent only when set, and only opaque is accepted. The returned alpha can be soft; the tool reports measured PNG alpha (or WebP header flags) without modifying pixels.",
  model: MODEL,
  quality: `${QUALITY} For svg it controls the generated reference image.`,
}

const editArgs: ArgsSpec = {
  size: sizeField(),
  outputFormats: EDIT_OUTPUT_FORMATS,
  background:
    "Optional background; defaults to opaque, and transparent needs output_format png or webp. Use it for a cut-out instead of asking for one in the prompt. The returned alpha can be soft; the tool reports measured PNG alpha (or WebP header flags) without modifying pixels.",
  model: MODEL,
  quality: QUALITY,
}

type Issue = (path: string, message: string) => void
const issuer =
  (ctx: z.RefinementCtx): Issue =>
  (path, message) =>
    ctx.addIssue({ code: "custom", path: [path], message })

type SharedControls = {
  background?: string | null
  model?: string | null
  complexity?: string | null
  output_compression?: number | null
}

// The controls both tools take that depend on the output format or the model, checked before any request.
function checkSharedControls(args: SharedControls, format: OutputFormat, issue: Issue) {
  if (args.background === "transparent" && !TRANSPARENT_FORMATS.includes(format)) {
    issue("background", `A transparent background needs output_format png or webp, not ${format}.`)
  }
  const model = args.model ?? DEFAULT_MODEL
  if (args.complexity != null && !COMPLEXITY_MODELS.includes(model)) {
    issue(
      "complexity",
      `complexity is documented only for ${COMPLEXITY_MODEL_NAMES}, not ${JSON.stringify(model.slice(0, 80))}. Omit complexity, or use one of those models.`,
    )
  }
  if (args.output_compression != null && !COMPRESSED_FORMATS.includes(format)) {
    issue(
      "output_compression",
      `output_compression needs output_format jpeg or webp set explicitly, not ${format}. Omit it, or choose jpeg or webp.`,
    )
  }
}

const generateSchema = strictArgs(
  IMAGEGEN_TOOL,
  {
    ...generationShape(generationArgs),
    output_format: z
      .enum(OUTPUT_FORMATS)
      .nullish()
      .describe(
        `Optional output format: ${outputFormatValues(OUTPUT_FORMATS)}. gif is an animated GIF and svg a static vector document authored from a generated reference image. The bytes are saved as returned.`,
      ),
    output_compression: compressionField,
    complexity: complexityField,
    frame_count: z
      .number()
      .int()
      .min(FRAME_COUNT.min)
      .max(FRAME_COUNT.max)
      .nullish()
      .describe(
        `Optional number of GIF frames, ${FRAME_COUNT.min} to ${FRAME_COUNT.max}; only with output_format gif. Omitted, the API chooses (documented default 9). This is the tool's limit, not a proven provider maximum. All frames must fit the model's pixel budget: if the API rejects the request, use a smaller size or fewer frames.`,
      ),
    frame_duration_ms: z
      .number()
      .int()
      .min(FRAME_DURATION_MS.min)
      .max(FRAME_DURATION_MS.max)
      .nullish()
      .describe(
        `Optional delay per GIF frame in milliseconds, ${FRAME_DURATION_MS.min} to ${FRAME_DURATION_MS.max}, rounded by the API to 10 ms; only with output_format gif. Omitted, the API chooses (documented default 200). This is the tool's limit, not a proven provider maximum.`,
      ),
    svg_model: z
      .string()
      .min(1)
      .nullish()
      .describe(
        `Optional model that authors the SVG, sent as svg.model; only with output_format svg. Accounts with SVG author selection need it and others must omit it. Set it only when the operator names one or the API asks for it; never guess one. ${MODELS_TOOL} with query lists candidate IDs, which are not proof of SVG support.`,
      ),
  },
  { ...GENERATION_MOVED_ARGUMENTS, mask: `A mask applies to an existing image; use ${IMAGEEDIT_TOOL}.` },
).superRefine((args, ctx) => {
  const format = args.output_format ?? DEFAULT_OUTPUT_FORMAT
  const issue = issuer(ctx)
  if (args.frame_count != null && format !== "gif") {
    issue("frame_count", "frame_count is only used with output_format gif.")
  }
  if (args.frame_duration_ms != null && format !== "gif") {
    issue("frame_duration_ms", "frame_duration_ms is only used with output_format gif.")
  }
  if (args.svg_model != null && format !== "svg") issue("svg_model", "svg_model is only used with output_format svg.")
  checkSharedControls(args, format, issue)
})

// GIF and SVG come only from the generations endpoint, so the edit tool refuses their controls instead of dropping them.
const GENERATION_ONLY = `GIF and SVG output come only from ${IMAGEGEN_TOOL} without reference images; ${IMAGEEDIT_TOOL} saves ${listFormatNames(EDIT_OUTPUT_FORMATS)}.`
const EDIT_MOVED_ARGUMENTS = {
  frame_count: GENERATION_ONLY,
  frame_duration_ms: GENERATION_ONLY,
  svg_model: GENERATION_ONLY,
}

const editSchema = strictArgs(
  IMAGEEDIT_TOOL,
  {
    ...editShape({
      ...editArgs,
      maxImages: MAX_REFERENCE_IMAGES,
      imagesNote: `Each file must be PNG, JPEG or WebP. Each encoded data URL, including a mask's, is limited to ${MAX_DATA_URL_LENGTH} characters.`,
    }),
    output_format: z
      .enum(EDIT_OUTPUT_FORMATS, {
        error: (issue) =>
          typeof issue.input === "string" && isGenerationOnly(issue.input)
            ? `output_format ${issue.input} is generation-only: the OpenAI edits endpoint does not return it. ${GENERATION_ONLY}`
            : undefined,
      })
      .nullish()
      .describe(`Optional output format: ${outputFormatValues(EDIT_OUTPUT_FORMATS)}. The bytes are saved as returned.`),
    output_compression: compressionField,
    complexity: complexityField,
    mask: z
      .string()
      .min(1)
      .nullish()
      .describe(
        "Optional PNG mask for images[0], a local path or https URL like images: fully transparent pixels (alpha 0) mark the area to edit. It must be a PNG with an alpha channel and the same pixel dimensions as images[0] after EXIF orientation, checked before the request. GPT Image masking is prompt-guided, not pixel-locked: other areas can still change.",
      ),
  },
  EDIT_MOVED_ARGUMENTS,
).superRefine((args, ctx) => checkSharedControls(args, args.output_format ?? DEFAULT_OUTPUT_FORMAT, issuer(ctx)))

type GenerateArgs = z.output<typeof generateSchema>
type EditArgs = z.output<typeof editSchema>

const openaiApiCredential = {
  type: "key",
  provider: "openai-images",
  label: "OpenAI Images API",
  environmentVariable: "OC_MULTI_IMAGEGEN_OPENAI_API_KEY",
} as const satisfies CredentialSpec

// The fields both endpoints take. The raster formats keep the opaque background default; GIF and SVG send a background
// only when the caller sets one. Compression and complexity are sent only when set, so the API keeps its defaults.
function sharedBody(args: GenerateArgs | EditArgs) {
  const format = args.output_format ?? DEFAULT_OUTPUT_FORMAT
  const background = args.background ?? (isGenerationOnly(format) ? undefined : "opaque")
  return {
    model: args.model ?? DEFAULT_MODEL,
    prompt: args.prompt,
    size: args.size,
    quality: args.quality ?? DEFAULT_QUALITY,
    ...(background ? { background } : {}),
    n: 1,
    output_format: format,
    ...(args.output_compression != null ? { output_compression: args.output_compression } : {}),
    ...(args.complexity != null ? { complexity: args.complexity } : {}),
    stream: false,
  }
}

// Sends one request to the endpoint of the invoked tool.
async function post(url: string, { key }: KeyCredential, body: Record<string, unknown>, signal: AbortSignal) {
  return postImagesRequest({
    label: "openai-api",
    url,
    headers: { Authorization: `Bearer ${key}` },
    body,
    signal,
    secret: key,
  })
}

const KEY_SOURCE = `${openaiApiCredential.environmentVariable} in the OpenCode process environment, else the saved ${openaiApiCredential.provider} credential`
const REQUIRES = `Requires an OpenAI Images API key: ${KEY_SOURCE}.`
const DISCOVERY = `Call ${MODELS_TOOL} first with provider "openai-api".`
const KEY_DETAIL = `The key is ${KEY_SOURCE}.`
const SIZE_IS_REQUESTED = "Size is a request, so check the returned dimensions when they matter."
const NO_REPEAT = "Do not repeat a rejected call unchanged."
const TRANSPARENT = "background transparent makes a cut-out with alpha (png or webp output only)"
const COMPRESSION_CONTROL = `output_compression ${COMPRESSION.min} to ${COMPRESSION.max} for jpeg or webp`
const COMPLEXITY_CONTROL = `complexity low, medium or high for ${COMPLEXITY_MODEL_NAMES} only (separate from quality, which is sent unchanged)`
const EXACT_MODEL = `To use another model, check its exact ID with ${MODELS_TOOL} model set to that ID. A listing shows visibility only. OpenAI decides which requests it accepts.`

export const openaiApiImagegen = {
  operation: "generate",
  description: describeGenerationTool({
    subject: "the OpenAI Images API",
    what: "one image (raster, animated GIF or static SVG)",
    discovery: DISCOVERY,
    requires: "Needs an OpenAI Images API key; the prompt is sent to OpenAI.",
    critical: NO_REPEAT,
    details: [
      KEY_DETAIL,
      "Rasters suit photos, illustrations, textures and concepts. For an icon, logo or simple illustration that must scale or stay editable, output_format svg returns a static vector document; charts, diagrams and exact layouts are still better built as SVG or code directly.",
      `Controls: ${TRANSPARENT}; output_format png, jpeg, webp, gif (animated, frame_count ${FRAME_COUNT.min} to ${FRAME_COUNT.max} and frame_duration_ms ${FRAME_DURATION_MS.min} to ${FRAME_DURATION_MS.max}, tool limits) or svg (static vector, optional svg_model); ${COMPRESSION_CONTROL}; ${COMPLEXITY_CONTROL}. An inpainting mask belongs to ${IMAGEEDIT_TOOL}.`,
      "The result reports pixel dimensions for rasters, the header's frame size for GIF (frames and animation are not checked), and the viewBox or width and height for SVG, in vector units. An SVG is refused unless it is a static vector document without scripts, external resources or embedded rasters.",
      EXACT_MODEL,
      SIZE_IS_REQUESTED,
    ],
  }),
  schema: generateSchema,
  credential: openaiApiCredential,
  outputFormats: OUTPUT_FORMATS,
  request: (credential, args, signal) =>
    post(
      GENERATIONS_ENDPOINT,
      credential,
      {
        ...sharedBody(args),
        ...(args.frame_count != null ? { frame_count: args.frame_count } : {}),
        ...(args.frame_duration_ms != null ? { frame_duration_ms: args.frame_duration_ms } : {}),
        ...(args.svg_model ? { svg: { model: args.svg_model } } : {}),
      },
      signal,
    ),
} satisfies GenerationToolSpec<typeof generateSchema, typeof openaiApiCredential>

export const openaiApiImageedit = {
  operation: "edit",
  description: describeEditTool({
    subject: "the OpenAI Images API",
    discovery: DISCOVERY,
    requires: "Needs an OpenAI Images API key; the prompt and images are sent to OpenAI.",
    critical: `GIF and SVG come only from ${IMAGEGEN_TOOL}. ${NO_REPEAT}`,
    details: [
      KEY_DETAIL,
      `Controls: 1 to ${MAX_REFERENCE_IMAGES} PNG, JPEG or WebP reference images; an optional inpainting mask, a PNG whose fully transparent pixels mark the area of images[0] to edit (prompt-guided, not pixel-locked); ${TRANSPARENT}; output_format png, jpeg or webp; ${COMPRESSION_CONTROL}; ${COMPLEXITY_CONTROL}.`,
      EXACT_MODEL,
      SIZE_IS_REQUESTED,
    ],
  }),
  schema: editSchema,
  credential: openaiApiCredential,
  outputFormats: EDIT_OUTPUT_FORMATS,
  referenceRules: () => ({ mimeTypes: REFERENCE_MIME_TYPES, maxDataUrlLength: MAX_DATA_URL_LENGTH }),
  mask: (args) =>
    args.mask
      ? { entry: args.mask, rules: { mimeTypes: ["image/png"], maxDataUrlLength: MAX_DATA_URL_LENGTH } }
      : undefined,
  request: (credential, args, references, signal, mask?) =>
    post(
      EDITS_ENDPOINT,
      credential,
      {
        ...sharedBody(args),
        images: references.map((dataUrl) => ({ image_url: dataUrl })),
        ...(mask ? { mask: { image_url: mask } } : {}),
      },
      signal,
    ),
} satisfies EditToolSpec<typeof editSchema, typeof openaiApiCredential>

export const openaiApiModels = defineLookupTool({
  name: MODELS_TOOL,
  description: [
    `List image model IDs visible to this key from OpenAI's GET /v1/models, or check one exact model ID. Call it first, before choosing a model for ${IMAGEGEN_TOOL} or ${IMAGEEDIT_TOOL}.`,
    `${REQUIRES} Each call asks for permission and sends one GET request with the key; it generates nothing, and the answer is not cached or retried.`,
    `With provider "openai-api" and no filters it lists the gpt-image-* and chatgpt-image-* IDs and marks the default, ${DEFAULT_MODEL}.`,
    `The API reports only each ID, creation date, owner and shutdown date: a listed model is not proof that it supports SVG, GIF, a size or any other feature, and both image tools still send any model ID unchanged.`,
  ].join(" "),
  schema: openaiModelsSchema,
  credential: openaiApiCredential,
  async lookup({ key }, args, signal) {
    const answer = await lookUpOpenAiModels(key, args, signal, DEFAULT_MODEL)
    if (!args.model || !answer.models[0]?.operations.length) return answer
    const example = { model: args.model, size: "1024x1024" }
    const details = [toolDetail("generate", generateSchema, example), toolDetail("edit", editSchema, example)]
    if (!COMPLEXITY_MODELS.includes(args.model)) {
      for (const entry of details) delete entry.properties.complexity
    }
    return {
      ...answer,
      details,
      content: `${answer.content}\n${GENERATION_ONLY} The following controls describe plugin inputs. OpenAI decides which requests it accepts.`,
    }
  },
})

export const openaiApiBackend = {
  id: "openai-api",
  summary: `OpenAI Images API (pixel sizes, transparency, GIF/SVG, live models), dedicated key, required size, default ${DEFAULT_MODEL}; GIF/SVG only on imagegen`,
  credential: openaiApiCredential,
  tools: [defineImageTool(openaiApiImagegen), defineImageTool(openaiApiImageedit), openaiApiModels],
} satisfies Backend
