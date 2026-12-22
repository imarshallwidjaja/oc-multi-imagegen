import { z } from "zod"
import { listFormatNames, RASTER_FORMATS } from "./image-format"
import { defineInfoTool, describeEditTool, describeGenerationTool, RASTER_MEDIUM } from "./imagegen"
import { MAX_URL_BYTES } from "./input-image"
import { type Model, type ModelAnswer, type ModelDetail, toolDetail } from "./models"
import {
  GENERATION_MOVED_ARGUMENTS,
  IMAGEEDIT_TOOL,
  IMAGEGEN_TOOL,
  MODELS_TOOL,
  NO_REFERENCES,
  type Operation,
  outField,
  PROMPT_DESCRIPTION,
  previewField,
  REFERENCE_ENTRIES,
  strictArgs,
  TOOL_OF,
} from "./schema"

// The NanoGPT models this plugin supports, and the one place that says what each accepts. Tool schemas, validation,
// request bodies, the tool descriptions and the imagegen_models answers all derive from MODELS. The entries come from
// NanoGPT's documentation and public model metadata (see MODEL_SOURCES); no request is made to read them, and a
// model that is not listed is not supported, even if NanoGPT offers it. A control that an entry omits is not sent:
// absence here means "not supported by this plugin", not "unsupported by the provider".

export const MODEL_SOURCES = [
  "https://docs.nano-gpt.com/api-reference/endpoint/image-api-generate",
  "https://api.nano-gpt.com/api/v1/images/models/<model ID>/endpoints",
]

type ModelMetadata = {
  id: string
  family: string
  name: string
  purpose: string
  // The controls the model takes; only these are accepted and sent.
  resolutions: readonly string[]
  aspectRatios?: readonly string[]
  qualities?: readonly string[]
  backgrounds?: readonly string[]
  seed?: boolean
  // True when NanoGPT documents output_format for the model, so the request asks for PNG.
  requestsPng?: boolean
  maxPromptCodePoints?: number
  notes?: string
}

export type NanoModel = ModelMetadata &
  (
    | { operation: "generate"; maxReferences?: never; referenceMaxBytes?: never }
    | { operation: "edit"; maxReferences: number; referenceMaxBytes?: number }
  )

type FamilySpec = Omit<
  NanoModel,
  "id" | "operation" | "purpose" | "aspectRatios" | "maxReferences" | "referenceMaxBytes"
> & {
  generateId: string
  editIds: readonly string[]
  purpose: string
  aspectRatios?: readonly string[]
  editAspectRatios?: readonly string[]
  editResolutions?: readonly string[]
  // Appended to `notes` for the edit model only.
  editNotes?: string
  maxReferences: number
  referenceMaxBytes?: number
}

// Routes use exact published IDs. A family can use the same ID for both operations and retain explicit edit IDs.
const editPurpose = (maxReferences: number) => `Edits or combines up to ${maxReferences} reference images.`

function family(spec: FamilySpec): NanoModel[] {
  const {
    generateId,
    editIds,
    editAspectRatios,
    editResolutions,
    editNotes,
    maxReferences,
    referenceMaxBytes,
    purpose,
    ...shared
  } = spec
  return [
    { ...shared, id: generateId, operation: "generate", purpose: `${purpose} Creates an image from text.` },
    ...editIds.map(
      (id): NanoModel => ({
        ...shared,
        id,
        operation: "edit",
        resolutions: editResolutions ?? shared.resolutions,
        aspectRatios: editAspectRatios ?? shared.aspectRatios,
        notes: [shared.notes, editNotes].filter(Boolean).join(" ") || undefined,
        purpose: `${purpose} ${editPurpose(maxReferences)}`,
        maxReferences,
        referenceMaxBytes,
      }),
    ),
  ]
}

const SIZE_TIERS = ["1k", "2k", "4k"] as const

