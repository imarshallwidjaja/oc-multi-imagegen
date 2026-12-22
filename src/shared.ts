import { z } from "zod"
import { describeEditTool, describeGenerationTool } from "./imagegen"
import { GENERATION_MOVED_ARGUMENTS, IMAGEGEN_TOOL, MODELS_TOOL, parseArgs, strictArgs } from "./schema"
import type { Backend, BackendTool } from "./types"

export type Route = { backend: Backend; tool: BackendTool }

// OpenCode presents one object signature. A field can have different limits and meanings on each provider.
// Keep the field alternatives visible and require only fields present and required on every route.
function sharedFields(routes: Route[]) {
  const fields = new Map<string, { id: string; field: z.ZodType }[]>()
  for (const { backend, tool } of routes) {
    for (const [key, field] of Object.entries(tool.schema.shape)) {
      const entries = fields.get(key) ?? []
      entries.push({ id: backend.id, field })
      fields.set(key, entries)
    }
  }
  const shape: Record<string, z.ZodType> = {}
  for (const [key, entries] of fields) {
    const variants = entries.map(({ field }) => field)
    const common =
      entries.length === routes.length && variants.every((field) => field.description === variants[0].description)
    const description = common
      ? variants[0].description
      : entries.map(({ id, field }) => `${id}: ${field.description}`).join(" ")
    // The destination and preview have the same type on all providers. The allowed output formats differ.
    const schema = variants.length === 1 || key === "out" || key === "preview" ? variants[0] : z.union(variants)
    shape[key] = (entries.length === routes.length ? schema : schema.optional()).describe(description ?? key)
  }
  return shape
}

function describeShared(name: string, routes: Route[]) {
  if (name === MODELS_TOOL) {
    return [
      ...(routes.length > 1
        ? ["Call with {} for connection metadata and local models only. Supply provider for filters."]
        : []),
      "Use {all:true} alone for the full index, with separate permission for each live catalog. In Code Mode filter providers[].models by id and operations. For providers with a catalog, pass provider and exact model for details[] with tool parameters, limits and examples.",
      ...routes.map(({ backend, tool }) => `${backend.id}: ${tool.description}`),
    ].join(" ")
  }
  const describe = name === IMAGEGEN_TOOL ? describeGenerationTool : describeEditTool
  return describe({
    subject: "the selected provider",
    what: "one image",
    discovery: `Set provider explicitly. Check ${MODELS_TOOL}({}) for connections. Before choosing a model, call ${MODELS_TOOL} with the same provider.`,
    requires: "Prompts and references go to that provider and can consume quota or credit. Use only its controls.",
    critical: "Never switch providers or models on failure or repeat a rejected call unchanged.",
    details: routes.map(({ backend }) => `${backend.id}: ${backend.summary}.`),
  })
}

export function sharedTool(name: string, backends: Backend[]) {
  const lookup = name === MODELS_TOOL
  const routes = backends.map((backend) => {
    const tool = backend.tools.find((tool) => tool.name === name)
    if (!tool) throw new Error(`Missing ${name} for ${backend.id}.`)
    return { backend, tool }
  })
  const single = routes.length === 1
  const selector = z.enum(backends.map(({ id }) => id))
  const provider = (single || lookup ? selector.optional() : selector).describe(
    single
      ? `Only ${backends[0].id} is enabled.`
      : "Plugin provider ID. Use the same provider for model lookup and image calls.",
  )
  const description = single && !lookup ? routes[0].tool.description : describeShared(name, routes)

  // Validate the selector independently for direct execution. Pass every other argument to the provider's
  // own strict parser, including unknown arguments, so a direct call gets the same errors as a pinned tool.
  const selection = z.object({
    provider,
    ...(lookup
      ? { all: z.literal(true).optional().describe("Use alone to include permitted live catalogs and local models.") }
      : {}),
  })
  function routeFor(id: string | undefined, args: Record<string, unknown>) {
    if (lookup && args.all === true) {
      if (id !== undefined || Object.keys(args).length !== 1) return "Use all: true alone."
      return undefined
    }
    const route = single ? routes[0] : routes.find(({ backend }) => backend.id === id)
    if (!route && Object.keys(args).length) return "Specify provider to filter image models."
    return route
  }
  function select(raw: unknown) {
    const { provider } = parseArgs(selection, raw)
    const { provider: _, ...args } = raw as Record<string, unknown>
    const route = routeFor(provider, args)
    if (typeof route === "string") throw new Error(route)
    return { route, args }
  }

  const input =
    single && !lookup
      ? routes[0].tool.schema.safeExtend({ provider })
      : strictArgs(
          name,
          { ...selection.shape, ...sharedFields(routes) },
          name === IMAGEGEN_TOOL ? GENERATION_MOVED_ARGUMENTS : {},
        ).superRefine(({ provider, ...args }, ctx) => {
          const route = routeFor(provider, args)
          if (!route) return
          if (typeof route === "string") return ctx.addIssue({ code: "custom", message: route })
          const result = route.tool.schema.safeParse(args)
          if (!result.success) {
            for (const { path, message } of result.error.issues) ctx.addIssue({ code: "custom", path, message })
          }
        })
  return { input, description, select, routes }
}
