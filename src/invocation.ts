import type { BackendTool, ProviderAccess, SavedImages } from "./types"

// What a host adapter can supply for one call. Each is asked for only when the tool needs it: an information tool
// uses neither, and a lookup needs no session directory.
export type HostCapabilities = {
  providerAccess: () => ProviderAccess
  resolveDirectory: () => Promise<string>
}

export async function invokeTool(
  tool: BackendTool,
  rawArgs: unknown,
  host: HostCapabilities,
): Promise<string | SavedImages> {
  switch (tool.kind) {
    case "info":
      return tool.run(rawArgs)
    case "lookup":
      return tool.run(rawArgs, host.providerAccess())
    case "image":
      return tool.run(rawArgs, { ...host.providerAccess(), resolveDirectory: host.resolveDirectory })
  }
}
