import type { Plugin } from "@opencode/plugin"
import type { HostGenerateImageInput, HostGenerateImageResult, HostImageModel } from "../../src/credential"
import type { OutputFormat } from "../../src/image-format"
import plugin from "../../src/index"
import type { modelsResultSchema } from "../../src/models"
import { CONTROL_NAMES } from "../../src/nano-gpt-models"
import type { resultSchema } from "../../src/schema"
import type { ToolSchema } from "../../src/types"
import { PNG_BASE64 } from "./fixtures"

// The backends and what is specific to each in these tests. Shared host behavior runs against all of them.
type Backend = "codex" | "openai-api" | "nano-gpt" | "gemini-api"

// One tool call the shared tests make against a backend.
export type Operation = {
  tool: string
  // The provider endpoint the call posts to.
  url: string
  // Valid arguments. A call that edits names `ref.png`, which the shared tests create in the project directory.
  args: Record<string, unknown>
  // Arguments the tool rejects, each with a part of the error message.
  invalid: Array<[string, Record<string, unknown>, string]>
  // Optional arguments a model may fill with null, which must behave like omitted ones.
  nulls: Record<string, null>
  // What the request body holds, and which fields it must not hold, when the optional arguments are null.
  nullBody: Record<string, unknown>
  absentWhenNull: string[]
  // Valid arguments that ask for a transparent background.
  transparentArgs: Record<string, unknown>
  // The provider failure message for an HTTP 500 answering "upstream boom".
  failure: string
  // The message for a provider answer that holds no usable image.
  unusableResponse: string | RegExp
  // The formats the tool saves; it refuses every other type.
  formats: readonly OutputFormat[]
  // For GIF or SVG output: the arguments that ask for it, and what the request body then holds.
  formatRequests: Partial<Record<"gif" | "svg", { args: Record<string, unknown>; sent: Record<string, unknown> }>>
}

// How a provider's successful response carries images.
type ResponseShape = {
  // A response body holding these image entries, in order.
  body: (entries: unknown[]) => unknown
  // One image entry carrying this value as its base64 data.
  entry: (base64: unknown) => unknown
  // An entry the backend refuses as that image's own failure.
  broken: unknown
}

export type Flavour = {
  backend: Backend
  // The header that carries the credential, and its value for a key or token.
  auth: { header: string; value: (secret: string) => string }
  // The header value of the saved credential.
  authorization: string
  response: ResponseShape
  // What an error adds when the image was generated but not saved, for a backend that bills generation.
  chargeNote?: string
  // The permission resource the host is asked for.
  resource: string
  // The credential provider id it reads from the OpenCode credential store.
  provider: string
  // The tools the shared tests call: imagegen, then imageedit.
  operations: [generation: Operation, edit: Operation]
  // The reference data URLs of an editing request body, in order.
  editReferences: (body: Record<string, unknown>) => string[]
  // For a key credential: the variable that overrides the saved key, and the saved key itself.
  key?: { variable: string; saved: string; label: string }
}

// The fake integration store uses keys distinct from ENVIRONMENT_KEY to make the request's source observable.
const SAVED_CHATGPT_ACCESS = "tok"
const SAVED_IMAGES_KEY = "sk-images"
const SAVED_NANO_KEY = "sk-nano"
const SAVED_GEMINI_KEY = "gemini-saved-key"

const bearer = { header: "Authorization", value: (secret: string) => `Bearer ${secret}` }

// Codex, the OpenAI Images API and NanoGPT return base64 in data[].b64_json.
const IMAGES_RESPONSE: ResponseShape = {
  body: (entries) => ({ data: entries }),
  entry: (base64) => ({ b64_json: base64 }),
  broken: null,
}

// A successful response carrying these images, in the flavour's shape.
export function imageResponse(flavour: Flavour, ...images: Uint8Array[]): Response {
  const { body, entry } = flavour.response
  return Response.json(body(images.map((bytes) => entry(Buffer.from(bytes).toString("base64")))))
}

const imagesReferences = (body: Record<string, unknown>) =>
  (body.images as Array<{ image_url: string }> | undefined)?.map((image) => image.image_url) ?? []

