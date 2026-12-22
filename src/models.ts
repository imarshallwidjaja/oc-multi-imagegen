import { z } from "zod"
import { IMAGEEDIT_TOOL, IMAGEGEN_TOOL, MODELS_TOOL, type Operation, TOOL_OF } from "./schema"
import type { Backend, ToolSchema } from "./types"

const model = z.object({
  id: z.string(),
  name: z.string().optional(),
  family: z.string().optional(),
  purpose: z.string().optional(),
  operations: z
    .array(z.enum(["generate", "edit"]))
    .describe("Plugin operations. A listing cannot prove account access or provider support."),
  controls: z.array(z.string()).optional(),
  variants: z.array(z.string()).optional(),
  created: z.number().optional(),
  ownedBy: z.string().optional(),
  shutdownDate: z.string().optional(),
})

const detail = z.object({
  tool: z.enum([IMAGEGEN_TOOL, IMAGEEDIT_TOOL]),
  type: z.literal("object"),
  additionalProperties: z.literal(false),
  required: z.array(z.string()),
  properties: z
    .record(z.string(), z.record(z.string(), z.unknown()))
    .describe("JSON Schema fields. Read descriptions for defaults and combinations."),
  example: z
    .record(z.string(), z.unknown())
    .describe("Example arguments for this tool. Replace the prompt, paths and references."),
  notes: z.string().optional(),
})

const statusText = {
  missing: "missing connection",
  needs_auth: "needs_auth (sign in again)",
  incompatible: "incompatible connection",
  provisional: "provisional OAuth (Codex browser or device code required)",
  environment: "environment override (unverified)",
  saved: "saved key (unverified)",
  unchecked: "unchecked (catalog requires permission)",
  unavailable: "unavailable (host image APIs missing)",
  unknown: "connection metadata unavailable",
  local_only: "local information only",
  listed: "catalog listed",
}
export type ConnectionStatus = Exclude<keyof typeof statusText, "listed" | "local_only">

// For a provider whose image tools take svg_model: the preferred SVG author IDs found in the provider's own model list.
const svgAuthor = z
  .object({
    recommended: z
      .string()
      .nullable()
      .describe(
        "The first preferred SVG author ID the provider lists, to pass as svg_model; null when none is listed.",
      ),
    alternatives: z.array(z.string()).describe("The other preferred SVG author IDs the provider lists, in order."),
    guidance: z.string().describe("When to set svg_model, and what to do when no preferred author is listed."),
  })
  .describe("SVG author choice for svg_model. A listed ID is not proof that it can author SVG for this account.")

const provider = z.object({
  provider: z.string().describe("Pass this plugin provider ID to imagegen or imageedit."),
  summary: z.string(),
  status: z
    .enum(Object.keys(statusText) as (keyof typeof statusText)[])
    .describe("Connection metadata, local_only for offline details, or listed after a live lookup."),
  source: z.enum(["local", "live", "unchecked", "skipped", "failed"]),
  guidance: z.string(),
  defaultModel: z.string().optional(),
  models: z.array(model),
  details: z.array(detail).optional().describe("Tool inputs for an exact model lookup or Codex defaults."),
  svgAuthor: svgAuthor.optional(),
})

export const modelsResultSchema = z.object({
  providers: z.array(provider),
  next: z.string(),
})

export type Model = z.infer<typeof model>
export type ModelDetail = z.infer<typeof detail>
export type Catalog = z.infer<typeof provider>
export type SvgAuthor = z.infer<typeof svgAuthor>
export type ModelAnswer = Pick<Catalog, "models" | "guidance" | "defaultModel" | "details" | "svgAuthor"> & {
  content: string
}

// The text form of svgAuthor, shared by a provider lookup and the index.
export function describeSvgAuthor({ recommended, alternatives, guidance }: SvgAuthor): string {
  const choice = recommended
    ? `recommended ${recommended}${alternatives.length ? `; alternatives in order: ${alternatives.join(", ")}` : ""}`
    : "no preferred author listed"
  return `SVG author (svg_model): ${choice}. ${guidance}`
}

// Use the actual tool fields, including enum, range, description and optionality. Provider modules narrow
// these for a particular model when their runtime checks impose additional constraints.
export function toolDetail(operation: Operation, schema: ToolSchema, args: Record<string, unknown>): ModelDetail {
  const { properties, required } = z.toJSONSchema(schema, { io: "input" })
  return {
    tool: TOOL_OF[operation],
    type: "object",
    additionalProperties: false,
    required: required ?? [],
    properties: properties as ModelDetail["properties"],
    example:
      operation === "generate"
        ? { ...args, prompt: "A fox in a teal coat", out: "fox.png" }
        : { ...args, prompt: "Change the coat in Image 1 to red", images: ["fox.png"], out: "red.png" },
  }
}

