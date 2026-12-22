import { z } from "zod"
import type { CredentialSpec, KeyCredential } from "./credential"
import { type OutputFormat, RASTER_FORMATS } from "./image-format"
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

// The documented output formats, each requested with output_format and saved as returned, from both endpoints. An edit
// that asks for GIF or SVG takes the same still PNG, JPEG or WebP references. Only the raster formats keep the opaque
// background default and send stream: false; GIF and SVG take no stream field. A transparent background needs PNG or
// WebP.
// https://developers.openai.com/api/docs/guides/image-generation#generate-svg-output
// https://developers.openai.com/api/docs/guides/image-generation#generate-animated-gif-output
const OUTPUT_FORMATS = [...RASTER_FORMATS, "gif", "svg"] as const satisfies readonly OutputFormat[]
const DEFAULT_OUTPUT_FORMAT = "png"
const TRANSPARENT_FORMATS: readonly OutputFormat[] = ["png", "webp"]
const rasterFormats: readonly OutputFormat[] = RASTER_FORMATS
const isRaster = (format: OutputFormat) => rasterFormats.includes(format)

// GIF frame controls. The guide and the API reference document 2 to 16 frames. The guide documents 20 to 2000 ms per
// frame, and the reference caps the encoded delay far higher; 2000 ms is the tool's limit, not a proven maximum.
const FRAME_COUNT = { min: 2, max: 16 }
const FRAME_DURATION_MS = { min: 20, max: 2000 }

// The documented reasoning efforts for the SVG author. Which ones an author accepts depends on the author model.
const SVG_REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const

// Documented reference limits: up to 16 images, and an image_url of at most 20971520 characters.
const MAX_REFERENCE_IMAGES = 16
const MAX_DATA_URL_LENGTH = 20971520
const REFERENCE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const

// The documented size syntax: WIDTHxHEIGHT, both multiples of 16, aspect ratio between 1:3 and 3:1. Pixel and edge
// limits depend on the model and are left to the API to enforce. A GIF can also ask for auto, which lets the API choose
// the frame size; other formats need explicit dimensions.
const SIZE_PATTERN = /^([1-9]\d{0,4})x([1-9]\d{0,4})$/
const SIZE_RULE = "WIDTHxHEIGHT in pixels, each a multiple of 16, with an aspect ratio between 1:3 and 3:1"
const AUTO_SIZE = "auto"

function sizeProblem(size: string): string | undefined {
  if (size === AUTO_SIZE) return undefined
  const match = SIZE_PATTERN.exec(size)
  if (!match) return `Use ${SIZE_RULE}, for example 1536x864.`
  const [width, height] = [Number(match[1]), Number(match[2])]
  if (width % 16 !== 0 || height % 16 !== 0) return `Width and height must each be a multiple of 16 (${SIZE_RULE}).`
  if (width > height * 3 || height > width * 3) return `The aspect ratio must be between 1:3 and 3:1 (${SIZE_RULE}).`
  return undefined
}

const sizeField = z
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
    `Requested image size as ${SIZE_RULE}, for example 1536x864. It is sent to the API unchanged; choose it by aspect ratio. Larger sizes cost more, resolutions above 2560x1440 are experimental, and the API rejects sizes the model does not support. Check the returned dimensions when they matter. For gif it is the size of each frame, and auto lets the API choose a frame size within the model's limits; other formats need WIDTHxHEIGHT.`,
  )

// Complexity sets how much the model plans before rendering. The guide documents low, medium and high for Sunburst and
// Flare only, with high used when it is omitted; other models are refused rather than sent a field they may not take.
// https://developers.openai.com/api/docs/guides/image-generation#set-image-complexity
const COMPLEXITY_LEVELS = ["low", "medium", "high"] as const
const COMPLEXITY_MODELS: readonly string[] = [DEFAULT_MODEL, "gpt-image-2.6-flare"]
const COMPLEXITY_MODEL_NAMES = `${COMPLEXITY_MODELS[0]} (the default) or ${COMPLEXITY_MODELS[1]}`

// output_compression is documented as 0 to 100 percent for jpeg and webp output only, defaulting to 100.
const COMPRESSION = { min: 0, max: 100 }
const COMPRESSED_FORMATS: readonly OutputFormat[] = ["jpeg", "webp"]