// A size both Codex and the OpenAI Images API accept.
export const SHARED_SIZE = "1536x1024"
const GENERATE_ARGS = { prompt: "a cat", out: "cat.png", size: SHARED_SIZE }
const EDIT_ARGS = { ...GENERATE_ARGS, prompt: "make the cat orange", images: ["ref.png"] }

const without = (args: Record<string, unknown>, key: string) =>
  Object.fromEntries(Object.entries(args).filter(([name]) => name !== key))

// What both image tools of Codex and the OpenAI Images API reject, given each tool's valid arguments.
const sharedInvalid = (args: Record<string, unknown>, tool: string): Operation["invalid"] => [
  ["an unsupported background", { ...args, background: "auto" }, "at background"],
  ["a missing prompt", without(args, "prompt"), "at prompt"],
  ["an empty model", { ...args, model: "" }, "at model"],
  ["a non-string quality", { ...args, quality: 3 }, "at quality"],
  ["a missing size", without(args, "size"), "Missing size"],
  ["an unknown argument", { ...args, n: 4 }, `Unsupported argument: n. ${tool} accepts:`],
]

// A generation call that passes references in any form is refused, so it never generates a different image.
const GENERATION_INVALID: Operation["invalid"] = [
  ...sharedInvalid(GENERATE_ARGS, "imagegen"),
  ["reference images", { ...GENERATE_ARGS, images: ["ref.png"] }, "use imageedit"],
  ["an empty reference list", { ...GENERATE_ARGS, images: [] }, "use imageedit"],
  ["a null reference list", { ...GENERATE_ARGS, images: null }, "use imageedit"],
]

const editInvalid = (maxImages: number): Operation["invalid"] => [
  ...sharedInvalid(EDIT_ARGS, "imageedit"),
  ["no reference image", { ...EDIT_ARGS, images: [] }, "needs at least one reference image"],
  ["a missing reference list", without(EDIT_ARGS, "images"), "Missing images"],
  ["a null reference list", { ...EDIT_ARGS, images: null }, "Missing images"],
  ["an empty reference path", { ...EDIT_ARGS, images: [""] }, "at images"],
  [
    "too many references",
    { ...EDIT_ARGS, images: Array(maxImages + 1).fill("ref.png") },
    `takes at most ${maxImages} reference images`,
  ],
]

const NULLS: Record<string, null> = { background: null, model: null, quality: null, preview: null }

function imagesApiOperation(
  tool: string,
  url: string,
  label: string,
  args: Record<string, unknown>,
  invalid: Operation["invalid"],
): Operation {
  return {
    tool,
    url,
    args,
    invalid,
    nulls: NULLS,
    nullBody: { background: "opaque" },
    absentWhenNull: ["preview"],
    transparentArgs: { ...args, background: "transparent" },
    failure: `${label} images request failed: 500 upstream boom`,
    unusableResponse: `no image returned by ${label} images endpoint`,
    formats: ["png", "jpeg", "webp"],
    formatRequests: {},
  }
}

