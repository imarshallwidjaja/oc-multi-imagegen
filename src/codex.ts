import { z } from "zod"
import type { CredentialSpec, OAuthCredential } from "./credential"
import { RASTER_FORMATS } from "./image-format"
import {
  defineImageTool,
  defineInfoTool,
  describeEditTool,
  describeGenerationTool,
  type EditToolSpec,
  type GenerationToolSpec,
  RASTER_MEDIUM,
} from "./imagegen"
import { postImagesRequest } from "./images-request"
import { toolDetail } from "./models"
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

// Codex OAuth images endpoint URLs: generations for imagegen, edits for imageedit.
// https://github.com/openai/codex/blob/a4ebc509f4cdff88a8e58e175541970a30a2d385/codex-rs/model-provider-info/src/lib.rs#L80
// https://github.com/openai/codex/blob/a4ebc509f4cdff88a8e58e175541970a30a2d385/codex-rs/codex-api/src/endpoint/images.rs#L62-L83
const CODEX_IMAGES_GENERATIONS_ENDPOINT = "https://chatgpt.com/backend-api/codex/images/generations"
const CODEX_IMAGES_EDITS_ENDPOINT = "https://chatgpt.com/backend-api/codex/images/edits"

// Same fixed fields as Codex. They describe the request; the plugin does not verify the model or quality tier
// that produced the image. The size is requested through the prompt (see appendSizeToPrompt). The model and quality
// arguments replace the first two when given.
// https://github.com/openai/codex/blob/a4ebc509f4cdff88a8e58e175541970a30a2d385/codex-rs/ext/image-generation/src/tool.rs#L414-L440
const CODEX_REQUEST_DEFAULTS = { model: "gpt-image-2", quality: "auto", size: "auto" }

// Accepted Codex size presets and their aspect ratios. The Codex backend takes the size only through the prompt
// sentence below, so returned dimensions are not enforced; recorded runs have returned an edge 1px off.
const IMAGE_SIZES = {
  "1254x1254": "1:1",
  "1536x1024": "3:2",
  "1024x1536": "2:3",
  "1448x1086": "4:3",
  "1086x1448": "3:4",
  "1672x941": "16:9",
  "941x1672": "9:16",
} as const

type ImageSize = keyof typeof IMAGE_SIZES

const SIZE_CHOICES = Object.entries(IMAGE_SIZES)
  .map(([size, aspectRatio]) => `${size} (${aspectRatio})`)
  .join(", ")

function appendSizeToPrompt(prompt: string, size: string): string {
  const aspectRatio = (IMAGE_SIZES as Record<string, string>)[size]
  if (!aspectRatio) throw new Error(`"${size}" is not a Codex size preset.`)
  const [width, height] = size.split("x")
  return `${prompt} Generate the image with a width of ${width} pixels and a height of ${height} pixels (${aspectRatio} aspect ratio).`
}

// Same limit as Codex (MAX_EDIT_IMAGES).
// https://github.com/openai/codex/blob/a4ebc509f4cdff88a8e58e175541970a30a2d385/codex-rs/ext/image-generation/src/tool.rs#L59
const MAX_REFERENCE_IMAGES = 5

// Both tools save the raster formats the endpoints return.
const OUTPUT_FORMATS = RASTER_FORMATS

const codexCredential = {
  type: "oauth",
  provider: "openai",
  label: "OpenAI ChatGPT OAuth",
} as const satisfies CredentialSpec

const shared: ArgsSpec = {
  size: z
    .enum(Object.keys(IMAGE_SIZES) as [ImageSize, ...ImageSize[]], {
      error: (issue) =>
        issue.input == null
          ? `Missing size. Use one of: ${SIZE_CHOICES}.`
          : `Unsupported size "${issue.input}". Use one of: ${SIZE_CHOICES}.`,
    })
    .describe(
      "Requested width x height preset; choose it by aspect ratio. The tool asks for it in the prompt and does not resize the result; the result reports the actual pixel dimensions.",
    ),
  outputFormats: OUTPUT_FORMATS,
  model: `Optional model name, sent unchanged to Codex. Defaults to ${CODEX_REQUEST_DEFAULTS.model}. The applied model is unverified.`,
  quality: `Optional quality value, sent unchanged to Codex. Defaults to ${CODEX_REQUEST_DEFAULTS.quality}. The applied quality is unverified.`,
}

const generateSchema = strictArgs(IMAGEGEN_TOOL, generationShape(shared), GENERATION_MOVED_ARGUMENTS)
const editSchema = strictArgs(IMAGEEDIT_TOOL, editShape({ ...shared, maxImages: MAX_REFERENCE_IMAGES }))

export type CodexArgs = z.output<typeof generateSchema>