export const MODELS: readonly NanoModel[] = [
  ...family({
    family: "gpt-image-flare",
    name: "GPT Image 2.5 Flare",
    generateId: "openai/gpt-image-2.5/flare/text-to-image",
    editIds: ["openai/gpt-image-2.5/flare/edit"],
    purpose:
      "OpenAI GPT Image 2.5 Flare. The only supported family with quality tiers and a transparent-background option; choose it when either is needed.",
    resolutions: SIZE_TIERS,
    aspectRatios: [
      "1:1",
      "1:2",
      "2:1",
      "1:3",
      "3:1",
      "2:3",
      "3:2",
      "3:4",
      "4:3",
      "4:5",
      "5:4",
      "9:16",
      "16:9",
      "9:21",
      "21:9",
    ],
    qualities: ["low", "medium", "high", "xhigh", "max"],
    backgrounds: ["auto", "opaque", "transparent"],
    requestsPng: true,
    maxPromptCodePoints: 32000,
    maxReferences: 16,
    notes: "A prior live extraction produced a cut-out with real alpha; inspect each result.",
  }),
  ...family({
    family: "nano-banana-pro",
    name: "Nano Banana Pro",
    generateId: "nano-banana-pro",
    editIds: ["nano-banana-pro-edit"],
    purpose:
      "Nano Banana Pro, which the provider describes as a high-resolution text and edit model for up to 4K output with flexible aspect ratios; its edits keep the lighting and composition of the references.",
    resolutions: SIZE_TIERS,
    aspectRatios: ["auto", "1:1", "3:2", "2:3", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
    maxReferences: 10,
    notes: "A sampled live extraction produced an opaque painted checkerboard; inspect alpha rather than appearance.",
  }),
  ...family({
    family: "flux-3",
    name: "FLUX.3 Image",
    generateId: "black-forest-labs/flux-3/text-to-image",
    editIds: ["black-forest-labs/flux-3/edit"],
    purpose:
      "Black Forest Labs FLUX.3 Image, which the provider describes as detailed photographs, illustrations and designs with accurate typography, and edits that replace backgrounds, revise text or compose references.",
    resolutions: SIZE_TIERS,
    aspectRatios: [
      "auto",
      "21:9",
      "2:1",
      "16:9",
      "3:2",
      "7:5",
      "4:3",
      "5:4",
      "1:1",
      "4:5",
      "3:4",
      "5:7",
      "2:3",
      "9:16",
      "1:2",
    ],
    requestsPng: true,
    maxReferences: 10,
    notes: "A sampled live extraction produced an opaque painted checkerboard despite an RGBA channel; inspect alpha.",
    editNotes:
      "The provider documents references of at least 256 pixels on each side and at most 16 megapixels, and downscales references above 4 megapixels. The plugin does not check pixel sizes.",
  }),
  ...family({
    family: "seedream-5-pro",
    name: "Seedream 5.0 Pro",
    generateId: "bytedance/seedream-v5.0-pro",
    editIds: ["bytedance/seedream-v5.0-pro", "bytedance/seedream-v5.0-pro/edit"],
    purpose:
      "ByteDance Seedream 5.0 Pro, which the provider describes as high-quality text-to-image generation and editing.",
    resolutions: ["1:1", "16:9", "9:16", "3:2", "2:3", "4:3", "3:4", "1k", "2k"],
    maxReferences: 10,
    referenceMaxBytes: 10485760,
    notes:
      "Size is chosen only through resolution: 1k, 2k, or an aspect-ratio value such as 16:9. There is no separate aspect_ratio argument. A sampled live extraction returned an opaque JPEG; use the actual returned path for edits.",
  }),
  ...family({
    family: "qwen-image-2.1",
    name: "Qwen Image 2.1",
    generateId: "qwen-image-2.1/text-to-image",
    editIds: ["qwen-image-2.1/edit"],
    purpose:
      "Qwen Image 2.1, which the provider describes as strong prompt following, multilingual text rendering and native output up to 2K; its edit model keeps the subject of the references.",
    resolutions: ["1k", "1.5k", "2k"],
    aspectRatios: [
      "1:1",
      "1:2",
      "2:1",
      "1:3",
      "3:1",
      "2:3",
      "3:2",
      "3:4",
      "4:3",
      "4:5",
      "5:4",
      "9:16",
      "16:9",
      "9:21",
      "21:9",
    ],
    editAspectRatios: [
      "auto",
      "1:1",
      "1:2",
      "2:1",
      "1:3",
      "3:1",
      "2:3",
      "3:2",
      "3:4",
      "4:3",
      "4:5",
      "5:4",
      "9:16",
      "16:9",
      "9:21",
      "21:9",
    ],
    seed: true,
    requestsPng: true,
    maxReferences: 10,
    notes:
      "A sampled prompt-only cut-out had real alpha but omitted a requested prop. Inspect alpha and content; this family has no background control.",
  }),
  ...family({
    family: "qwen-image-3-pro",
    name: "Qwen Image 3 Pro",
    generateId: "qwen-image-3-pro",
    editIds: ["qwen-image-3-pro"],
    purpose: "Qwen Image 3 Pro, for text-to-image generation and reference-guided editing.",
    resolutions: ["1k", "2k"],
    aspectRatios: [
      "auto",
      "1:1",
      "1:2",
      "2:1",
      "1:3",
      "3:1",
      "2:3",
      "3:2",
      "3:4",
      "4:3",
      "4:5",
      "5:4",
      "9:16",
      "16:9",
      "9:21",
      "21:9",
    ],
    maxPromptCodePoints: 800,
    maxReferences: 3,
    referenceMaxBytes: 10485760,
    editNotes:
      "The provider documents reference dimensions from 384 to 2048 pixels on each side. The plugin does not check pixel sizes.",
  }),
  ...family({
    family: "wan-2.7-pro",
    name: "WAN 2.7 Image Pro",
    generateId: "wan2.7-image-pro",
    editIds: ["wan2.7-image-pro"],
    purpose: "WAN 2.7 Image Pro, for text-to-image generation and reference-guided editing.",
    resolutions: ["1024*1024", "1280*720", "720*1280", "1536*1024", "1024*1536", "2k", "4k", "auto"],
    editResolutions: ["1024*1024", "1280*720", "720*1280", "1536*1024", "1024*1536", "2k", "auto"],
    maxReferences: 9,
    editNotes:
      "The plugin excludes 4k editing because the provider's model page states a 2K editing limit, although endpoint metadata lists 4k. There is no separate aspect_ratio argument.",
  }),
  ...family({
    family: "muse-image",
    name: "Muse Image",
    generateId: "meta/muse-image/text-to-image",
    editIds: ["meta/muse-image/text-to-image"],
    purpose: "Meta Muse Image, for text-to-image generation and reference-guided editing with the same exact ID.",
    resolutions: ["1:1", "21:9", "16:9", "4:3", "3:2", "2:3", "3:4", "9:16", "9:21"],
    maxReferences: 10,
    notes:
      "Resolution carries the aspect ratio; there is no separate aspect_ratio argument. The provider's model page describes WebP as the default output; use the actual returned path.",
  }),
]

export const FAMILIES = [...new Set(MODELS.map((model) => model.family))]

// Both tools save the native raster formats NanoGPT returns.
export const NANO_OUTPUT_FORMATS = RASTER_FORMATS
const SAVED_FORMATS = listFormatNames(NANO_OUTPUT_FORMATS)

// NanoGPT's route-level limits for every reference image (formats and file size).
export const REFERENCE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const
export const ROUTE_REFERENCE_MAX_BYTES = 31457280

const OTHER: Record<Operation, Operation> = { generate: "edit", edit: "generate" }

function nonEmpty(values: string[]): [string, ...string[]] {
  const [first, ...rest] = values
  if (first === undefined) throw new Error("The NanoGPT model registry has no entries for an operation.")
  return [first, ...rest]
}

export const modelIds = (operation: Operation) =>
  nonEmpty(MODELS.filter((model) => model.operation === operation).map((model) => model.id))

export function findModel(operation: Operation, id: string): NanoModel | undefined {
  return MODELS.find((model) => model.operation === operation && model.id === id)
}

// The model for the other operation in the same family, for pointing an agent at the right tool.
function counterpart(model: NanoModel): NanoModel | undefined {
  return (
    findModel(OTHER[model.operation], model.id) ??
    MODELS.find((candidate) => candidate.family === model.family && candidate.operation !== model.operation)
  )
}

export function referenceRules(model: NanoModel) {
  return { mimeTypes: REFERENCE_MIME_TYPES, maxBytes: model.referenceMaxBytes ?? ROUTE_REFERENCE_MAX_BYTES }
}

export const CONTROL_NAMES = ["resolution", "aspect_ratio", "quality", "background", "seed"] as const
export type ControlName = (typeof CONTROL_NAMES)[number]
export type Control = { name: ControlName; values?: readonly string[] }

export function controlsOf(model: NanoModel): Control[] {
  return [
    { name: "resolution", values: model.resolutions },
    ...(model.aspectRatios ? [{ name: "aspect_ratio", values: model.aspectRatios } as const] : []),
    ...(model.qualities ? [{ name: "quality", values: model.qualities } as const] : []),
    ...(model.backgrounds ? [{ name: "background", values: model.backgrounds } as const] : []),
    ...(model.seed ? [{ name: "seed" } as const] : []),
  ]
}

// The wire fields a call sends for the model, apart from the prompt, model and references.
export function controlFields(
  model: NanoModel,
  args: Partial<Record<ControlName, string | number | null | undefined>>,
): Record<string, string | number> {
  const fields: Record<string, string | number> = {}
  for (const name of CONTROL_NAMES) {
    const value = args[name]
    if (value !== undefined && value !== null) fields[name] = value
  }
  if (model.requestsPng) fields.output_format = "png"
  return fields
}

// "a, b or c"
function listOr(values: readonly string[]): string {
  return values.length < 2 ? values.join("") : `${values.slice(0, -1).join(", ")} or ${values[values.length - 1]}`
}

// The names of the models that take a control, and the values any of them lists, for guidance that names them.
function modelsWith(name: ControlName): string {
  return [...new Set(MODELS.filter((model) => controlsOf(model).some((c) => c.name === name)).map((m) => m.name))].join(
    ", ",
  )
}
function valuesOf(name: ControlName): string {
  return listOr([...new Set(MODELS.flatMap((model) => controlsOf(model).find((c) => c.name === name)?.values ?? []))])
}

const codePoints = (text: string) => [...text.trim()].length

// The arguments both tools share, as commonShape validates them, and the edit tool's references.
type CheckedArgs = z.output<z.ZodObject<ReturnType<typeof commonShape>>> & { images?: string[] }

// Everything the model-independent schema cannot say: which controls and values the chosen model takes, the prompt
// length and the reference count. It runs on every call, before anything is paid for.
function checkAgainstModel(operation: Operation) {
  return (args: CheckedArgs, ctx: z.RefinementCtx) => {
    // An unknown model is reported by the model field itself.
    const model = findModel(operation, args.model)
    if (!model) return
    const reject = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message })
    const controls = controlsOf(model)
    for (const name of CONTROL_NAMES) {
      const value = args[name]
      if (value === undefined || value === null) continue
      const control = controls.find((candidate) => candidate.name === name)
      if (!control) {
        reject(
          name,
          `${name} is not supported by ${model.id}, which takes ${controls.map((candidate) => candidate.name).join(", ")}. Omit ${name}, or choose a model that lists it (call ${MODELS_TOOL} with provider "nano-gpt").`,
        )
      } else if (control.values && !control.values.includes(String(value))) {
        reject(
          name,
          `Unsupported ${name} ${JSON.stringify(value)} for ${model.id}. Use one of: ${control.values.join(", ")}.`,
        )
      }
    }
    if (model.maxPromptCodePoints && codePoints(args.prompt) > model.maxPromptCodePoints) {
      reject(
        "prompt",
        `The prompt is ${codePoints(args.prompt)} characters; ${model.id} accepts at most ${model.maxPromptCodePoints}.`,
      )
    }
    if (operation === "edit" && model.maxReferences && (args.images?.length ?? 0) > model.maxReferences) {
      reject(
        "images",
        `${model.id} takes at most ${model.maxReferences} reference images; ${args.images?.length} were given.`,
      )
    }
  }
}