// The OpenAI Images API adds output controls whose combinations are checked before permission or any request. Both
// tools take every output format and its controls, with the same rules.
const OPENAI_NULLS = {
  ...NULLS,
  output_format: null,
  frame_count: null,
  frame_duration_ms: null,
  svg_model: null,
  svg_reasoning_effort: null,
}
const OPENAI_ABSENT_WHEN_NULL = ["frame_count", "frame_duration_ms", "svg", "preview"]
const OPENAI_FORMATS: Pick<Operation, "formats" | "formatRequests"> = {
  formats: ["png", "jpeg", "webp", "gif", "svg"],
  formatRequests: {
    gif: {
      args: { output_format: "gif", frame_count: 4, frame_duration_ms: 150 },
      sent: { output_format: "gif", frame_count: 4, frame_duration_ms: 150 },
    },
    svg: {
      args: { output_format: "svg", svg_model: "author-model" },
      sent: { output_format: "svg", svg: { model: "author-model" } },
    },
  },
}
const openaiFormatInvalid = (args: Record<string, unknown>): Operation["invalid"] => [
  ["an unknown output format", { ...args, output_format: "bmp" }, "at output_format"],
  ["size auto without GIF output", { ...args, size: "auto" }, "auto is accepted only with output_format gif"],
  ["frame_count without GIF output", { ...args, frame_count: 4 }, "at frame_count"],
  ["frame_count above the tool limit", { ...args, output_format: "gif", frame_count: 17 }, "at frame_count"],
  ["a fractional frame_count", { ...args, output_format: "gif", frame_count: 2.5 }, "at frame_count"],
  [
    "frame_duration_ms below the tool limit",
    { ...args, output_format: "gif", frame_duration_ms: 10 },
    "at frame_duration_ms",
  ],
  [
    "frame_duration_ms with SVG output",
    { ...args, output_format: "svg", frame_duration_ms: 100 },
    "at frame_duration_ms",
  ],
  ["svg_model without SVG output", { ...args, output_format: "gif", svg_model: "author" }, "at svg_model"],
  ["an empty svg_model", { ...args, output_format: "svg", svg_model: "" }, "at svg_model"],
  ["a blank svg_model", { ...args, output_format: "svg", svg_model: "  " }, "at svg_model"],
  [
    "svg_reasoning_effort without svg_model",
    { ...args, output_format: "svg", svg_reasoning_effort: "low" },
    "only used with output_format svg and svg_model",
  ],
  [
    "svg_reasoning_effort without SVG output",
    { ...args, output_format: "png", svg_reasoning_effort: "low" },
    "only used with output_format svg and svg_model",
  ],
  [
    "an undocumented svg_reasoning_effort",
    { ...args, output_format: "svg", svg_model: "author", svg_reasoning_effort: "extreme" },
    "at svg_reasoning_effort",
  ],
  ["a transparent JPEG", { ...args, output_format: "jpeg", background: "transparent" }, "at background"],
  ["a transparent GIF", { ...args, output_format: "gif", background: "transparent" }, "at background"],
  ["a transparent SVG", { ...args, output_format: "svg", background: "transparent" }, "at background"],
]
const openaiGeneration: Operation = {
  ...imagesApiOperation("imagegen", "https://api.openai.com/v1/images/generations", "openai-api", GENERATE_ARGS, [
    ...GENERATION_INVALID,
    ...openaiFormatInvalid(GENERATE_ARGS),
  ]),
  nulls: OPENAI_NULLS,
  nullBody: { background: "opaque", output_format: "png" },
  absentWhenNull: OPENAI_ABSENT_WHEN_NULL,
  ...OPENAI_FORMATS,
}

const openaiEdit: Operation = {
  ...imagesApiOperation("imageedit", "https://api.openai.com/v1/images/edits", "openai-api", EDIT_ARGS, [
    ...editInvalid(16),
    ...openaiFormatInvalid(EDIT_ARGS),
    ["a mask with GIF output", { ...EDIT_ARGS, output_format: "gif", mask: "mask.png" }, "GIF output takes no mask"],
  ]),
  nulls: { ...OPENAI_NULLS, mask: null },
  nullBody: { background: "opaque", output_format: "png" },
  absentWhenNull: [...OPENAI_ABSENT_WHEN_NULL, "mask"],
  ...OPENAI_FORMATS,
}

const NANO_URL = "https://api.nano-gpt.com/api/v1/images"
const NANO_ABSENT = [...CONTROL_NAMES, "preview"]
const NANO_NULLS = Object.fromEntries(NANO_ABSENT.map((name) => [name, null]))
const NANO_UNUSABLE = "returned a response this plugin cannot use"
const nanoReferences = (body: Record<string, unknown>) => (body.input_references as string[] | undefined) ?? []

export const NANO_GENERATE_ARGS = { model: "nano-banana-pro", prompt: "a cat", out: "cat.png" }
export const NANO_EDIT_ARGS = {
  model: "nano-banana-pro-edit",
  prompt: "make the cat orange",
  out: "cat.png",
  images: ["ref.png"],
}