// One request to the endpoint of the invoked tool. `extra` holds the fields only that tool sends.
async function request(
  url: string,
  auth: OAuthCredential,
  args: CodexArgs,
  signal: AbortSignal,
  extra: Record<string, unknown> = {},
) {
  return postImagesRequest({
    label: "codex",
    url,
    headers: {
      Authorization: `Bearer ${auth.access}`,
      ...(auth.accountId ? { "ChatGPT-Account-Id": auth.accountId } : {}),
      originator: "opencode",
    },
    body: {
      prompt: appendSizeToPrompt(args.prompt, args.size),
      ...CODEX_REQUEST_DEFAULTS,
      ...(args.model ? { model: args.model } : {}),
      ...(args.quality ? { quality: args.quality } : {}),
      background: args.background ?? "opaque",
      ...extra,
    },
    signal,
    secret: auth.access,
  })
}

function resultNote(args: CodexArgs, report?: string) {
  const requested = [args.model && `model ${args.model}`, args.quality && `quality ${args.quality}`].filter(Boolean)
  if (requested.length === 0) return undefined
  if (report) return `Requested ${requested.join(" and ")}; these settings are unverified.`
  return `Requested ${requested.join(" and ")}; the Codex response does not report which settings it applied, so they are unverified.`
}

const SUBJECT = "ChatGPT Codex"
const requires = (sent: string) => `Needs the OpenCode ChatGPT OAuth sign-in; ${sent} sent to ChatGPT.`
const UNVERIFIED =
  "Model and quality are sent unchanged but unverified; the result separates requested from verified settings."
const DETAILS = [
  "Size is requested through the prompt, so check the returned pixel dimensions when they matter.",
  "There are no image-count or output-format controls.",
]

export const codexImagegen = {
  operation: "generate",
  description: describeGenerationTool({
    subject: SUBJECT,
    requires: requires("the prompt is"),
    critical: UNVERIFIED,
    details: [RASTER_MEDIUM, ...DETAILS],
  }),
  schema: generateSchema,
  credential: codexCredential,
  outputFormats: OUTPUT_FORMATS,
  request: (credential, args, signal) => request(CODEX_IMAGES_GENERATIONS_ENDPOINT, credential, args, signal),
  resultNote,
} satisfies GenerationToolSpec<typeof generateSchema, typeof codexCredential>

export const codexImageedit = {
  operation: "edit",
  description: describeEditTool({
    subject: SUBJECT,
    requires: requires("the prompt and images are"),
    critical: UNVERIFIED,
    details: DETAILS,
  }),
  schema: editSchema,
  credential: codexCredential,
  outputFormats: OUTPUT_FORMATS,
  // No reference type or size rule is known for Codex: every file detected as an image is sent, and the endpoint
  // decides whether it takes it.
  referenceRules: () => ({}),
  request: (credential, args, references, signal) =>
    request(CODEX_IMAGES_EDITS_ENDPOINT, credential, args, signal, {
      images: references.map((dataUrl) => ({ image_url: dataUrl })),
    }),
  resultNote,
} satisfies EditToolSpec<typeof editSchema, typeof codexCredential>

const guidance = `Use provider "codex" with ChatGPT OAuth (Codex browser or device code). OAuth is provisional until an image call checks the sign-in. Codex has no authoritative model list. The default model ${CODEX_REQUEST_DEFAULTS.model} and quality ${CODEX_REQUEST_DEFAULTS.quality} are unverified requests.`
const models = defineInfoTool({
  name: MODELS_TOOL,
  description: `Read local Codex defaults and limits before choosing a model for imagegen or imageedit. No account lookup or authoritative model list.`,
  schema: strictArgs(MODELS_TOOL, {}),
  answer: () => ({
    defaultModel: CODEX_REQUEST_DEFAULTS.model,
    guidance: `${guidance} Required size presets: ${SIZE_CHOICES}. Codex decides which reference formats it accepts.`,
    models: [
      {
        id: CODEX_REQUEST_DEFAULTS.model,
        operations: ["generate", "edit"],
        purpose: "Raster generation and reference edits. Size goes in the prompt.",
      },
    ],
    details: [
      toolDetail("generate", generateSchema, { size: "1536x1024" }),
      toolDetail("edit", editSchema, { size: "1536x1024" }),
    ],
    content: [
      guidance,
      `Pass size as a required argument. The plugin requests it through the prompt: ${SIZE_CHOICES}. Check returned dimensions.`,
      `Use imagegen for text or imageedit for up to ${MAX_REFERENCE_IMAGES} reference images. Background: opaque (default) or transparent. No mask or output format controls.`,
    ].join(" "),
  }),
})

export const codexBackend = {
  id: "codex",
  summary: `Codex (ChatGPT OAuth, required size preset via prompt, default ${CODEX_REQUEST_DEFAULTS.model}, model and quality unverified)`,
  credential: codexCredential,
  tools: [defineImageTool(codexImagegen), defineImageTool(codexImageedit), models],
} satisfies Backend