function modelError(operation: Operation, input: unknown): string {
  const tool = TOOL_OF[operation]
  const ids = modelIds(operation).join(", ")
  if (input === undefined || input === null)
    return `Missing model. ${tool} requires one of: ${ids}. Call ${MODELS_TOOL} with provider "nano-gpt" to choose.`
  const other =
    typeof input === "string"
      ? MODELS.find((model) => model.operation === OTHER[operation] && model.id === input)
      : undefined
  if (other) {
    const same = counterpart(other)
    return `${other.id} is for ${TOOL_OF[other.operation]}, not ${tool}. Use ${TOOL_OF[other.operation]} with it${same ? `, or ${tool} with ${same.id}` : ""}.`
  }
  const shown = typeof input === "string" ? JSON.stringify(input.slice(0, 80)) : "that value"
  return `Unsupported ${operation} model ${shown}. Use one of: ${ids}. Call ${MODELS_TOOL} with provider "nano-gpt" for details.`
}

const optionalControl = (description: string) => z.string().min(1).nullish().describe(description)

function commonShape(operation: Operation) {
  const ids = modelIds(operation)
  return {
    model: z
      .enum(ids, { error: (issue) => modelError(operation, issue.input) })
      .describe(
        `Required exact model ID. Nothing is chosen for you and a failure is never retried with another model. Call ${MODELS_TOOL} for each model's purpose, controls and limits.`,
      ),
    prompt: z.string().min(1).describe(PROMPT_DESCRIPTION[operation]),
    out: outField(NANO_OUTPUT_FORMATS),
    resolution: optionalControl(
      "Optional output resolution tier, a value from the chosen model's list in " +
        `${MODELS_TOOL}. Omit it to let NanoGPT use the model's default.`,
    ),
    aspect_ratio: optionalControl(
      `Optional aspect ratio such as 16:9, only for models that list it in ${MODELS_TOOL} (${modelsWith("aspect_ratio")}); other models carry the shape in resolution. Omit it to let NanoGPT use the model's default.`,
    ),
    quality: optionalControl(
      `Optional quality tier, only for models that list it in ${MODELS_TOOL} (${modelsWith("quality")}). Omit it to use the provider default.`,
    ),
    background: optionalControl(
      `Optional background (${valuesOf("background")}), only for models that list it in ${MODELS_TOOL} (${modelsWith("background")}). With those models use transparent for a cut-out instead of asking in the prompt; with other models request transparency in the prompt. The returned alpha can be soft; the tool reports measured PNG alpha (or WebP header flags) without modifying pixels. A filename, RGBA channel or painted checkerboard does not prove transparency.`,
    ),
    seed: z
      .number()
      .int()
      .nullish()
      .describe(
        `Optional integer seed, only for models that list it in ${MODELS_TOOL} (${modelsWith("seed")}). It may help reproducibility but does not guarantee identical output.`,
      ),
    preview: previewField(),
  }
}