// The Gemini API returns images as inlineData parts of the first candidate, after any thought or tool parts.
export const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:generateContent"
const GEMINI_RESPONSE: ResponseShape = {
  body: (parts) => ({ candidates: [{ content: { role: "model", parts }, finishReason: "STOP", index: 0 }] }),
  entry: (base64) => ({ inlineData: { mimeType: "image/png", data: base64 } }),
  broken: { inlineData: { mimeType: "image/png" } },
}
type InlinePart = { inlineData?: { mimeType: string; data: string }; imageMetadata?: { referenceType: string } }
const geminiReferences = (body: Record<string, unknown>) =>
  ((body.contents as Array<{ parts: InlinePart[] }>)[0].parts ?? []).flatMap(({ inlineData, imageMetadata }) =>
    inlineData && imageMetadata?.referenceType !== "MASK"
      ? [`data:${inlineData.mimeType};base64,${inlineData.data}`]
      : [],
  )
const GEMINI_GENERATE_ARGS = { prompt: "a cat", out: "cat.png" }
const GEMINI_EDIT_ARGS = { prompt: "make the cat orange", out: "cat.png", images: ["ref.png"] }
const GEMINI_NULLS = {
  model: null,
  aspect_ratio: null,
  resolution: null,
  background: null,
  output_format: null,
  thinking_level: null,
  grounding: null,
  preview: null,
}
const GEMINI_ABSENT = [
  "preview",
  "tools",
  "generationConfig.imageConfig",
  "generationConfig.responseFormat",
  "generationConfig.thinkingConfig",
]
const GEMINI_UNUSABLE = /Gemini API returned (no image|a response this plugin cannot use)/
const GEMINI_FORMATS: Pick<Operation, "formats" | "formatRequests"> = {
  formats: ["png", "jpeg", "svg"],
  formatRequests: {
    svg: { args: { output_format: "svg" }, sent: { generationConfig: { imageConfig: { task: "SVG_LAYERING" } } } },
  },
}
const geminiOperation = (tool: string, args: Record<string, unknown>, invalid: Operation["invalid"]): Operation => ({
  tool,
  url: GEMINI_URL,
  args,
  invalid,
  nulls: tool === "imageedit" ? { ...GEMINI_NULLS, mask: null, task: null } : GEMINI_NULLS,
  nullBody: { generationConfig: { responseModalities: ["IMAGE"] } },
  absentWhenNull: GEMINI_ABSENT,
  transparentArgs: { ...args, background: "transparent" },
  failure: "Gemini API request failed (HTTP 500): upstream boom.",
  unusableResponse: GEMINI_UNUSABLE,
  ...GEMINI_FORMATS,
})