const detailsHint = `Call ${MODELS_TOOL} with provider and exact model for each tool's required fields, optional controls and examples. For a provider without a catalog, pass only provider.`

// A search of every ID a connection lists, such as an openai-api query, can return IDs with empty operations.
const noOperationsHint = `Models listed with empty operations advertise no ${IMAGEGEN_TOOL} or ${IMAGEEDIT_TOOL} operation, and an exact lookup adds no arguments for them. Where this provider's ${IMAGEGEN_TOOL} accepts svg_model, such an ID can be named as svg_model; the listing does not show that the model supports SVG authoring.`

// A lookup returned no model with an operation. Repeating the same lookup would return the same answer.
function noOperationsNext(provider: string, listed: boolean, narrowed: boolean) {
  const unfiltered = `call ${MODELS_TOOL}({ provider: "${provider}" }) without model or filters to list its image models.`
  if (listed) return narrowed ? `${noOperationsHint} To choose an image model, ${unfiltered}` : noOperationsHint
  return narrowed
    ? `No model matched this lookup. To choose an image model, ${unfiltered}`
    : "This provider listed no image model. Enable an image model or check the account's model access, or choose another provider; repeating this lookup returns the same list."
}

// `narrowed` is true when the lookup named a model or filter, so an unfiltered list can still offer other models.
export function modelResult(backend: Backend, answer: ModelAnswer, local: boolean, single: boolean, narrowed: boolean) {
  const { content, details, ...data } = answer
  const provider = backend.id
  const catalog: Catalog = {
    provider,
    summary: backend.summary,
    ...data,
    source: local ? "local" : "live",
    status: local ? "local_only" : "listed",
  }
  if (!details) {
    const operable = data.models.some((m) => m.operations.length > 0)
    const unadvertised = data.models.some((m) => m.operations.length === 0)
    const next = !operable
      ? noOperationsNext(provider, unadvertised, narrowed)
      : unadvertised
        ? `${detailsHint} ${noOperationsHint}`
        : detailsHint
    return { content, output: { providers: [catalog], next } }
  }
  catalog.details = details.map((entry) => ({
    ...entry,
    required: single ? entry.required : ["provider", ...entry.required],
    properties: { provider: { const: provider }, ...entry.properties },
    example: { provider, ...entry.example },
  }))
  const schemas =
    catalog.details.length === 1 ? catalog.details[0] : Object.fromEntries(catalog.details.map((d) => [d.tool, d]))
  return {
    content: `${content}\nArguments${details.length > 1 ? " by tool" : ""} (JSON Schema with examples; fields outside required are optional):\n${JSON.stringify(schemas)}`,
    output: {
      providers: [catalog],
      next: "Use details[].example with the named tool. Replace example paths and prompts. Check guidance and field descriptions before calling.",
    },
  }
}

const emptySource: Record<Catalog["source"], string> = {
  live: "the live list was empty; enable an image model or check the account's model access.",
  skipped: "no live lookup ran; check the connection status and whether the host image APIs are available.",
  failed:
    "the catalog was unavailable; this does not show that the provider has no models, so do not repeat the lookup unchanged.",
  unchecked: "the live list requires permission.",
  local: "the local information lists no model.",
}

// With no ID anywhere, an exact lookup has nothing to check; each provider's source says what to do instead.
function noModelsHint(providers: Catalog[]) {
  const states = providers.map(({ provider, source }) => `${provider} (${source}): ${emptySource[source]}`)
  return `No provider returned a model ID. Check each provider's source and status: ${states.join(" ")}`
}

export function catalogResult(providers: Catalog[], all: boolean) {
  const next = !all
    ? `Use ${MODELS_TOOL}({ all: true }) to include live catalogs with permission. ${detailsHint}`
    : providers.some((p) => p.models.length > 0)
      ? detailsHint
      : noModelsHint(providers)
  const lines = [next, "Connection metadata does not verify model access, quota or cost."]
  for (const entry of providers) {
    const { provider, models, source, status } = entry
    lines.push(`${provider}: ${statusText[status]}. ${entry.summary}. ${MODELS_TOOL}({ provider: "${provider}" })`)
    lines.push(`${source} (${models.length}): ${entry.guidance}`)
    if (entry.svgAuthor) lines.push(describeSvgAuthor(entry.svgAuthor))
    for (const m of models.slice(0, 50)) {
      const variants = m.variants?.length ? `; variants: ${m.variants.join(", ")}` : ""
      const controls = m.controls?.length ? `; ${m.controls.join(", ")}` : ""
      lines.push(
        `- ${m.id}: ${m.operations.join(", ")}${variants}${controls}${all && m.purpose ? `. ${m.purpose}` : ""}`,
      )
    }
    if (models.length > 50)
      lines.push(`${models.length - 50} more. Narrow with provider and query or filter the full list in Code Mode.`)
  }
  return { content: lines.join("\n"), output: { providers, next } }
}
