import type { z } from "zod"
import { acceptCredential, type CredentialFor, type CredentialSpec } from "./credential"
import type { OutputFormat } from "./image-format"
import { type MaskEntry, readReferenceImages } from "./input-image"
import type { ModelAnswer } from "./models"
import { saveGeneratedImages } from "./output-image"
import type { ProviderImages } from "./provider-images"
import { IMAGEEDIT_TOOL, IMAGEGEN_TOOL, parseArgs, TOOL_OF } from "./schema"
import { SKILL_NAME } from "./skill"
import type { ImageTool, InfoTool, LookupTool, ReferenceRules, ToolSchema } from "./types"

// Keep the complete contract in the description and arguments even when the agent cannot load the skill.
export type ToolDescription = {
  // Who runs the request, for example "the OpenAI Images API".
  subject: string
  // The model discovery step, for a backend with a model tool.
  discovery?: string
  // The credential the tool needs and who receives the prompt and references.
  requires: string
  // The backend's most important rule beyond routing and credentials.
  critical?: string
  // Further guidance, after the lead.
  details: string[]
}

// `what` replaces "one raster image" (or "one new raster image" for an edit) for a backend that can also return other
// formats.
export type GenerationDescription = ToolDescription & { what?: string }

export const RASTER_MEDIUM =
  "Raster output suits photos, illustrations, textures and concepts; build icons, logos, charts and anything that must scale or stay editable as SVG or code."
const SKILL_SENTENCE = `Load the ${SKILL_NAME} skill first if available and permitted.`
const RESULT_PATH =
  "Each call requests one image and saves every valid result. Use the returned out path for reads or edits. For multiple files, outputs lists all paths, primary first. A partial failure lists retained paths; do not repeat the call."
const GENERATIVE_EDIT = "Unmentioned areas can change; pixel-exact edits need an image editor."

const assemble = (parts: Array<string | undefined>) => parts.filter(Boolean).join(" ")

export function describeGenerationTool({
  subject,
  what = "one raster image",
  discovery,
  requires,
  critical,
  details,
}: GenerationDescription): string {
  return assemble([
    `Generate ${what} from a text prompt via ${subject}; to edit or combine images, use ${IMAGEEDIT_TOOL}.`,
    SKILL_SENTENCE,
    discovery,
    requires,
    critical,
    RESULT_PATH,
    ...details,
  ])
}

export function describeEditTool({
  subject,
  what = "one new raster image",
  discovery,
  requires,
  critical,
  details,
}: GenerationDescription): string {
  return assemble([
    `Edit or combine images into ${what} via ${subject}; for text only, use ${IMAGEGEN_TOOL}.`,
    SKILL_SENTENCE,
    discovery,
    requires,
    GENERATIVE_EDIT,
    critical,
    RESULT_PATH,
    ...details,
  ])
}

// `preview` and `background` are read by the shared flow when a tool defines them.
type GenerationSchema = ToolSchema & z.ZodType<{ out: string; preview?: boolean | null; background?: string | null }>
type EditSchema = ToolSchema & z.ZodType<{ out: string; images: string[] }>

// What a backend declares for one image tool. `schema` validates the complete input and `out` is the destination. The
// operation names the tool: generate is imagegen, edit is imageedit.
type ImageToolBase<S extends GenerationSchema, C extends CredentialSpec> = {
  description: string
  schema: S
  // The backend's credential; the flow checks the resolved one against it before any reference is read.
  credential: C
  // Provider-specific permission, after backend access and before any reference is read.
  authorize?: (credential: CredentialFor<C>, args: z.output<S>, signal: AbortSignal) => Promise<void>
  // The formats the tool saves, the same list its `out` argument describes. Other provider types are refused.
  outputFormats: readonly OutputFormat[]
  // Text appended to the result message for this call, for example to separate requested from verified settings.
  resultNote?: (args: z.output<S>, report?: string) => string | undefined
  // Appended to the error when the image was generated but could not be saved, for providers that bill generation.
  saveFailureNote?: string
}

// A tool that creates an image from text alone; it reads no reference image.
export type GenerationToolSpec<S extends GenerationSchema, C extends CredentialSpec> = ImageToolBase<S, C> & {
  operation: "generate"
  request: (credential: CredentialFor<C>, args: z.output<S>, signal: AbortSignal) => Promise<ProviderImages>
}