export const FLAVOURS: Flavour[] = [
  {
    backend: "codex",
    auth: bearer,
    authorization: `Bearer ${SAVED_CHATGPT_ACCESS}`,
    response: IMAGES_RESPONSE,
    resource: "codex",
    provider: "openai",
    operations: [
      imagesApiOperation(
        "imagegen",
        "https://chatgpt.com/backend-api/codex/images/generations",
        "codex",
        GENERATE_ARGS,
        GENERATION_INVALID,
      ),
      imagesApiOperation(
        "imageedit",
        "https://chatgpt.com/backend-api/codex/images/edits",
        "codex",
        EDIT_ARGS,
        editInvalid(5),
      ),
    ],
    editReferences: imagesReferences,
  },
  {
    backend: "openai-api",
    auth: bearer,
    authorization: `Bearer ${SAVED_IMAGES_KEY}`,
    response: IMAGES_RESPONSE,
    resource: "openai-api",
    provider: "openai-images",
    operations: [openaiGeneration, openaiEdit],
    editReferences: imagesReferences,
    key: { variable: "OC_MULTI_IMAGEGEN_OPENAI_API_KEY", saved: SAVED_IMAGES_KEY, label: "OpenAI Images API" },
  },
  {
    backend: "nano-gpt",
    auth: bearer,
    authorization: `Bearer ${SAVED_NANO_KEY}`,
    response: IMAGES_RESPONSE,
    chargeNote: "NanoGPT may already have charged for this generation.",
    resource: "nano-gpt",
    provider: "nano-gpt-images",
    operations: [
      {
        tool: "imagegen",
        url: NANO_URL,
        args: NANO_GENERATE_ARGS,
        invalid: [
          ["a control the model does not take", { ...NANO_GENERATE_ARGS, quality: "high" }, "at quality"],
          ["an unknown model", { ...NANO_GENERATE_ARGS, model: "nano-banana" }, "at model"],
          ["an edit model", { ...NANO_GENERATE_ARGS, model: "nano-banana-pro-edit" }, "is for imageedit, not imagegen"],
          ["a missing model", { prompt: "a cat", out: "cat.png" }, "Missing model"],
          ["a missing prompt", { model: "nano-banana-pro", out: "cat.png" }, "at prompt"],
          ["reference images", { ...NANO_GENERATE_ARGS, images: ["ref.png"] }, "use imageedit"],
          ["an unknown argument", { ...NANO_GENERATE_ARGS, n: 4 }, "Unsupported argument: n"],
        ],
        nulls: NANO_NULLS,
        nullBody: { model: "nano-banana-pro", n: 1 },
        absentWhenNull: NANO_ABSENT,
        transparentArgs: {
          ...NANO_GENERATE_ARGS,
          model: "openai/gpt-image-2.5/flare/text-to-image",
          background: "transparent",
        },
        failure: "NanoGPT imagegen (nano-banana-pro) request failed: HTTP 500: upstream boom.",
        unusableResponse: NANO_UNUSABLE,
        formats: ["png", "jpeg", "webp"],
        formatRequests: {},
      },
      {
        tool: "imageedit",
        url: NANO_URL,
        args: NANO_EDIT_ARGS,
        invalid: [
          ["no reference image", { ...NANO_EDIT_ARGS, images: [] }, "needs at least one reference image"],
          ["a missing reference list", { model: "nano-banana-pro-edit", prompt: "p", out: "cat.png" }, "at images"],
          ["a generation model", { ...NANO_EDIT_ARGS, model: "nano-banana-pro" }, "is for imagegen, not imageedit"],
          ["too many references for the model", { ...NANO_EDIT_ARGS, images: Array(11).fill("ref.png") }, "at most 10"],
          ["a control the model does not take", { ...NANO_EDIT_ARGS, seed: 1 }, "at seed"],
          ["an unknown argument", { ...NANO_EDIT_ARGS, n: 4 }, "Unsupported argument: n"],
        ],
        nulls: NANO_NULLS,
        nullBody: { model: "nano-banana-pro-edit", n: 1 },
        absentWhenNull: NANO_ABSENT,
        transparentArgs: { ...NANO_EDIT_ARGS, model: "openai/gpt-image-2.5/flare/edit", background: "transparent" },
        failure: "NanoGPT imageedit (nano-banana-pro-edit) request failed: HTTP 500: upstream boom.",
        unusableResponse: NANO_UNUSABLE,
        formats: ["png", "jpeg", "webp"],
        formatRequests: {},
      },
    ],
    editReferences: nanoReferences,
    key: { variable: "OC_MULTI_IMAGEGEN_NANOGPT_API_KEY", saved: SAVED_NANO_KEY, label: "NanoGPT API" },
  },
  {
    backend: "gemini-api",
    auth: { header: "x-goog-api-key", value: (secret) => secret },
    authorization: SAVED_GEMINI_KEY,
    response: GEMINI_RESPONSE,
    chargeNote: "Google may already have billed this generation.",
    resource: "gemini-api",
    provider: "gemini-images",
    operations: [
      geminiOperation("imagegen", GEMINI_GENERATE_ARGS, [
        ["a missing prompt", { out: "cat.png" }, "at prompt"],
        ["reference images", { ...GEMINI_GENERATE_ARGS, images: ["ref.png"] }, "use imageedit"],
        ["an unknown argument", { ...GEMINI_GENERATE_ARGS, n: 4 }, "Unsupported argument: n"],
      ]),
      geminiOperation("imageedit", GEMINI_EDIT_ARGS, [
        ["no reference image", { ...GEMINI_EDIT_ARGS, images: [] }, "needs at least one reference image"],
        ["a missing reference list", { prompt: "p", out: "cat.png" }, "Missing images"],
        ["too many references", { ...GEMINI_EDIT_ARGS, images: Array(15).fill("ref.png") }, "at most 14"],
        ["an unknown argument", { ...GEMINI_EDIT_ARGS, n: 4 }, "Unsupported argument: n"],
      ]),
    ],
    editReferences: geminiReferences,
    key: { variable: "OC_MULTI_IMAGEGEN_GEMINI_API_KEY", saved: SAVED_GEMINI_KEY, label: "Google Gemini API" },
  },
]