const MODEL = `Optional model name, sent to the API unchanged. Defaults to ${DEFAULT_MODEL}; ${MODELS_TOOL} lists image model IDs visible to this key.`
// The documented quality values; any other string is still sent unchanged and left to the API.
const QUALITY = `Optional quality, sent to the API unchanged: ${DEFAULT_QUALITY} (the default), low, medium or high; GPT Image 2.5 and 2.6 Sunburst and Flare also take xhigh and max. For svg it controls the generated reference image.`

// Shared by the imageedit description and its images field, which a multi-provider tool lists per provider.
const SVG_REFERENCE_BACKGROUND =
  "For svg from a reference with a transparent background, keep the background clear unless the operator asks for one: say so in the prompt of each call, corrections included, and add no background of your own."

const SVG_AUTHOR_LOOKUP = `${MODELS_TOOL}({ provider: "openai-api" }) reports svgAuthor.recommended from this key's model list`

const ARGS: ArgsSpec = {
  size: sizeField,
  outputFormats: OUTPUT_FORMATS,
  background:
    "Optional background. For png, jpeg and webp it defaults to opaque, and transparent needs output_format png or webp; use it for a cut-out instead of asking for one in the prompt. For gif and svg it is sent only when set, and only opaque is accepted; for an SVG with a clear background, omit it and ask in the prompt for no background rectangle or canvas fill. The returned alpha can be soft; the tool reports measured PNG alpha (or WebP header flags) without modifying pixels.",
  model: MODEL,
  quality: QUALITY,
}

// The output controls both tools take, with the same meaning on both endpoints.
const formatShape = {
  output_format: z
    .enum(OUTPUT_FORMATS)
    .nullish()
    .describe(
      "Optional output format: png (default), jpeg, webp, gif or svg. gif is an animated GIF and svg a static vector document authored from a generated reference image. The bytes are saved as returned.",
    ),
  output_compression: z
    .number()
    .int()
    .min(COMPRESSION.min)
    .max(COMPRESSION.max)
    .nullish()
    .describe(
      `Optional output compression level, an integer ${COMPRESSION.min} to ${COMPRESSION.max} (percent), only with output_format jpeg or webp set explicitly. Omitted, nothing is sent and the API uses 100. It is separate from quality.`,
    ),
  complexity: z
    .enum(COMPLEXITY_LEVELS)
    .nullish()
    .describe(
      `Optional complexity, how much the model plans before rendering: low, medium or high, only with model ${COMPLEXITY_MODEL_NAMES}. Omitted, nothing is sent and the API uses high. Lower can suit focused edits such as changing a background or a sign; higher can help with dense text and complex layouts but adds latency and can introduce unwanted changes. It is separate from quality and has no separate fee. For svg it applies to the reference image, not the SVG author.`,
    ),
  frame_count: z
    .number()
    .int()
    .min(FRAME_COUNT.min)
    .max(FRAME_COUNT.max)
    .nullish()
    .describe(
      `Optional number of GIF frames, ${FRAME_COUNT.min} to ${FRAME_COUNT.max}; only with output_format gif. Omitted, the API chooses (documented default 9). All frames share the model's pixel budget: if the API rejects the request, use a smaller size or fewer frames.`,
    ),
  frame_duration_ms: z
    .number()
    .int()
    .min(FRAME_DURATION_MS.min)
    .max(FRAME_DURATION_MS.max)
    .nullish()
    .describe(
      `Optional delay per GIF frame in milliseconds, ${FRAME_DURATION_MS.min} to ${FRAME_DURATION_MS.max}, rounded by the API to 10 ms; only with output_format gif. Omitted, the API chooses (documented default 200). The upper bound is the tool's limit, not a proven provider maximum.`,
    ),
  svg_model: z
    .string()
    .trim()
    .min(1)
    .nullish()
    .describe(
      `Optional model that authors the SVG, sent as svg.model; only with output_format svg. Set it when the project has SVG author selection enabled (the API then rejects an SVG request without svg.model) or the operator names an author; otherwise omit it. ${SVG_AUTHOR_LOOKUP}; never guess an ID. The author's tokens are billed separately from the reference image.`,
    ),
  svg_reasoning_effort: z
    .enum(SVG_REASONING_EFFORTS)
    .nullish()
    .describe(
      `Optional reasoning effort for the SVG author, sent as svg.reasoning.effort; only with output_format svg and svg_model. ${SVG_REASONING_EFFORTS.join(", ")}; which levels an author accepts depends on the author model. Omitted, the author's default applies.`,
    ),
}