// Both tools use one stable object schema; the chosen model narrows it through checkAgainstModel. Unknown
// arguments are rejected instead of dropped.
export const generateSchema = strictArgs(
  IMAGEGEN_TOOL,
  commonShape("generate"),
  GENERATION_MOVED_ARGUMENTS,
).superRefine(checkAgainstModel("generate"))

const MAX_EDIT_REFERENCES = Math.max(...MODELS.map((model) => model.maxReferences ?? 0))

export const editSchema = strictArgs(IMAGEEDIT_TOOL, {
  ...commonShape("edit"),
  images: z
    .array(z.string().min(1))
    .min(1, NO_REFERENCES)
    .max(MAX_EDIT_REFERENCES)
    .describe(
      `Required images to edit or combine: ${REFERENCE_ENTRIES}. They are sent in order, so call them Image 1, Image 2 in the prompt. Each must be PNG, JPEG or WebP. The count limit depends on the model. Their contents are uploaded to NanoGPT.`,
    ),
}).superRefine(checkAgainstModel("edit"))

// The request arguments for one model as JSON Schema, derived from the same entry the validation uses.
function requestSchema(model: NanoModel): ModelDetail {
  const schema = model.operation === "generate" ? generateSchema : editSchema
  const entry = toolDetail(model.operation, schema, { model: model.id, resolution: model.resolutions[0] })
  const properties: ModelDetail["properties"] = {
    model: { const: model.id },
    // JSON Schema maxLength counts before trimming, so the after-trimming limit stays in prose.
    prompt: model.maxPromptCodePoints
      ? {
          ...entry.properties.prompt,
          description: `${entry.properties.prompt.description} At most ${model.maxPromptCodePoints} Unicode code points after trimming.`,
        }
      : entry.properties.prompt,
    out: entry.properties.out,
    preview: entry.properties.preview,
  }
  for (const control of controlsOf(model)) {
    const { description } = entry.properties[control.name]
    properties[control.name] = control.values
      ? { type: "string", enum: control.values, description }
      : { type: "integer", description }
  }
  if (model.operation === "edit") {
    properties.images = {
      ...entry.properties.images,
      maxItems: model.maxReferences,
    }
  }
  return {
    ...entry,
    properties,
    notes: describeDetail(model),
  }
}