// The image API key as the environment variable carries it, distinct from every saved key.
export const ENVIRONMENT_KEY = "sk-from-environment"

// The file parts an OpenCode 2 result attaches next to its text.
export type FilePart = { type: "file"; uri: string; mime: string; name?: string }
export type V2Content = string | Array<{ type: "text"; text: string } | FilePart>

const SESSION_ID = "ses_test"

type ImageResult = {
  output: ReturnType<typeof resultSchema.parse>
  content: V2Content
  metadata: { out: string; versioned: boolean }
}
type ModelResult = { output: ReturnType<typeof modelsResultSchema.parse>; content: string }

// The tool definition OpenCode 2 receives from the adapter, as far as the tests inspect it.
export type RegisteredTool = {
  name: string
  description: string
  options: Record<string, unknown>
  input: ToolSchema
  output: typeof resultSchema | typeof modelsResultSchema
  execute: (input: unknown, context: ReturnType<typeof v2ToolContext>) => Promise<ImageResult | ModelResult>
}

type SkillEditor = {
  get: (id: string) => Record<string, unknown> | undefined
  add: (skill: Record<string, unknown>) => void
}

export type V2Options = {
  // Directory returned for any session; override per call with sessionDirectories.
  directory?: string
  sessionDirectories?: Record<string, string>
  // The backend variable of the process, if pinned.
  backend?: Backend | "opencode"
  // Plugin options as the host passes them: backend or backends.
  pluginOptions?: unknown
  // The image models ctx.model.list reports, or how it answers, and how ctx.experimental.generate.image answers. False
  // models a host without either.
  imageModels?: HostImageModel[] | (() => Promise<HostImageModel[]>)
  // Simulate a catalog that answers after cancellation.
  modelListIgnoresSignal?: true
  onPermission?: (action: string) => void
  generateImage?: (input: HostGenerateImageInput) => Promise<HostGenerateImageResult>
  hostImageApi?: false
  // The OpenAI integration's connection and credential. Another integration is only present when `integrations`
  // names it.
  connection?: unknown
  credential?: unknown
  // Connections and credentials by integration id, in addition to the defaults below.
  integrations?: Record<string, { connection?: unknown; credential?: unknown }>
  activeError?: Error
  resolveError?: Error
  // Skills the host already holds, keyed by id, such as one the user installed.
  existingSkills?: Record<string, unknown>
  // False models a host that never delivers the skill transform, for example because skills are unavailable.
  skills?: boolean
}

export const CHATGPT_BROWSER_CREDENTIAL = {
  type: "oauth",
  methodID: "chatgpt-browser",
  refresh: "refresh",
  access: SAVED_CHATGPT_ACCESS,
  expires: Number.MAX_SAFE_INTEGER,
}

type RequestOptions = { signal?: AbortSignal }

// Like the host's API methods, a call with an aborted signal rejects before it starts, and an abort during the call
// rejects it with the signal's reason.
function hostRequest<T>(signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
  if (!signal) return run()
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener("abort", onAbort, { once: true })
    run()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort))
  })
}