type Issue = (path: string, message: string) => void
const issuer =
  (ctx: z.RefinementCtx): Issue =>
  (path, message) =>
    ctx.addIssue({ code: "custom", path: [path], message })

type FormatControls = {
  size: string
  background?: string | null
  model?: string | null
} & { [K in keyof typeof formatShape]?: z.output<(typeof formatShape)[K]> }

// The controls both tools take that depend on the output format or the model, checked before any request.
function checkFormatControls(args: FormatControls, issue: Issue) {
  const format = args.output_format ?? DEFAULT_OUTPUT_FORMAT
  if (args.size === AUTO_SIZE && format !== "gif") {
    issue(
      "size",
      `Unsupported size "auto" for ${format}: auto is accepted only with output_format gif. Use ${SIZE_RULE}, for example 1536x864.`,
    )
  }
  if (args.frame_count != null && format !== "gif") {
    issue("frame_count", "frame_count is only used with output_format gif.")
  }
  if (args.frame_duration_ms != null && format !== "gif") {
    issue("frame_duration_ms", "frame_duration_ms is only used with output_format gif.")
  }
  if (args.svg_model != null && format !== "svg") issue("svg_model", "svg_model is only used with output_format svg.")
  if (args.svg_reasoning_effort != null && (format !== "svg" || args.svg_model == null)) {
    issue("svg_reasoning_effort", "svg_reasoning_effort is only used with output_format svg and svg_model.")
  }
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
  { ...generationShape(ARGS), ...formatShape },
  {
    ...GENERATION_MOVED_ARGUMENTS,
    mask: `A mask applies to an existing image; use ${IMAGEEDIT_TOOL}.`,
  },
).superRefine((args, ctx) => checkFormatControls(args, issuer(ctx)))

const editSchema = strictArgs(IMAGEEDIT_TOOL, {
  ...editShape({
    ...ARGS,
    maxImages: MAX_REFERENCE_IMAGES,
    imagesNote: `Each file must be PNG, JPEG or WebP, for every output format. Each encoded data URL, including a mask's, is limited to ${MAX_DATA_URL_LENGTH} characters. ${SVG_REFERENCE_BACKGROUND}`,
  }),
  ...formatShape,
  mask: z
    .string()
    .min(1)
    .nullish()
    .describe(
      "Optional PNG mask for images[0], a local path or https URL like images: fully transparent pixels (alpha 0) mark the area to edit. It must be a PNG with an alpha channel and the same pixel dimensions as images[0] after EXIF orientation, checked before the request. GPT Image masking is prompt-guided, not pixel-locked: other areas can still change. GIF output takes no mask.",
    ),
}).superRefine((args, ctx) => {
  const issue = issuer(ctx)
  if (args.mask != null && args.output_format === "gif") {
    issue("mask", "GIF output takes no mask. Omit mask, or choose another output_format.")
  }
  checkFormatControls(args, issue)
})

type GenerateArgs = z.output<typeof generateSchema>
type EditArgs = z.output<typeof editSchema>

const openaiApiCredential = {
  type: "key",
  provider: "openai-images",
  label: "OpenAI Images API",
  environmentVariable: "OC_MULTI_IMAGEGEN_OPENAI_API_KEY",
} as const satisfies CredentialSpec

// The fields both endpoints take. The raster formats keep the opaque background default and send stream: false; GIF and
// SVG send a background only when the caller sets one and no stream field. Every other control is sent only when set,
// so the API keeps its defaults; svg carries the author and, when set, its reasoning effort.
function requestBody(args: GenerateArgs | EditArgs) {
  const format = args.output_format ?? DEFAULT_OUTPUT_FORMAT
  const raster = isRaster(format)
  const background = args.background ?? (raster ? "opaque" : undefined)
  const effort = args.svg_reasoning_effort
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
    ...(args.frame_count != null ? { frame_count: args.frame_count } : {}),
    ...(args.frame_duration_ms != null ? { frame_duration_ms: args.frame_duration_ms } : {}),
    ...(args.svg_model ? { svg: { model: args.svg_model, ...(effort ? { reasoning: { effort } } : {}) } } : {}),
    ...(raster ? { stream: false } : {}),
  }
}