// A URL download has its own cap, so a larger model limit applies to local files only.
const describeReferenceSize = (maxBytes: number) =>
  maxBytes > MAX_URL_BYTES
    ? `each at most ${maxBytes} bytes locally (${MAX_URL_BYTES} bytes by https URL)`
    : `each at most ${maxBytes} bytes`

function describeDetail(model: NanoModel): string {
  const same = counterpart(model)
  const lines = [
    model.purpose,
    ...(same ? [`The ${same.operation} model of this family is ${same.id} (${TOOL_OF[same.operation]}).`] : []),
    ...controlsOf(model).map((control) =>
      control.values ? `- ${control.name}: ${control.values.join(", ")}` : `- ${control.name}: an integer`,
    ),
    "Omitted controls are not sent, so NanoGPT applies its own defaults.",
    model.requestsPng
      ? "The request asks for PNG output."
      : `The request does not set an output format; native ${SAVED_FORMATS} responses are saved.`,
    ...(model.maxPromptCodePoints
      ? [`Prompt: at most ${model.maxPromptCodePoints} Unicode code points after trimming.`]
      : []),
    ...(model.operation === "edit"
      ? [
          `References: 1 to ${model.maxReferences} PNG, JPEG or WebP files (local paths or https URLs), ${describeReferenceSize(referenceRules(model).maxBytes)}.`,
        ]
      : ["References: none. Use the edit model to change existing images."]),
    ...(model.notes ? [model.notes] : []),
    `Sources: ${MODEL_SOURCES.join(" and ")}. Sampled live workflow coverage and limits: https://github.com/imarshallwidjaja/oc-multi-imagegen/blob/main/docs/backends.md#nanogpt-live-workflow-coverage.`,
  ]
  return lines.join("\n")
}