export function createV2Context(options: V2Options = {}) {
  const calls = {
    assert: [] as Array<Record<string, unknown>>,
    sessionGet: [] as Array<{ sessionID: string }>,
    active: [] as string[],
    resolve: [] as unknown[],
    modelList: [] as unknown[],
    generateImage: [] as HostGenerateImageInput[],
    // The request options of each call to the methods above that take them, in call order.
    requestOptions: {
      sessionGet: [] as Array<RequestOptions | undefined>,
      modelList: [] as Array<RequestOptions | undefined>,
      generateImage: [] as Array<RequestOptions | undefined>,
    },
  }
  // Like the host, each integration has its own connection and credential; an unknown integration has none.
  const store: Record<string, { connection?: unknown; credential?: unknown }> = {
    openai: {
      connection: "connection" in options ? options.connection : { type: "credential", id: "cred_1", method: "oauth" },
      credential: "credential" in options ? options.credential : CHATGPT_BROWSER_CREDENTIAL,
    },
    "openai-images": {
      connection: { type: "credential", id: "cred_2", method: "key" },
      credential: { type: "key", key: SAVED_IMAGES_KEY },
    },
    "nano-gpt-images": {
      connection: { type: "credential", id: "cred_3", method: "key" },
      credential: { type: "key", key: SAVED_NANO_KEY },
    },
    "gemini-images": {
      connection: { type: "credential", id: "cred_4", method: "key" },
      credential: { type: "key", key: SAVED_GEMINI_KEY },
    },
    ...options.integrations,
  }
  const integrations = new Map<string, { name: string }>()
  const integrationMethods: Array<{ integrationID: string; method: { type: string; names?: string[] } }> = []
  const registered: RegisteredTool[] = []
  const namespaces: Array<{ name: string; description: string }> = []
  const skills = new Map<string, Record<string, unknown>>(Object.entries(options.existingSkills ?? {}) as never)
  const skillCallbacks: Array<(editor: SkillEditor) => void> = []
  // Like the host, adding an id that is already held is an error.
  const skillEditor: SkillEditor = {
    get: (id) => skills.get(id),
    add: (skill) => {
      if (skills.has(skill.id as string)) throw new Error(`Skill ${skill.id} already exists`)
      skills.set(skill.id as string, skill)
    },
  }
  let denial: Error | undefined
  let webfetchDenial: Error | undefined
  const context = {
    // A directory the adapter must not use: sessions carry their own location.
    location: { directory: "/plugin-load-directory" },
    options: "pluginOptions" in options ? options.pluginOptions : {},
    tool: {
      transform: async (
        callback: (editor: {
          add: (tool: RegisteredTool) => void
          namespace: (namespace: { name: string; description: string }) => void
        }) => void,
      ) => {
        callback({ add: (tool) => registered.push(tool), namespace: (namespace) => namespaces.push(namespace) })
        return { dispose: async () => {} }
      },
    },
    skill: {
      transform: async (callback: (editor: SkillEditor) => void) => {
        skillCallbacks.push(callback)
        if (options.skills !== false) callback(skillEditor)
        return { dispose: async () => {} }
      },
    },
    ...(options.hostImageApi === false
      ? {}
      : {
          experimental: {
            generate: {
              image: (input: HostGenerateImageInput, requestOptions?: RequestOptions) => {
                calls.generateImage.push(input)
                calls.requestOptions.generateImage.push(requestOptions)
                return hostRequest(requestOptions?.signal, async () =>
                  options.generateImage
                    ? options.generateImage(input)
                    : { images: [{ type: "image", data: PNG_BASE64, mime: "image/png" }] },
                )
              },
            },
          },
          model: {
            list: (input: unknown, requestOptions?: RequestOptions) => {
              calls.modelList.push(input)
              calls.requestOptions.modelList.push(requestOptions)
              const { imageModels = [] } = options
              return hostRequest(options.modelListIgnoresSignal ? undefined : requestOptions?.signal, async () => ({
                location: {},
                data: typeof imageModels === "function" ? await imageModels() : imageModels,
              }))
            },
          },
        }),
    permission: {
      assert: async (input: Record<string, unknown> & { action: string }) => {
        calls.assert.push(input)
        options.onPermission?.(input.action)
        if (input.action === "webfetch" && webfetchDenial) throw webfetchDenial
        if (denial) throw denial
      },
    },
    session: {
      get: (input: { sessionID: string }, requestOptions?: RequestOptions) => {
        calls.sessionGet.push(input)
        calls.requestOptions.sessionGet.push(requestOptions)
        return hostRequest(requestOptions?.signal, async () => ({
          location: { directory: options.sessionDirectories?.[input.sessionID] ?? options.directory },
        }))
      },
    },
    integration: {
      // Like the host, updating an integration that does not exist yet creates it.
      transform: async (
        callback: (editor: {
          update: (id: string, update: (integration: { name: string }) => void) => void
          method: { update: (input: unknown) => void }
        }) => void,
      ) => {
        callback({
          update: (id, update) => {
            const integration = integrations.get(id) ?? { name: id }
            update(integration)
            integrations.set(id, integration)
          },
          method: { update: (input) => integrationMethods.push(input as (typeof integrationMethods)[number]) },
        })
        return { dispose: async () => {} }
      },
      connection: {
        // Answers with the saved connection only. The plugin resolves an environment key by name and never discovers it
        // here, because the host lists a saved credential before an environment connection.
        active: async (integrationID: string) => {
          calls.active.push(integrationID)
          if (options.activeError) throw options.activeError
          return store[integrationID]?.connection
        },
        resolve: async (connection: unknown) => {
          calls.resolve.push(connection)
          if (options.resolveError) throw options.resolveError
          // A connection a test placed in the store answers with the credential it was given.
          const entry = Object.values(store).find((candidate) => candidate.connection === connection)
          const environment = connection as { type?: string; name?: string }
          if (!entry && environment.type === "env") {
            const key = process.env[environment.name ?? ""]
            return key ? { type: "key", key } : undefined
          }
          if (!entry) throw new Error("the fake host does not know this connection")
          return entry.credential
        },
      },
    },
  }
  return {
    context: context as unknown as Plugin.Context,
    calls,
    registered,
    namespaces,
    integrations,
    integrationMethods,
    skills,
    // Runs every skill callback again against the skills the host already holds.
    replaySkills: () => {
      for (const callback of skillCallbacks) callback(skillEditor)
    },
    denyPermission: (error: Error) => {
      denial = error
    },
    denyWebfetch: (error: Error) => {
      webfetchDenial = error
    },
  }
}