// Which svg field a rejection names. The API reports the field in error.param, for example svg.model; a param naming
// another field rules svg out. A specific svg.* param decides alone. When the param is the bare svg object or missing,
// a body that names svg.reasoning or svg.model decides, and a bare svg param otherwise means the author.
function rejectedSvgField(body: string): "model" | "reasoning" | undefined {
  let param: unknown
  try {
    param = JSON.parse(body)?.error?.param
  } catch {}
  if (typeof param === "string" && param !== "svg") {
    if (param.startsWith("svg.reasoning")) return "reasoning"
    return param.startsWith("svg.") ? "model" : undefined
  }
  if (body.includes("svg.reasoning")) return "reasoning"
  if (body.includes("svg.model")) return "model"
  return param === "svg" ? "model" : undefined
}

const SVG_AUTHOR_CHOICE = `${SVG_AUTHOR_LOOKUP}; pass that ID or the one the operator names. The author's tokens are billed separately.`

// Advice for a rejected SVG request that names the svg field. It quotes nothing from the request or the body.
function svgFailureAdvice(args: GenerateArgs | EditArgs) {
  if (args.output_format !== "svg") return undefined
  return (body: string) => {
    const field = rejectedSvgField(body)
    if (field === "reasoning") {
      return "OpenAI rejected svg_reasoning_effort for this author. Omit it to use the author's default, or choose a level the author accepts."
    }
    if (field !== "model") return undefined
    if (!args.svg_model) {
      return `This project requires an SVG author: set svg_model with output_format svg. ${SVG_AUTHOR_CHOICE}`
    }
    return `OpenAI rejected this svg_model. If this project has no SVG author selection, omit svg_model and svg_reasoning_effort; otherwise choose another author. ${SVG_AUTHOR_CHOICE}`
  }
}

type ImageUrl = { image_url: string }
// The fields only the edits endpoint takes.
type EditInputs = { images: ImageUrl[]; mask?: ImageUrl }

// Sends one request to the endpoint of the invoked tool.
async function post(
  url: string,
  { key }: KeyCredential,
  args: GenerateArgs | EditArgs,
  signal: AbortSignal,
  edit?: EditInputs,
) {
  return postImagesRequest({
    label: "openai-api",
    url,
    headers: { Authorization: `Bearer ${key}` },
    body: {
      ...requestBody(args),
      ...(edit ? { images: edit.images, ...(edit.mask ? { mask: edit.mask } : {}) } : {}),
    },
    signal,
    secret: key,
    adviseOnFailure: svgFailureAdvice(args),
  })
}

const KEY_SOURCE = `${openaiApiCredential.environmentVariable} in the OpenCode process environment, else the saved ${openaiApiCredential.provider} credential`
const REQUIRES = `Requires an OpenAI Images API key: ${KEY_SOURCE}.`
const DISCOVERY = `Call ${MODELS_TOOL} first with provider "openai-api".`
const KEY_DETAIL = `The key is ${KEY_SOURCE}.`
const SIZE_IS_REQUESTED = "Size is a request, so check the returned dimensions when they matter."
const NO_REPEAT = "Do not repeat a rejected call unchanged."
const TRANSPARENT = "background transparent makes a cut-out with alpha (png or webp output only)"
const FORMAT_CONTROLS = `output_format png, jpeg, webp, gif (animated; frame_count ${FRAME_COUNT.min} to ${FRAME_COUNT.max}, frame_duration_ms ${FRAME_DURATION_MS.min} to ${FRAME_DURATION_MS.max}, size auto allowed) or svg (static vector; svg_model and svg_reasoning_effort for an SVG author); output_compression ${COMPRESSION.min} to ${COMPRESSION.max} for jpeg or webp; complexity low, medium or high for ${COMPLEXITY_MODEL_NAMES} only (separate from quality, which is sent unchanged)`
const ANIMATION =
  "For a GIF, describe one simple cyclic motion that returns to its first pose, and check the last-to-first transition of the result. All frames share the model's pixel budget: if the API rejects a GIF, use a smaller size or fewer frames."
// background transparent is refused for svg, so the prompt is the only way to ask for a clear SVG background.
const SVG_BACKGROUND =
  "For an SVG with a clear background, ask in the prompt for no background rectangle or canvas fill. That is a request, not a setting, and the result does not verify it: a provider-reported background does not establish SVG transparency, so render the saved SVG on light and dark backgrounds."
