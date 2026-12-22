import { codexBackend } from "./codex"
import { geminiApiBackend } from "./gemini-api"
import { nanoGptBackend } from "./nano-gpt"
import { openaiApiBackend } from "./openai-api"
import { opencodeBackend } from "./opencode"
import type { Backend } from "./types"

// Each load exposes only the selected backends' tools, arguments and limits.
const BACKENDS: readonly Backend[] = [codexBackend, openaiApiBackend, nanoGptBackend, geminiApiBackend, opencodeBackend]
const ids = BACKENDS.map((backend) => backend.id)
const CHOICES = `${ids.slice(0, -1).join(", ")} or ${ids.at(-1)}`
const BACKEND_VARIABLE = "OC_MULTI_IMAGEGEN_BACKEND"

const findBackend = (id: unknown) => BACKENDS.find((candidate) => candidate.id === id)

// Read once, when the plugin loads. The error never repeats the variable's value.
function backendFromVariable(): Backend[] | undefined {
  const value = process.env[BACKEND_VARIABLE]
  if (value === undefined) return undefined
  const backend = findBackend(value)
  if (!backend) {
    throw new Error(
      `${BACKEND_VARIABLE} is ${value === "" ? "empty" : "not a known backend"}. Use ${CHOICES}, or unset it to allow all providers.`,
    )
  }
  return [backend]
}

const OPTION_KEYS = ["backend", "backends", "disabledProviders"]
const usage = `Use "backend": "<id>" or "backends": ["<id>", ...] to restrict providers, or "disabledProviders" to exclude them. IDs: ${CHOICES}.`

function providerList(key: "backends" | "disabledProviders", value: unknown): Backend[] {
  if (!Array.isArray(value) || (key === "backends" && !value.length)) {
    const expected = key === "backends" ? "a non-empty list" : "a list"
    throw new Error(`The oc-multi-imagegen "${key}" option must be ${expected}. ${usage}`)
  }
  const selected: Backend[] = []
  for (const [index, id] of value.entries()) {
    const found = findBackend(id)
    if (!found) throw new Error(`${key}[${index}] in the oc-multi-imagegen options is not a known backend. ${usage}`)
    if (selected.includes(found)) {
      throw new Error(`The oc-multi-imagegen "${key}" option lists ${found.id} more than once.`)
    }
    selected.push(found)
  }
  return selected
}

// Validates OpenCode 2's plugin options. Errors name option keys and positions, never a value the operator wrote,
// so a secret placed in the wrong field does not reach a log.
export function selectBackends(options: unknown) {
  if (options != null && (typeof options !== "object" || Array.isArray(options))) {
    throw new Error(`oc-multi-imagegen plugin options must be an object. ${usage}`)
  }
  const record = (options ?? {}) as Record<string, unknown>
  const unknown = Object.keys(record).filter((key) => !OPTION_KEYS.includes(key))
  if (unknown.length) {
    throw new Error(`oc-multi-imagegen does not take the plugin option ${unknown.join(", ")}. ${usage}`)
  }
  const { backend, backends, disabledProviders = [] } = record
  if (backend !== undefined && backends !== undefined) {
    throw new Error(`oc-multi-imagegen takes "backend" or "backends", not both. ${usage}`)
  }
  let selected: Backend[] | undefined
  if (backend !== undefined) {
    const found = findBackend(backend)
    if (!found) {
      const reason = typeof backend !== "string" ? "not a string" : backend === "" ? "empty" : "not a known backend"
      throw new Error(`The oc-multi-imagegen "backend" option is ${reason}. ${usage}`)
    }
    selected = [found]
  } else if (backends !== undefined) {
    selected = providerList("backends", backends)
  }
  if (selected && Object.hasOwn(process.env, BACKEND_VARIABLE)) {
    throw new Error(
      `oc-multi-imagegen is configured twice: ${BACKEND_VARIABLE} is set and the plugin options select backends. Configure one or the other.`,
    )
  }
  selected ??= backendFromVariable()
  const disabled = providerList("disabledProviders", disabledProviders)
  const enabled = (selected ?? BACKENDS).filter((backend) => !disabled.includes(backend))
  if (!enabled.length) throw new Error("oc-multi-imagegen: disabledProviders leaves no image providers enabled.")
  return { backends: enabled, explicit: selected !== undefined }
}
