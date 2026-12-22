import type { z } from "zod"
import type { CredentialSpec, ImageCredential } from "./credential"
import type { ModelAnswer } from "./models"

// What a tool's reference images must satisfy, checked when the files are read and before the request is sent.
// `maxBytes` bounds the file itself; `maxDataUrlLength` bounds its base64 data URL.
export type ReferenceRules = { mimeTypes?: readonly string[]; maxDataUrlLength?: number; maxBytes?: number }

// Provider schemas retain all refinements when exposed through a shared tool.
export type ToolSchema = z.ZodObject<Record<string, z.ZodType>, z.core.$ZodObjectConfig>

// What a host adapter supplies for a call that reaches the provider. The shared flows invoke these in order:
// authorize, then resolveCredential (an image call resolves its directory between the two).
export type ProviderAccess = {
  signal: AbortSignal
  // Asks the host to allow the whole operation of the tool named `action`. Rejects when the host denies it.
  authorize: (action: string, args: Record<string, unknown>) => Promise<void>
  // Returns the credential the active backend declares. The shared flows check it before using it.
  resolveCredential: () => Promise<ImageCredential>
  // Asks the host to allow fetching one reference image URL, as its web fetch permission. Rejects when denied.
  authorizeFetch: (url: string) => Promise<void>
}

// What a host adapter supplies for one image call: provider access and the session directory that relative paths
// resolve against.
export type ImageToolHost = ProviderAccess & { resolveDirectory: () => Promise<string> }

// Image bytes to attach inline to a tool result, for a host that can show them.
export type ImagePreview = { mime: string; bytes: Uint8Array }

export type SavedOutput = { out: string; versioned: boolean }
// The first file is primary. Only its bytes can be attached as a preview.
export type SavedImages = { outputs: SavedOutput[]; message: string; preview?: ImagePreview }

// A tool that calls the provider once and saves native images in the formats it declares. `run` parses the
// raw arguments with `schema` itself, because hosts can call execute without validating them first.
export type ImageTool = {
  kind: "image"
  name: string
  description: string
  schema: ToolSchema
  run: (rawArgs: unknown, host: ImageToolHost) => Promise<SavedImages>
}

// A tool that asks the provider for information with the backend's credential, after the host allows it. It reads
// and writes no files and needs no session directory. Only an aggregate lookup can report a partial catalog.
export type LookupTool = {
  kind: "lookup"
  name: string
  description: string
  schema: ToolSchema
  run: (rawArgs: unknown, host: ProviderAccess, aggregate?: boolean) => Promise<ModelAnswer | undefined>
}

// A tool that answers from data in this package. It needs no permission, credential, file or provider access.
export type InfoTool = {
  kind: "info"
  name: string
  description: string
  schema: ToolSchema
  run: (rawArgs: unknown) => ModelAnswer
}

export type BackendTool = ImageTool | LookupTool | InfoTool

// A backend owns its tools, request formats, limits and credential.
export type Backend = {
  id: string
  // One clause naming the provider and what sets it apart, for OpenCode 2's Code Mode namespace descriptions.
  summary: string
  credential: CredentialSpec
  tools: readonly BackendTool[]
}
