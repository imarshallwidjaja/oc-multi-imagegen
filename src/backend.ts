import { codexBackend } from "./codex"
import { nanoGptBackend } from "./nano-gpt"
import { openaiApiBackend } from "./openai-api"
import { opencodeBackend } from "./opencode"
import type { Backend } from "./types"

// Each load exposes only the selected backends' tools, arguments and limits.
const BACKENDS: readonly Backend[] = [codexBackend, openaiApiBackend, nanoGptBackend, opencodeBackend]
const DEFAULT_BACKEND = codexBackend
const ids = BACKENDS.map((backend) => backend.id)
const CHOICES = `${ids.slice(0, -1).join(", ")} or ${ids.at(-1)}`
const BACKEND_VARIABLE = "OC_MULTI_IMAGEGEN_BACKEND"

const findBackend = (id: unknown) => BACKENDS.find((candidate) => candidate.id === id)

// Read once, when the plugin loads. The error never repeats the variable's value.
function backendFromVariable(): Backend {
  const value = process.env[BACKEND_VARIABLE]
  if (value === undefined) return DEFAULT_BACKEND
  const backend = findBackend(value)
  if (!backend) {
    throw new Error(
      `${BACKEND_VARIABLE} is ${value === "" ? "empty" : "not a known backend"}. Use ${CHOICES}, or unset it to use ${DEFAULT_BACKEND.id}.`,
    )
  }
  return backend
}

const OPTION_KEYS = ["backend", "backends"]

// Validates OpenCode 2's plugin options. Errors name option keys and positions, never a value the operator wrote,
// so a secret placed in the wrong field does not reach a log.
function backendsFromOptions(options: unknown): Backend[] | undefined {
  if (options == null) return undefined
  const usage = `Use "backend": "<id>" or "backends": ["<id>", ...] with ${CHOICES}.`
  if (typeof options !== "object" || Array.isArray(options)) {
    throw new Error(`oc-multi-imagegen plugin options must be an object. ${usage}`)
  }
  const record = options as Record<string, unknown>
  const unknown = Object.keys(record).filter((key) => !OPTION_KEYS.includes(key))
  if (unknown.length) {
    throw new Error(`oc-multi-imagegen does not take the plugin option ${unknown.join(", ")}. ${usage}`)
  }
  const { backend, backends } = record
  if (backend !== undefined && backends !== undefined) {
    throw new Error(`oc-multi-imagegen takes "backend" or "backends", not both. ${usage}`)
  }
  if (backend !== undefined) {
    const found = findBackend(backend)
    if (!found) {
      const reason = typeof backend !== "string" ? "not a string" : backend === "" ? "empty" : "not a known backend"
      throw new Error(`The oc-multi-imagegen "backend" option is ${reason}. ${usage}`)
    }
    return [found]
  }
  if (backends === undefined) return undefined
  if (!Array.isArray(backends) || backends.length === 0) {
    throw new Error(`The oc-multi-imagegen "backends" option must be a non-empty list. ${usage}`)
  }
  const selected: Backend[] = []
  for (const [index, id] of backends.entries()) {
    const found = findBackend(id)
    if (!found) throw new Error(`backends[${index}] in the oc-multi-imagegen options is not a known backend. ${usage}`)
    if (selected.includes(found)) {
      throw new Error(`The oc-multi-imagegen "backends" option lists ${found.id} more than once.`)
    }
    selected.push(found)
  }
  return selected
}

// The backends of an OpenCode 2 load, in order. Options and the variable are exclusive: when both select, the load
// fails, so neither is silently ignored and a project's plugin options cannot override a deployment's variable.
export function selectBackends(options: unknown): Backend[] {
  const fromOptions = backendsFromOptions(options)
  if (fromOptions && Object.hasOwn(process.env, BACKEND_VARIABLE)) {
    throw new Error(
      `oc-multi-imagegen is configured twice: ${BACKEND_VARIABLE} is set and the plugin options select backends. Configure one or the other.`,
    )
  }
  return fromOptions ?? [backendFromVariable()]
}