function describeList(models: readonly NanoModel[], total: number, distinctIds: number): string {
  const group = (operation: Operation) =>
    models
      .filter((model) => model.operation === operation)
      .map(
        (model) =>
          `- ${model.id} (${model.name}): ${model.purpose} Controls: ${controlsOf(model)
            .map((control) => control.name)
            .join(", ")}.`,
      )
  const generate = group("generate")
  const edit = group("edit")
  return [
    `NanoGPT operation entries this plugin supports (${models.length} of ${total} shown; ${distinctIds} distinct ID${distinctIds === 1 ? "" : "s"} shown). Controls come from provider documentation and public model metadata. Sampled live workflow coverage: https://github.com/imarshallwidjaja/oc-multi-imagegen/blob/main/docs/backends.md#nanogpt-live-workflow-coverage. Prices vary by model, resolution and quality; check NanoGPT's pricing when cost matters.`,
    ...(generate.length > 0 ? [`New images from text, with ${IMAGEGEN_TOOL}:`, ...generate] : []),
    ...(edit.length > 0 ? [`Changing or combining existing images, with ${IMAGEEDIT_TOOL}:`, ...edit] : []),
    ...(models.length === 0 ? [`No supported model matches. Families: ${FAMILIES.join(", ")}.`] : []),
    `Use provider "nano-gpt" for image calls and ${MODELS_TOOL}. Set model to an exact ID for its control values, limits and argument schema; add operation when the ID serves both tools.`,
  ].join("\n")
}