// A tool that changes or combines the images its required `images` argument names, read in order as data URLs.
export type EditToolSpec<S extends EditSchema, C extends CredentialSpec> = ImageToolBase<S, C> & {
  operation: "edit"
  // What each reference of this call must satisfy, checked when the files are read.
  referenceRules: (args: z.output<S>) => ReferenceRules
  // For a tool with an inpainting mask: the call's mask entry, if any, its kind and what the file must satisfy. The
  // flow loads it like a reference and checks its kind's pixel rule (an alpha mask has an alpha channel, a binary mask
  // has no transparency) and the pixel size of the first image.
  mask?: (args: z.output<S>) => MaskEntry | undefined
  // Sends one request with the references, and the mask data URL when the call has one.
  request: (
    credential: CredentialFor<C>,
    args: z.output<S>,
    references: string[],
    signal: AbortSignal,
    mask?: string,
  ) => Promise<ProviderImages>
}

// Parse and validate before the host is consulted, and authorize before any credential, reference image, or
// provider request is touched. The credential is checked before any reference is read. The signal is checked before
// starting and before saving; a request that is already in flight is cancelled through fetch. Nothing is retried, and
// a failing backend is not replaced by another.
export function defineImageTool<S extends GenerationSchema, C extends CredentialSpec>(
  spec: GenerationToolSpec<S, C>,
): ImageTool
export function defineImageTool<S extends EditSchema, C extends CredentialSpec>(spec: EditToolSpec<S, C>): ImageTool
export function defineImageTool(
  spec: GenerationToolSpec<EditSchema, CredentialSpec> | EditToolSpec<EditSchema, CredentialSpec>,
): ImageTool {
  const name = TOOL_OF[spec.operation]
  return {
    kind: "image",
    name,
    description: spec.description,
    schema: spec.schema,
    async run(rawArgs, host) {
      const args = parseArgs(spec.schema, rawArgs)
      host.signal.throwIfAborted()
      await host.authorize(name, { ...args })
      const directory = await host.resolveDirectory()
      const credential = acceptCredential(spec.credential, await host.resolveCredential())
      host.signal.throwIfAborted()
      if (spec.authorize) {
        await spec.authorize(credential, args, host.signal)
        host.signal.throwIfAborted()
      }
      let result: ProviderImages
      if (spec.operation === "edit") {
        const source = { directory, authorizeFetch: host.authorizeFetch, signal: host.signal }
        const { references, mask } = await readReferenceImages(
          args.images,
          source,
          spec.referenceRules(args),
          spec.mask?.(args),
        )
        host.signal.throwIfAborted()
        result = await spec.request(credential, args, references, host.signal, mask)
      } else {
        result = await spec.request(credential, args, host.signal)
      }
      host.signal.throwIfAborted()
      const saved = await saveGeneratedImages(args.out, directory, result, spec.outputFormats, {
        signal: host.signal,
        preview: args.preview === true,
        expectTransparent: args.background === "transparent",
        saveFailureNote: spec.saveFailureNote,
      })
      const note = spec.resultNote?.(args, result.report)
      return note ? { ...saved, message: `${saved.message} ${note}` } : saved
    },
  }
}

export type LookupToolSpec<S extends ToolSchema, C extends CredentialSpec> = {
  name: string
  description: string
  schema: S
  credential: C
  lookup: (credential: CredentialFor<C>, args: z.output<S>, signal: AbortSignal) => Promise<ModelAnswer>
}

// Parse and validate before the host is consulted, and authorize before the credential or the provider is touched.
// A lookup needs no session directory and touches no file. The signal is checked before starting and after the
// answer arrives; a request in flight is cancelled through fetch. Nothing is retried.
export function defineLookupTool<S extends ToolSchema, C extends CredentialSpec>(
  spec: LookupToolSpec<S, C>,
): LookupTool {
  return {
    kind: "lookup",
    name: spec.name,
    description: spec.description,
    schema: spec.schema,
    async run(rawArgs, host, aggregate) {
      const args = parseArgs(spec.schema, rawArgs)
      host.signal.throwIfAborted()
      await host.authorize(spec.name, { ...args })
      host.signal.throwIfAborted()
      try {
        const credential = acceptCredential(spec.credential, await host.resolveCredential())
        host.signal.throwIfAborted()
        const answer = await spec.lookup(credential, args, host.signal)
        host.signal.throwIfAborted()
        return answer
      } catch (error) {
        host.signal.throwIfAborted()
        if (!aggregate) throw error
        // A cross-provider result must not include a credential error or a provider's response body.
        return undefined
      }
    },
  }
}

export type InfoToolSpec<S extends ToolSchema> = {
  name: string
  description: string
  schema: S
  answer: (args: z.output<S>) => ModelAnswer
}

// An information tool parses its arguments and answers from data in this package.
export function defineInfoTool<S extends ToolSchema>(spec: InfoToolSpec<S>): InfoTool {
  return {
    kind: "info",
    name: spec.name,
    description: spec.description,
    schema: spec.schema,
    run: (rawArgs) => spec.answer(parseArgs(spec.schema, rawArgs)),
  }
}