const SVG_AUTHOR = `For svg, set svg_model only when the project has SVG author selection enabled or the operator names an author; ${SVG_AUTHOR_LOOKUP}. Otherwise omit it.`
const RESULT_FORMATS =
  "The result reports pixel dimensions for rasters, the header's frame size for GIF (frames and animation are not checked), and the viewBox or width and height for SVG, in vector units. An SVG is refused unless it is a static vector document without scripts or external resources; embedded PNG, JPEG or WebP data URLs and Google Fonts imports are allowed and reported in the result."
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
      `Controls: ${TRANSPARENT}; ${FORMAT_CONTROLS}. An inpainting mask, or GIF or SVG guided by reference images, belongs to ${IMAGEEDIT_TOOL}.`,
      ANIMATION,
      SVG_AUTHOR,
      SVG_BACKGROUND,
      RESULT_FORMATS,
      EXACT_MODEL,
      SIZE_IS_REQUESTED,
    ],
  }),
  schema: generateSchema,
  credential: openaiApiCredential,
  outputFormats: OUTPUT_FORMATS,
  request: (credential, args, signal) => post(GENERATIONS_ENDPOINT, credential, args, signal),
} satisfies GenerationToolSpec<typeof generateSchema, typeof openaiApiCredential>

export const openaiApiImageedit = {
  operation: "edit",
  description: describeEditTool({
    subject: "the OpenAI Images API",
    what: "one new image (raster, animated GIF or static SVG)",
    discovery: DISCOVERY,
    requires: "Needs an OpenAI Images API key; the prompt and images are sent to OpenAI.",
    critical: NO_REPEAT,
    details: [
      KEY_DETAIL,
      `Controls: 1 to ${MAX_REFERENCE_IMAGES} PNG, JPEG or WebP reference images, for every output format; an optional inpainting mask, a PNG whose fully transparent pixels mark the area of images[0] to edit (prompt-guided, not pixel-locked; not with gif); ${TRANSPARENT}; ${FORMAT_CONTROLS}.`,
      "Still references can guide a GIF's subject or motion and an SVG's subject or style; the SVG is newly authored, not an exact trace of a reference.",
      ANIMATION,
      SVG_AUTHOR,
      SVG_BACKGROUND,
      SVG_REFERENCE_BACKGROUND,
      RESULT_FORMATS,
      EXACT_MODEL,
      SIZE_IS_REQUESTED,
    ],
  }),
  schema: editSchema,
  credential: openaiApiCredential,
  outputFormats: OUTPUT_FORMATS,
  referenceRules: () => ({ mimeTypes: REFERENCE_MIME_TYPES, maxDataUrlLength: MAX_DATA_URL_LENGTH }),
  mask: (args) =>
    args.mask
      ? { entry: args.mask, kind: "alpha", rules: { mimeTypes: ["image/png"], maxDataUrlLength: MAX_DATA_URL_LENGTH } }
      : undefined,
  request: (credential, args, references, signal, mask?) =>
    post(EDITS_ENDPOINT, credential, args, signal, {
      images: references.map((dataUrl) => ({ image_url: dataUrl })),
      ...(mask ? { mask: { image_url: mask } } : {}),
    }),
} satisfies EditToolSpec<typeof editSchema, typeof openaiApiCredential>

export const openaiApiModels = defineLookupTool({
  name: MODELS_TOOL,
  description: [
    `List image model IDs visible to this key from OpenAI's GET /v1/models, or check one exact model ID. Call it first, before choosing a model for ${IMAGEGEN_TOOL} or ${IMAGEEDIT_TOOL}.`,
    `${REQUIRES} Each call asks for permission and sends one GET request with the key; it generates nothing, and the answer is not cached or retried.`,
    `With provider "openai-api" and no filters it lists the gpt-image-* and chatgpt-image-* IDs and marks the default, ${DEFAULT_MODEL}.`,
    "Every answer also reports svgAuthor: the recommended SVG author for svg_model and ordered alternatives, from the same list.",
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
      content: `${answer.content}\nThe following controls describe plugin inputs. OpenAI decides which requests it accepts.`,
    }
  },
})

export const openaiApiBackend = {
  id: "openai-api",
  summary: `OpenAI Images API (pixel sizes, transparency, GIF/SVG, live models), dedicated key, required size, default ${DEFAULT_MODEL}`,
  credential: openaiApiCredential,
  tools: [defineImageTool(openaiApiImagegen), defineImageTool(openaiApiImageedit), openaiApiModels],
} satisfies Backend