const modelsSchema = z
  .strictObject({
    operation: z
      .enum(["generate", "edit"])
      .nullish()
      .describe(
        `generate lists models for ${IMAGEGEN_TOOL}; edit lists models for ${IMAGEEDIT_TOOL}. With model, it selects that ID's entry for one tool.`,
      ),
    family: z.enum(nonEmpty(FAMILIES)).nullish().describe("Limit the list to one model family."),
    query: z
      .string()
      .min(1)
      .nullish()
      .describe(
        `Words that must all appear in a model's ID, name, family, purpose, tool name, control names (${CONTROL_NAMES.join(", ")}) or control values, for example transparent, typography or 4k.`,
      ),
    model: z
      .enum([...modelIds("generate"), ...modelIds("edit")])
      .nullish()
      .describe(
        "An exact model ID, for its control values, limits and argument schema. Add operation for an ID that both tools use to get only that tool's entry.",
      ),
  })
  .superRefine((args, ctx) => {
    if (args.model && (args.family || args.query)) {
      ctx.addIssue({ code: "custom", path: ["model"], message: "model cannot be combined with family or query." })
    } else if (args.model && args.operation && !findModel(args.operation, args.model)) {
      ctx.addIssue({ code: "custom", path: ["operation"], message: modelError(args.operation, args.model) })
    }
  })

// The text a query searches, derived from the same entry the tools validate and send.
const searchText = (model: NanoModel) =>
  [
    model.id,
    model.name,
    model.family,
    model.purpose,
    TOOL_OF[model.operation],
    ...controlsOf(model).flatMap((control) => [control.name, ...(control.values ?? [])]),
  ]
    .join(" ")
    .toLowerCase()

