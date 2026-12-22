import * as path from "node:path"
import type { Plugin } from "@opencode/plugin"
import { selectBackends } from "./backend"
import type { CredentialSpec, ImageCredential } from "./credential"
import { invokeTool } from "./invocation"
import { type ConnectionStatus, modelsResultSchema } from "./models"
import { IMAGEEDIT_TOOL, IMAGEGEN_TOOL, MODELS_TOOL, resultSchema } from "./schema"
import { sharedTool } from "./shared"
import { loadPackagedSkill, SKILL_NAME } from "./skill"
import type { Backend, ProviderAccess } from "./types"

// The OpenAI integration methods whose OAuth credential the Codex images endpoint accepts.
const CHATGPT_METHOD_IDS = new Set(["chatgpt-browser", "chatgpt-headless"])
const TOKEN_SHARING_METHOD_ID = "chatgpt-token-sharing"
const SIGN_IN_HINT = "Sign in to the OpenAI integration with the Codex browser or Codex device code method."

type Integration = Plugin.Context["integration"]
// The credentials the integration store holds; a host credential is the host itself.
type StoredSpec = Exclude<CredentialSpec, { type: "host" }>
const wrongCredential = (spec: StoredSpec) =>
  spec.type === "oauth"
    ? `The active OpenAI connection is not a ChatGPT sign-in; an API key is not sufficient. ${SIGN_IN_HINT}`
    : `The active ${spec.label} connection is not an API key. Add an API key to the ${spec.provider} integration.`

// The credential is resolved on every call so a refreshed or switched account takes effect without reloading the
// plugin. Resolution failures propagate unchanged, and no other credential source is consulted.
async function resolveActiveCredential(integration: Integration, spec: StoredSpec) {
  const name = spec.type === "oauth" ? "OpenAI" : spec.label
  const hint =
    spec.type === "oauth"
      ? SIGN_IN_HINT
      : `Set ${spec.environmentVariable} in the environment of the OpenCode process, or add an API key to the ${spec.provider} integration.`
  const connection = await integration.connection.active(spec.provider)
  if (!connection) {
    throw new Error(`No ${name} connection is active. ${hint}`)
  }
  if (connection.type !== "credential" || connection.method !== spec.type) throw new Error(wrongCredential(spec))
  const credential = await integration.connection.resolve(connection)
  if (!credential) {
    throw new Error(`The active ${name} connection has no usable credential. ${hint}`)
  }
  return credential
}

async function resolveChatGptAuth(integration: Integration, spec: StoredSpec): Promise<ImageCredential> {
  const credential = await resolveActiveCredential(integration, spec)
  if (credential.type !== "oauth") throw new Error(wrongCredential(spec))
  if (credential.methodID === TOKEN_SHARING_METHOD_ID) {
    throw new Error(`ChatGPT token-sharing sign-in cannot call the Codex image backend. ${SIGN_IN_HINT}`)
  }
  if (!CHATGPT_METHOD_IDS.has(credential.methodID)) {
    throw new Error(`Unsupported OpenAI sign-in method "${credential.methodID}". ${SIGN_IN_HINT}`)
  }
  const accountId = credential.metadata?.accountID
  return {
    type: "oauth",
    access: credential.access,
    ...(typeof accountId === "string" ? { accountId } : {}),
  }
}

// The host lists a saved credential before an environment connection, so `active` would return the saved key even
// when the variable is set. A present variable is therefore resolved directly as an environment connection, which
// makes the host read the value; the plugin only checks that the variable exists. Without it, the saved key applies.
// A present but empty variable resolves to nothing and fails without consulting the saved key.
async function resolveApiKey(
  integration: Integration,
  spec: Extract<StoredSpec, { type: "key" }>,
): Promise<ImageCredential> {
  const name = spec.environmentVariable
  let credential: Awaited<ReturnType<Integration["connection"]["resolve"]>>
  if (!Object.hasOwn(process.env, name)) {
    credential = await resolveActiveCredential(integration, spec)
  } else {
    credential = await integration.connection.resolve({ type: "env", name })
    if (!credential) {
      throw new Error(
        `${name} is set but empty. Set it to a key for the ${spec.label}, or unset it to use the key saved in OpenCode.`,
      )
    }
  }
  if (credential.type !== "key") throw new Error(wrongCredential(spec))
  return { type: "key", key: credential.key }
}

type SkillEditor = Parameters<Parameters<Plugin.Context["skill"]["transform"]>[0]>[0]
type ToolEditor = Parameters<Parameters<Plugin.Context["tool"]["transform"]>[0]>[0]
type ToolCallContext = Parameters<Parameters<ToolEditor["add"]>[0]["execute"]>[1]

const NAMESPACE = "image"

function describeNamespace(backends: readonly Backend[]): string {
  const via =
    backends.length === 1
      ? `via ${backends[0].summary}`
      : `with an explicit provider: ${backends.map((backend) => `${backend.id}: ${backend.summary}`).join("; ")}. Check connections with ${MODELS_TOOL}({})`
  return [
    `Generate and edit images ${via}.`,
    `Use ${MODELS_TOOL}({all:true}) for the model index with permission, then look up one provider and model for tool inputs and examples.`,
    "Each call requests one image, saves every valid result locally (extra files get -1, -2; collisions get a -vN suffix), and reports each path, format, dimensions and alpha. Run independent calls in parallel.",
    `Load the ${SKILL_NAME} skill first if available and permitted.`,
  ].join(" ")
}

