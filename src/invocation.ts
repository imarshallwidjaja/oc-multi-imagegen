import { type Catalog, type ConnectionStatus, catalogResult, modelResult } from "./models"
import type { Route } from "./shared"
import type { Backend, ProviderAccess } from "./types"

// Only discovery reads connection metadata. Only an image call needs the session directory.
export type HostCapabilities = {
  signal: AbortSignal
  connectionStatus: (backend: Backend) => Promise<ConnectionStatus>
  providerAccess: (backend: Backend) => ProviderAccess
  resolveDirectory: () => Promise<string>
}

async function discover(routes: Route[], all: boolean, host: HostCapabilities) {
  const providers: Catalog[] = []
  for (const { backend, tool } of routes) {
    host.signal.throwIfAborted()
    const status = await host.connectionStatus(backend).catch(() => "unknown" as const)
    host.signal.throwIfAborted()
    const base = { provider: backend.id, summary: backend.summary, status }
    if (tool.kind === "info") {
      const { models, guidance, defaultModel } = tool.run({})
      providers.push({ ...base, source: "local", models, guidance, ...(defaultModel ? { defaultModel } : {}) })
      continue
    }
    if (tool.kind !== "lookup") throw new Error("Discovery requires a model tool.")
    if (!all || !["unchecked", "saved", "environment"].includes(status)) {
      providers.push({
        ...base,
        source: all ? "skipped" : "unchecked",
        models: [],
        guidance: all ? "Live lookup skipped. Check the connection." : "Live list requires permission.",
      })
      continue
    }
    const answer = await tool.run({}, host.providerAccess(backend), true)
    if (!answer) {
      providers.push({
        ...base,
        source: "failed",
        models: [],
        guidance: "Live lookup failed. No model access verified.",
      })
      continue
    }
    const { content: _, ...catalog } = answer
    providers.push({ ...base, ...catalog, source: "live", status: "listed" })
  }
  host.signal.throwIfAborted()
  return catalogResult(providers, all)
}

export async function invokeTool(
  routes: Route[],
  route: Route | undefined,
  args: Record<string, unknown>,
  host: HostCapabilities,
) {
  host.signal.throwIfAborted()
  if (!route) return discover(routes, args.all === true, host)
  const { tool, backend } = route
  if (tool.kind === "image")
    return tool.run(args, { ...host.providerAccess(backend), resolveDirectory: host.resolveDirectory })
  const answer = tool.kind === "info" ? tool.run(args) : await tool.run(args, host.providerAccess(backend))
  if (!answer) throw new Error("Missing provider lookup result.")
  const narrowed = Object.values(args).some((value) => value != null)
  return modelResult(backend, answer, tool.kind === "info", routes.length === 1, narrowed)
}