function answerModels(args: z.output<typeof modelsSchema>): ModelAnswer {
  const terms = (args.query ?? "").toLowerCase().split(/\s+/).filter(Boolean)
  const matches = MODELS.filter(
    (model) =>
      (!args.model || model.id === args.model) &&
      (!args.operation || model.operation === args.operation) &&
      (!args.family || model.family === args.family) &&
      terms.every((term) => searchText(model).includes(term)),
  )
  const byId = new Map<string, Model>()
  for (const match of matches) {
    const { id, name, family, purpose, operation } = match
    const entry = byId.get(id)
    if (entry) {
      // family() lists an ID's generate entry before its edit entry, so a repeated ID is the edit.
      if (match.operation !== "edit") throw new Error(`Duplicate ${operation} entry for ${id}.`)
      entry.operations.push(operation)
      entry.purpose = `${entry.purpose} ${editPurpose(match.maxReferences)}`
    } else {
      byId.set(id, {
        id,
        name,
        family,
        purpose,
        operations: [operation],
        controls: controlsOf(match).map((c) => c.name),
      })
    }
  }
  const catalog = {
    models: [...byId.values()],
    guidance:
      "Curated local catalog. Check the exact ID and operation for limits. Omitted controls use provider defaults.",
  }
  if (!args.model) return { ...catalog, content: describeList(matches, MODELS.length, byId.size) }
  return {
    ...catalog,
    details: matches.map(requestSchema),
    content:
      matches.length === 1
        ? `${args.model} (${matches[0].name}, ${matches[0].operation} model, used with ${TOOL_OF[matches[0].operation]})`
        : `${args.model} (${matches[0].name}; used with imagegen and imageedit)`,
  }
}

// The no-retry policy leads the description; the rest of the model-choice guidance follows the lead.
const NO_SILENT_RETRY = "Never switch a requested model silently or repeat an unchanged call."
const MODEL_CHOICE_GUIDANCE = [
  `Choose a model by the task: use the model the operator named when this tool supports it; otherwise pick the supported model that fits and give a short reason. Ask the operator only when required input is missing, or when the request conflicts with a model, capability, cost or requirement they gave. A model choice needs no approval of its own.`,
  `If the provider returns an error, read its message and code, and correct only an input that is demonstrably wrong. Do not retry authentication, balance or rate-limit errors: report what blocked the work and ask the operator to decide.`,
].join(" ")

function modelMenu(operation: Operation): string {
  return MODELS.filter((model) => model.operation === operation)
    .map((model) => `${model.id} (${model.name})`)
    .join("; ")
}

// The sentences both tools share about controls and the saved result.
const CONTROLS = `Each optional control exists only for some models; an omitted control is not sent, and an unsupported control or value is rejected before any request. A transparent background control exists only for ${modelsWith("background")}, and quality tiers only for ${modelsWith("quality")}.`
const ONE_IMAGE = `Exactly one image is requested; native ${SAVED_FORMATS} responses are saved.`
const SIZE_NOT_ENFORCED =
  "The requested size is not enforced; the result reports the actual format and pixel dimensions, so check them when they matter."

export function describeNanoImageTool(operation: Operation, requires: string, keyDetail: string): string {
  const description = {
    subject: "NanoGPT",
    discovery: `Call ${MODELS_TOOL} first with provider "nano-gpt".`,
    requires,
    critical: NO_SILENT_RETRY,
    details: [
      keyDetail,
      `Required model, one of: ${modelMenu(operation)}.`,
      `${MODELS_TOOL} with model set to an exact ID and operation ${operation} returns that model's controls, limits and argument schema without a request.`,
      CONTROLS,
      ONE_IMAGE,
      ...(operation === "generate" ? [RASTER_MEDIUM] : []),
      MODEL_CHOICE_GUIDANCE,
      SIZE_NOT_ENFORCED,
    ],
  }
  return operation === "generate" ? describeGenerationTool(description) : describeEditTool(description)
}

export const nanoModelsTool = defineInfoTool({
  name: MODELS_TOOL,
  description: [
    `List the NanoGPT image models this plugin supports, or describe one exactly. It answers from a table inside the plugin: no key, permission prompt, file access or network request, and no cost. Use it before choosing a model for ${IMAGEGEN_TOOL} or ${IMAGEEDIT_TOOL}.`,
    "Without model it lists the supported models, filtered by operation, family or query words (searching IDs, names, purposes, tool names, control names and values). With an exact model ID it returns that model's purpose, control values, limits, sources and argument schema; add operation (generate or edit) to get only one tool's entry for an ID both tools use.",
  ].join(" "),
  schema: modelsSchema,
  answer: answerModels,
})