const hasHostImageApi = (ctx: Plugin.Context) =>
  typeof ctx.experimental?.generate?.image === "function" && typeof ctx.model?.list === "function"

function assertHostImageApi(ctx: Plugin.Context, id: string): void {
  if (!hasHostImageApi(ctx)) {
    throw new Error(
      `The "${id}" backend requires an OpenCode 2 host with ctx.experimental.generate.image and ctx.model.list.`,
    )
  }
}

// ConnectionInfo has a method kind but no OAuth method ID. Only a permitted image call can verify Codex.
async function connectionStatus(ctx: Plugin.Context, spec: CredentialSpec): Promise<ConnectionStatus> {
  if (spec.type === "host") return hasHostImageApi(ctx) ? "unchecked" : "unavailable"
  if (spec.type === "key" && Object.hasOwn(process.env, spec.environmentVariable)) return "environment"
  const connection = await ctx.integration.connection.active(spec.provider)
  if (!connection) return "missing"
  if (connection.status?.status === "needs_auth") return "needs_auth"
  if (connection.type !== "credential" || connection.method !== spec.type) return "incompatible"
  return spec.type === "oauth" ? "provisional" : "saved"
}

function providerAccess(ctx: Plugin.Context, backend: Backend, context: ToolCallContext): ProviderAccess {
  const { sessionID, agent, messageID, id, signal } = context
  const assert = (action: string, resource: string, metadata: Record<string, unknown>, save = [resource]) =>
    ctx.permission.assert({
      sessionID,
      agent,
      action,
      resources: [resource],
      save,
      metadata,
      source: { type: "tool", messageID, id },
    })
  return {
    signal,
    authorize: (action, args) => assert(action, backend.id, args),
    authorizeFetch: (url) => {
      // A wildcard in a saved origin could grant access to unrelated hosts.
      const origin = new URL(url).origin
      return assert("webfetch", url, { url }, origin.includes("*") ? [] : [origin, `${origin}/*`])
    },
    async resolveCredential(): Promise<ImageCredential> {
      const spec = backend.credential
      switch (spec.type) {
        case "oauth":
          return resolveChatGptAuth(ctx.integration, spec)
        case "key":
          return resolveApiKey(ctx.integration, spec)
        case "host":
          assertHostImageApi(ctx, backend.id)
          return {
            type: "host",
            authorizeModel: (model) => assert("generate_image", model, { model }),
            generateImage: (input, signal) => ctx.experimental.generate.image(input, { signal }),
            listImageModels: async (signal) => (await ctx.model.list({ types: ["image"] }, { signal })).data,
          }
      }
    },
  }
}

export const setup: Plugin.Plugin["setup"] = async (ctx) => {
  const { backends, explicit } = selectBackends(ctx.options)
  const hostBackend = backends.find((backend) => backend.credential.type === "host")
  if (explicit && hostBackend) assertHostImageApi(ctx, hostBackend.id)
  const skill = await loadPackagedSkill()
  // The host replays this callback on every skill reload, so it must not add a second copy, and an existing
  // skill with the same id is left alone.
  await ctx.skill.transform((editor: SkillEditor) => {
    if (editor.get(skill.name)) return
    // The host brands ids and absolute paths; the loader returns plain strings.
    editor.add({
      id: skill.name,
      name: skill.name,
      description: skill.description,
      autoinvoke: true,
      path: skill.path,
      content: skill.content,
    } as Parameters<SkillEditor["add"]>[0])
  })
  // A key credential is an integration owned by this plugin, with a key method for saving one and an env method
  // for the variable that overrides it. The OpenAI integration is the host's.
  for (const { credential: spec } of backends) {
    if (spec.type !== "key") continue
    await ctx.integration.transform((editor) => {
      editor.update(spec.provider, (integration) => {
        integration.name = spec.label
      })
      editor.method.update({ integrationID: spec.provider, method: { type: "key" } })
      editor.method.update({ integrationID: spec.provider, method: { type: "env", names: [spec.environmentVariable] } })
    })
  }
  await ctx.tool.transform((editor) => {
    editor.namespace({ name: NAMESPACE, description: describeNamespace(backends) })
    for (const name of [IMAGEGEN_TOOL, IMAGEEDIT_TOOL, MODELS_TOOL]) {
      const { description, input, select, routes } = sharedTool(name, backends)
      editor.add({
        name,
        description,
        input,
        output: name === MODELS_TOOL ? modelsResultSchema : resultSchema,
        options: { namespace: NAMESPACE, permission: name, codemode: true },
        async execute(raw, context) {
          const { route, args } = select(raw)
          const result = await invokeTool(routes, route, args, {
            signal: context.signal,
            connectionStatus: (backend) => connectionStatus(ctx, backend.credential),
            providerAccess: (backend) => providerAccess(ctx, backend, context),
            // A session can run in a different directory than the one that loaded the plugin.
            resolveDirectory: async () =>
              (await ctx.session.get({ sessionID: context.sessionID }, { signal: context.signal })).location.directory,
          })
          if ("content" in result) return result
          const { outputs, message } = result
          const metadata = outputs[0]
          const output = { ...metadata, message, ...(outputs.length > 1 ? { outputs } : {}) }
          if (!result.preview) return { output, content: message, metadata }
          const { mime, bytes } = result.preview
          return {
            output,
            content: [
              { type: "text" as const, text: message },
              {
                type: "file" as const,
                uri: `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`,
                mime,
                name: path.basename(metadata.out),
              },
            ],
            metadata,
          }
        },
      })
    }
  })
}