// The text of an OpenCode 2 result: the content itself, or its text part when a file is attached.
export function v2Text(content: V2Content): string {
  if (typeof content === "string") return content
  const text = content.find((part) => part.type === "text")
  if (!text) throw new Error("the result has no text part")
  return text.text
}

function v2ToolContext(signal: AbortSignal, sessionID = SESSION_ID) {
  return { sessionID, agent: "build", messageID: "msg_test", id: "call_test", signal, progress: async () => {} }
}

export async function loadV2Tool(options: V2Options = {}) {
  if (options.backend) process.env.OC_MULTI_IMAGEGEN_BACKEND = options.backend
  const fake = createV2Context(options)
  await plugin.setup(fake.context)
  const toolNamed = (name: string) => {
    const found = fake.registered.find((candidate) => candidate.name === name)
    if (!found) throw new Error(`${name} is not registered`)
    return found
  }
  function run(rawArgs: unknown, signal?: AbortSignal, sessionID?: string): Promise<ImageResult>
  function run(
    rawArgs: unknown,
    signal: AbortSignal | undefined,
    sessionID: string | undefined,
    name: string,
  ): Promise<ImageResult | ModelResult>
  function run(rawArgs: unknown, signal = new AbortController().signal, sessionID?: string, name = "imagegen") {
    return toolNamed(name).execute(rawArgs, v2ToolContext(signal, sessionID))
  }
  return {
    ...fake,
    // Every backend registers imagegen.
    tool: toolNamed("imagegen"),
    toolNamed,
    run,
    async models(args: unknown, signal?: AbortSignal) {
      const tool = toolNamed("imagegen_models")
      const result = await run(tool.input.parse(args), signal, undefined, tool.name)
      const output = tool.output.parse(result.output)
      if (!("providers" in output)) throw new Error("Expected a provider catalog")
      return { output, text: v2Text(result.content) }
    },
  }
}

export async function v2Harness(directory: string, flavour: Flavour, toolName = "imagegen") {
  const loaded = await loadV2Tool({ directory, backend: flavour.backend })
  return {
    permissionRequests: loaded.calls.assert,
    webfetchUrls: () =>
      loaded.calls.assert
        .filter((request) => request.action === "webfetch")
        .flatMap((request) => request.resources as string[]),
    denyPermission: loaded.denyPermission,
    denyWebfetch: loaded.denyWebfetch,
    async execute(rawArgs: unknown, signal?: AbortSignal) {
      const result = await loaded.run(rawArgs, signal, undefined, toolName)
      const saved = "out" in result.output ? result.output : undefined
      return { message: v2Text(result.content), out: saved?.out, versioned: saved?.versioned }
    },
  }
}
