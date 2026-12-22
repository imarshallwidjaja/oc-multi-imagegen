import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { z } from "zod"
import { selectBackends } from "../../src/backend"
import { MAX_PREVIEW_BYTES } from "../../src/output-image"
import { loadPackagedSkill, SKILL_FILE } from "../../src/skill"
import { isolateEnvironment, JPEG_BUFFER, PNG_BASE64, PNG_BUFFER, SVG_BUFFER, WEBP_BUFFER } from "./fixtures"
import {
  CHATGPT_BROWSER_CREDENTIAL,
  ENVIRONMENT_KEY,
  FLAVOURS,
  type Flavour,
  loadV2Tool,
  SHARED_SIZE,
  v2ToolContext,
} from "./hosts"

isolateEnvironment()
const originalFetch = globalThis.fetch
let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "v2-"))
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  await rm(dir, { recursive: true, force: true })
})

function stubFetch() {
  const fetchMock = mock(
    async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ data: [{ b64_json: PNG_BASE64 }] })),
  )
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

const args = { prompt: "a cat", out: "cat.png", size: SHARED_SIZE } as const

describe("OpenCode 2 tool registration", () => {
  test("declares the input schema the model sees", async () => {
    const { tool } = await loadV2Tool({ directory: dir })

    const schema = z.toJSONSchema(tool.input, { target: "draft-2020-12", io: "input" }) as {
      required: string[]
      properties: Record<string, { enum?: string[]; description?: string }>
    }

    expect(Object.keys(schema.properties)).toEqual([
      "prompt",
      "out",
      "size",
      "background",
      "model",
      "quality",
      "preview",
    ])
    for (const property of Object.values(schema.properties)) {
      expect(property.description).toEqual(expect.stringMatching(/\S/))
    }
    expect(schema.required).toEqual(["prompt", "out", "size"])
    expect(schema.properties.size.enum).toEqual([
      "1254x1254",
      "1536x1024",
      "1024x1536",
      "1448x1086",
      "1086x1448",
      "1672x941",
      "941x1672",
    ])
  })

  test("declares the structured output schema", async () => {
    const { tool } = await loadV2Tool({ directory: dir })

    const schema = z.toJSONSchema(tool.output, { target: "draft-2020-12", io: "output" }) as {
      required: string[]
      properties: Record<string, { type: string }>
    }

    expect(schema.required).toEqual(["out", "versioned", "message"])
    expect(schema.properties.out.type).toBe("string")
    expect(schema.properties.versioned.type).toBe("boolean")
    expect(schema.properties.message.type).toBe("string")
    expect(schema.properties.outputs?.type).toBe("array")
  })

  test("the host-validated input keeps null optional arguments", async () => {
    const { tool } = await loadV2Tool({ directory: dir })

    const result = await tool.input["~standard"].validate({ ...args, background: null, model: null })

    expect(result).toEqual({ value: { ...args, background: null, model: null } })
  })

  // OpenCode 2 validates the input with the tool's schema before execute, so an argument the schema dropped would
  // never reach the tool: imagegen must refuse references there, in any form, instead of generating without them.
  test.each(FLAVOURS)(
    "the host-validated $backend imagegen input refuses references and unknown arguments",
    async (flavour) => {
      const { tool } = await loadV2Tool({ directory: dir, backend: flavour.backend })
      const base = flavour.operations[0].args

      for (const images of [["ref.png"], [], null]) {
        const result = (await tool.input["~standard"].validate({ ...base, images })) as {
          issues?: Array<{ message: string }>
        }
        expect(result.issues?.[0].message).toContain("use imageedit")
      }
      const unknown = (await tool.input["~standard"].validate({ ...base, n: 2 })) as { issues?: unknown[] }
      expect(unknown.issues).toHaveLength(1)
    },
  )
})

describe("OpenCode 2 backend selection", () => {
  test.each(FLAVOURS)("registers exactly the tools the $backend backend declares", async (flavour) => {
    const declared = selectBackends({ backend: flavour.backend })[0].tools

    const { registered } = await loadV2Tool({ directory: dir, backend: flavour.backend })
    expect(registered.map((tool) => tool.name)).toEqual(declared.map((tool) => tool.name))
    for (const [index, tool] of registered.entries()) {
      expect(tool.description).toBe(declared[index].description)
      expect(tool.input).toBe(declared[index].schema)
      // The namespace makes the Code Mode path tools.image.<name>; the permission override keeps the bare tool name as
      // the permission action, so existing rules for imagegen and imageedit still apply.
      expect(tool.options).toEqual({ namespace: "image", permission: tool.name, codemode: true })
      expect("output" in tool).toBe(declared[index].kind === "image")
    }
  })

  test("describes the image namespace with the active backend, saving behavior and the skill", async () => {
    const { namespaces } = await loadV2Tool({ directory: dir, backend: "openai-api" })

    expect(namespaces).toEqual([{ name: "image", description: expect.any(String) }])
    const [{ description }] = namespaces
    for (const cue of [
      "OpenAI Images API (pixel sizes, transparency, GIF/SVG, live models)",
      "-vN suffix",
      "format, dimensions and alpha",
      "in parallel",
      "oc-multi-imagegen skill",
    ]) {
      expect(description).toContain(cue)
    }
  })

  test("registers each of several backends in its own described namespace, in the order the options give", async () => {
    const { namespaces, registered } = await loadV2Tool({
      directory: dir,
      pluginOptions: { backends: ["openai-api", "codex"] },
    })

    expect(namespaces.map((namespace) => namespace.name)).toEqual(["image", "image.openai_api", "image.codex"])
    expect(namespaces[0].description).toContain("image.openai_api (OpenAI Images API")
    expect(namespaces[0].description).toContain("image.codex (Codex (ChatGPT sign-in, 7 size presets))")
    expect(namespaces[2].description).toBe("Codex (ChatGPT sign-in, 7 size presets)")
    expect(registered.map((tool) => [tool.options.namespace, tool.name, tool.options.permission])).toEqual([
      ["image.openai_api", "imagegen", "imagegen"],
      ["image.openai_api", "imageedit", "imageedit"],
      ["image.openai_api", "imagegen_models", "imagegen_models"],
      ["image.codex", "imagegen", "imagegen"],
      ["image.codex", "imageedit", "imageedit"],
    ])
  })

  test("registers the integration of every selected key backend", async () => {
    const { integrations } = await loadV2Tool({
      directory: dir,
      pluginOptions: { backends: ["codex", "openai-api", "nano-gpt"] },
    })

    expect([...integrations.keys()]).toEqual(["openai-images", "nano-gpt-images"])
  })

  test("each of several backends asks for permission on its own resource and uses its own credential", async () => {
    const fetchMock = stubFetch()
    const { calls, toolNamed } = await loadV2Tool({
      directory: dir,
      pluginOptions: { backends: ["codex", "openai-api"] },
    })
    const context = v2ToolContext(new AbortController().signal)

    await toolNamed("imagegen", "image.openai_api").execute(args, context)
    await toolNamed("imagegen", "image.codex").execute(args, context)

    expect(calls.assert.map((request) => [request.action, request.resources])).toEqual([
      ["imagegen", ["openai-api"]],
      ["imagegen", ["codex"]],
    ])
    expect(calls.active).toEqual(["openai-images", "openai"])
    expect(
      fetchMock.mock.calls.map(([url, init]) => [url, (init.headers as Record<string, string>).Authorization]),
    ).toEqual([
      ["https://api.openai.com/v1/images/generations", "Bearer sk-images"],
      ["https://chatgpt.com/backend-api/codex/images/generations", "Bearer tok"],
    ])
  })

  test("serves the NanoGPT model enums, required images and strict arguments the model sees", async () => {
    const { toolNamed } = await loadV2Tool({ directory: dir, backend: "nano-gpt" })
    const schemaOf = (name: string) =>
      z.toJSONSchema(toolNamed(name).input, { target: "draft-2020-12", io: "input" }) as unknown as {
        required: string[]
        additionalProperties: unknown
        properties: Record<string, { enum?: string[]; description?: string }>
      }

    const generate = schemaOf("imagegen")
    const edit = schemaOf("imageedit")
    expect(generate.required).toEqual(["model", "prompt", "out"])
    expect(edit.required).toEqual(["model", "prompt", "out", "images"])
    expect(generate.additionalProperties).toBe(false)
    expect(generate.properties.model.enum).toContain("nano-banana-pro")
    expect(generate.properties.model.enum).not.toContain("nano-banana-pro-edit")
    expect(edit.properties.model.enum).toContain("nano-banana-pro-edit")
    expect(generate.properties).not.toHaveProperty("images")
    expect(edit.properties).toHaveProperty("images")
    for (const property of [...Object.values(generate.properties), ...Object.values(edit.properties)]) {
      expect(property.description).toEqual(expect.stringMatching(/\S/))
    }
  })

  test("registers no integration for the Codex backend, whose OpenAI integration belongs to the host", async () => {
    const { integrations, integrationMethods } = await loadV2Tool({ directory: dir })

    expect([...integrations.keys()]).toEqual([])
    expect(integrationMethods).toEqual([])
  })

  test.each(FLAVOURS.filter((flavour) => flavour.key))(
    "registers $provider as an integration with a key and an env method for the $backend backend",
    async (flavour) => {
      const { variable, label } = flavour.key as NonNullable<Flavour["key"]>
      const { integrations, integrationMethods } = await loadV2Tool({ directory: dir, backend: flavour.backend })

      expect([...integrations.entries()]).toEqual([[flavour.provider, { name: label }]])
      expect(integrationMethods).toEqual([
        { integrationID: flavour.provider, method: { type: "key" } },
        { integrationID: flavour.provider, method: { type: "env", names: [variable] } },
      ])
    },
  )
})

describe("OpenCode 2 skill registration", () => {
  test("registers the packaged skill as an auto-invoked skill with its file path and body", async () => {
    const { skills } = await loadV2Tool({ directory: dir })
    const packaged = await loadPackagedSkill()

    expect([...skills.keys()]).toEqual(["oc-multi-imagegen"])
    expect(skills.get("oc-multi-imagegen")).toEqual({
      id: "oc-multi-imagegen",
      name: "oc-multi-imagegen",
      description: packaged.description,
      autoinvoke: true,
      path: SKILL_FILE,
      content: packaged.content,
    })
  })

  test("replaying the host's skill reload keeps one copy", async () => {
    const { replaySkills, skills } = await loadV2Tool({ directory: dir })
    const first = skills.get("oc-multi-imagegen")

    replaySkills()
    replaySkills()

    expect(skills.size).toBe(1)
    expect(skills.get("oc-multi-imagegen")).toBe(first)
  })

  test("leaves a skill with the same id that the host already holds", async () => {
    const existing = { id: "oc-multi-imagegen", name: "oc-multi-imagegen", content: "the user's own copy" }
    const { skills } = await loadV2Tool({ directory: dir, existingSkills: { "oc-multi-imagegen": existing } })

    expect(skills.get("oc-multi-imagegen")).toBe(existing)
  })

  test("registers the tool whether or not the host delivers skills", async () => {
    stubFetch()
    const { run, skills, tool } = await loadV2Tool({ directory: dir, skills: false })

    await run(args)

    expect(skills.size).toBe(0)
    expect(tool.name).toBe("imagegen")
  })
})

describe("OpenCode 2 execution", () => {
  // Code Mode returns only `output` when a tool declares one, so the report must travel inside it.
  test("returns structured output with the report, the report as content, and { out, versioned } metadata", async () => {
    stubFetch()
    const { run, tool } = await loadV2Tool({ directory: dir })

    const result = await run(args)

    const savedPath = path.join(dir, "cat.png")
    const message = result.output.message
    expect(message).toStartWith(`Generated image saved to ${savedPath}. The image is PNG, 1x1 pixels`)
    expect(await readFile(savedPath)).toEqual(PNG_BUFFER)
    expect(result).toEqual({
      output: { out: savedPath, versioned: false, message },
      content: message,
      metadata: { out: savedPath, versioned: false },
    })
    expect(tool.output.safeParse(result.output).success).toBe(true)
  })

  test("attaches the saved image as a file part when the call asks for a preview, keeping output and metadata", async () => {
    stubFetch()
    const { run, tool } = await loadV2Tool({ directory: dir })

    const result = await run({ ...args, preview: true })

    const savedPath = path.join(dir, "cat.png")
    const message = result.output.message
    expect(result).toEqual({
      output: { out: savedPath, versioned: false, message },
      content: [
        { type: "text", text: message },
        { type: "file", uri: `data:image/png;base64,${PNG_BASE64}`, mime: "image/png", name: "cat.png" },
      ],
      metadata: { out: savedPath, versioned: false },
    })
    expect(tool.output.safeParse(result.output).success).toBe(true)
  })

  test("reports all paths and collision flags in output, keeping metadata and preview primary-only", async () => {
    const data = [PNG_BUFFER, JPEG_BUFFER, WEBP_BUFFER].map((bytes) => ({ b64_json: bytes.toString("base64") }))
    globalThis.fetch = mock(async () => Response.json({ data })) as unknown as typeof fetch
    const { run, tool } = await loadV2Tool({ directory: dir })
    for (const name of ["cat.png", "cat-1.jpg"]) await Bun.write(path.join(dir, name), "keep")
    const result = await run({ ...args, preview: true })
    const primary = { out: path.join(dir, "cat-v2.png"), versioned: true }
    const outputs = [
      primary,
      { out: path.join(dir, "cat-1-v2.jpg"), versioned: true },
      { out: path.join(dir, "cat-2.webp"), versioned: false },
    ]
    expect(result.output).toEqual({ ...primary, outputs, message: expect.any(String) })
    expect(tool.output.parse(result.output)).toEqual(result.output)
    expect(result.metadata).toEqual(primary)
    expect(result.content).toEqual([
      { type: "text", text: result.output.message },
      { type: "file", mime: "image/png", uri: `data:image/png;base64,${PNG_BASE64}`, name: "cat-v2.png" },
    ])
    for (const { out } of outputs) expect(result.output.message).toContain(out)
    for (const name of ["cat.png", "cat-1.jpg"]) expect(await readFile(path.join(dir, name), "utf8")).toBe("keep")
  })

  test("does not substitute a later preview when the primary is SVG", async () => {
    const data = [SVG_BUFFER, PNG_BUFFER].map((bytes) => ({ b64_json: bytes.toString("base64") }))
    globalThis.fetch = mock(async () => Response.json({ data })) as unknown as typeof fetch
    const { run } = await loadV2Tool({ directory: dir, backend: "openai-api" })
    const result = await run({ ...args, preview: true, out: "cat.v1" })
    expect(result.output.message).toContain("cat.v1-1.png")
    expect(result.output.message).toContain("SVG cannot be attached inline")
    expect(result.content).toBe(result.output.message)
  })

  test("returns the report as text alone when the image is too large to attach", async () => {
    const large = Buffer.concat([PNG_BUFFER, Buffer.alloc(MAX_PREVIEW_BYTES)])
    globalThis.fetch = mock(
      async () => new Response(JSON.stringify({ data: [{ b64_json: large.toString("base64") }] })),
    ) as unknown as typeof fetch
    const { run } = await loadV2Tool({ directory: dir })

    const result = await run({ ...args, preview: true })

    expect(result.content).toBe(result.output.message)
    expect(result.output.message).toContain("Inline preview omitted: the image is")
  })

  // A host containing "*" would save a wildcard rule that covers other hosts, so it saves no grant.
  test.each([
    ["https://cdn.example.com/ref.png?sig=token", ["https://cdn.example.com", "https://cdn.example.com/*"]],
    ["https://*.example.com/ref.png", []],
  ])("asks the webfetch permission for the reference URL %s on the URL, saving %p", async (url, save) => {
    const fetchMock = stubFetch()
    fetchMock.mockImplementationOnce(async () => new Response(PNG_BUFFER))
    const { calls, run } = await loadV2Tool({ directory: dir })

    await run({ ...args, images: [url] }, undefined, undefined, "imageedit")

    expect(calls.assert.map((request) => request.action)).toEqual(["imageedit", "webfetch"])
    expect(calls.assert[1]).toEqual({
      sessionID: "ses_test",
      agent: "build",
      action: "webfetch",
      resources: [url],
      save,
      metadata: { url },
      source: { type: "tool", messageID: "msg_test", id: "call_test" },
    })
  })

  test("carries the Codex requested-settings disclosure in the structured output", async () => {
    stubFetch()
    const { run } = await loadV2Tool({ directory: dir })

    const result = await run({ ...args, model: "gpt-image-2", quality: "high" })

    expect(result.output.message).toContain(
      "Requested model gpt-image-2 and quality high; the Codex response does not report which settings it applied, so they are unverified.",
    )
    expect(result.content).toBe(result.output.message)
  })

  const operationRows = FLAVOURS.flatMap((flavour) =>
    flavour.operations.map((operation) => [flavour.backend, operation.tool, flavour, operation] as const),
  )

  test.each(operationRows)(
    "asks for the permission named like the %s backend's %s tool on that backend's resource, so a grant for one backend does not cover another",
    async (_backend, name, flavour, operation) => {
      stubFetch()
      await Bun.write(path.join(dir, "ref.png"), PNG_BUFFER)
      const { calls, run } = await loadV2Tool({ directory: dir, backend: flavour.backend })

      await run(operation.args, undefined, undefined, name)

      expect(calls.assert).toEqual([
        {
          sessionID: "ses_test",
          agent: "build",
          action: name,
          resources: [flavour.resource],
          save: [flavour.resource],
          metadata: operation.args,
          source: { type: "tool", messageID: "msg_test", id: "call_test" },
        },
      ])
    },
  )

  test.each(operationRows)(
    "rethrows the host's denial for the %s backend's %s tool before resolving credentials or reading the session, and the skill stays registered",
    async (_backend, name, flavour, operation) => {
      for (const { key } of FLAVOURS) if (key) process.env[key.variable] = ENVIRONMENT_KEY
      const fetchMock = stubFetch()
      const { calls, denyPermission, run, skills } = await loadV2Tool({ directory: dir, backend: flavour.backend })
      const denial = new Error("denied by the host")
      denyPermission(denial)

      await expect(run(operation.args, undefined, undefined, name)).rejects.toBe(denial)

      expect(calls.assert.map((request) => request.action)).toEqual([name])
      expect(skills.has("oc-multi-imagegen")).toBe(true)
      expect(calls.active).toEqual([])
      expect(calls.resolve).toEqual([])
      expect(calls.sessionGet).toEqual([])
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  test("resolves the directory from each call's session, not from where the plugin loaded", async () => {
    stubFetch()
    const other = await mkdtemp(path.join(os.tmpdir(), "v2-other-"))
    try {
      const { calls, run } = await loadV2Tool({ sessionDirectories: { ses_a: dir, ses_b: other } })

      const first = await run(args, undefined, "ses_a")
      const second = await run(args, undefined, "ses_b")

      expect(first.output.out).toBe(path.join(dir, "cat.png"))
      expect(second.output.out).toBe(path.join(other, "cat.png"))
      expect(calls.sessionGet).toEqual([{ sessionID: "ses_a" }, { sessionID: "ses_b" }])
    } finally {
      await rm(other, { recursive: true, force: true })
    }
  })

  test("the imagegen_models lookup asks for its permission with the call identity, uses the image key and reads no session", async () => {
    const fetchMock = mock(async () => new Response(JSON.stringify({ object: "list", data: [] })))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const { calls, run } = await loadV2Tool({ directory: dir, backend: "openai-api" })

    const result = await run({ query: "image" }, undefined, undefined, "imagegen_models")

    expect(result).toEqual({ content: expect.stringContaining('that contain "image": 0 of 0 model IDs') } as never)
    expect(calls.assert).toEqual([
      {
        sessionID: "ses_test",
        agent: "build",
        action: "imagegen_models",
        resources: ["openai-api"],
        save: ["openai-api"],
        metadata: { query: "image" },
        source: { type: "tool", messageID: "msg_test", id: "call_test" },
      },
    ])
    expect(calls.active).toEqual(["openai-images"])
    expect(calls.sessionGet).toEqual([])
    expect((fetchMock.mock.calls[0] as unknown[])[1]).toMatchObject({ headers: { Authorization: "Bearer sk-images" } })
  })
})

describe("OpenCode 2 credentials", () => {
  test.each(["chatgpt-browser", "chatgpt-headless"])(
    "accepts %s OAuth and maps metadata.accountID",
    async (methodID) => {
      const fetchMock = stubFetch()
      const credential = {
        ...CHATGPT_BROWSER_CREDENTIAL,
        methodID,
        access: "tok-v2",
        metadata: { accountID: "acct-2" },
      }
      const { run } = await loadV2Tool({ directory: dir, credential })

      await run(args)

      const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>
      expect(headers.Authorization).toBe("Bearer tok-v2")
      expect(headers["ChatGPT-Account-Id"]).toBe("acct-2")
    },
  )

  test.each([
    ["no metadata", undefined],
    ["a non-string accountID", { accountID: 42 }],
  ])("omits the account header with %s", async (_name, metadata) => {
    const fetchMock = stubFetch()
    const { run } = await loadV2Tool({ directory: dir, credential: { ...CHATGPT_BROWSER_CREDENTIAL, metadata } })

    await run(args)

    expect(fetchMock.mock.calls[0][1].headers as Record<string, string>).not.toHaveProperty("ChatGPT-Account-Id")
  })

  test("resolves the active connection again on every call", async () => {
    stubFetch()
    const { calls, run } = await loadV2Tool({ directory: dir })

    await run(args)
    await run(args)

    expect(calls.active).toEqual(["openai", "openai"])
    expect(calls.resolve).toHaveLength(2)
  })

  const rejected: Array<[string, Parameters<typeof loadV2Tool>[0], string]> = [
    ["no active connection", { connection: undefined }, "No OpenAI connection is active."],
    ["a connection without a credential", { credential: undefined }, "has no usable credential"],
    ["an API key", { credential: { type: "key", key: "sk-test" } }, "an API key is not sufficient"],
    [
      "an environment key",
      { connection: { type: "env", name: "OPENAI_API_KEY" }, credential: { type: "key", key: "sk" } },
      "an API key is not sufficient",
    ],
    [
      "an external credential",
      { credential: { type: "external", methodID: "chatgpt-browser" } },
      "not a ChatGPT sign-in",
    ],
    [
      "ChatGPT token-sharing sign-in",
      { credential: { ...CHATGPT_BROWSER_CREDENTIAL, methodID: "chatgpt-token-sharing" } },
      "token-sharing sign-in cannot call the Codex image backend",
    ],
    [
      "an unknown OAuth method",
      { credential: { ...CHATGPT_BROWSER_CREDENTIAL, methodID: "something-new" } },
      'Unsupported OpenAI sign-in method "something-new"',
    ],
  ]
  test.each(rejected)("fails with a sign-in hint for %s without sending a request", async (_name, options, message) => {
    const fetchMock = stubFetch()
    const { run } = await loadV2Tool({ directory: dir, ...options })

    const error = await run(args).then(
      () => new Error("the call did not fail"),
      (caught: Error) => caught,
    )

    expect(error.message).toContain(message)
    expect(error.message).toContain("Codex browser or Codex device code")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test.each([
    ["active", new Error("connection store unavailable")],
    ["resolve", new Error("token refresh failed")],
  ])("propagates a %s lookup failure unchanged", async (stage, failure) => {
    const fetchMock = stubFetch()
    const { run } = await loadV2Tool({
      directory: dir,
      ...(stage === "active" ? { activeError: failure } : { resolveError: failure }),
    })

    await expect(run(args)).rejects.toBe(failure)

    expect(fetchMock).not.toHaveBeenCalled()
  })
})

const keyFlavours = FLAVOURS.filter((flavour) => flavour.key)

describe.each(keyFlavours)("OpenCode 2 image API key of the $backend backend", (flavour) => {
  const { variable, saved, label } = flavour.key as NonNullable<Flavour["key"]>
  const operation = flavour.operations[0]
  const savedAuthorization = `Bearer ${saved}`
  const authorizations = (fetchMock: ReturnType<typeof stubFetch>) =>
    fetchMock.mock.calls.map(([, init]) => (init.headers as Record<string, string>).Authorization)

  function runWith(options: Parameters<typeof loadV2Tool>[0] = {}) {
    return loadV2Tool({ directory: dir, backend: flavour.backend, ...options })
  }
  const run = (loaded: Awaited<ReturnType<typeof runWith>>, name = operation.tool) =>
    loaded.run(operation.args, undefined, undefined, name)

  test(`resolves only the ${flavour.provider} connection, on every call, and sends its key`, async () => {
    const fetchMock = stubFetch()
    const loaded = await runWith()

    await run(loaded)
    await run(loaded)

    expect(loaded.calls.active).toEqual([flavour.provider, flavour.provider])
    expect(loaded.calls.resolve).toHaveLength(2)
    expect(authorizations(fetchMock)).toEqual([savedAuthorization, savedAuthorization])
    expect(fetchMock.mock.calls[0][0]).toBe(operation.url)
  })

  test("never falls back to the OpenAI sign-in", async () => {
    const fetchMock = stubFetch()
    const loaded = await runWith({ integrations: { [flavour.provider]: { connection: undefined } } })

    await expect(run(loaded)).rejects.toThrow(
      `No ${label} connection is active. Set ${variable} in the environment of the OpenCode process, or add an API key to the ${flavour.provider} integration.`,
    )

    expect(loaded.calls.active).toEqual([flavour.provider])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test(`resolves ${variable} through the host as an environment connection, not the saved key`, async () => {
    process.env[variable] = ENVIRONMENT_KEY
    const fetchMock = stubFetch()
    const loaded = await runWith()

    await run(loaded)

    // The host lists the saved credential first, so `active` would return it: the plugin selects the environment
    // connection itself and leaves the saved one alone.
    expect(loaded.calls.active).toEqual([])
    expect(loaded.calls.resolve).toEqual([{ type: "env", name: variable }])
    expect(authorizations(fetchMock)).toEqual([`Bearer ${ENVIRONMENT_KEY}`])
  })

  test("a present variable that the host cannot resolve fails without looking up the saved key", async () => {
    process.env[variable] = ENVIRONMENT_KEY
    const fetchMock = stubFetch()
    const failure = new Error("host environment lookup failed")
    const loaded = await runWith({ resolveError: failure })

    await expect(run(loaded)).rejects.toBe(failure)

    expect(loaded.calls.active).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test.each([
    ["a connection without a credential", undefined, `has no usable credential. Set ${variable}`],
    [
      "an OAuth credential",
      CHATGPT_BROWSER_CREDENTIAL,
      `is not an API key. Add an API key to the ${flavour.provider} integration.`,
    ],
  ])("fails clearly for %s", async (_name, credential, message) => {
    const fetchMock = stubFetch()
    const connection = { type: "credential", id: "cred_x", method: "key" }
    const loaded = await runWith({ integrations: { [flavour.provider]: { connection, credential } } })

    await expect(run(loaded)).rejects.toThrow(message)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test.each([
    ["active", new Error("connection store unavailable")],
    ["resolve", new Error("could not read the connection")],
  ])("propagates a %s lookup failure unchanged", async (stage, failure) => {
    const fetchMock = stubFetch()
    const loaded = await runWith(stage === "active" ? { activeError: failure } : { resolveError: failure })

    await expect(run(loaded)).rejects.toBe(failure)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("OpenCode 2 Codex credentials", () => {
  test("the Codex backend reads only the OpenAI connection, never an image key", async () => {
    stubFetch()
    const { calls, run } = await loadV2Tool({ directory: dir })

    await run(args)

    expect(calls.active).toEqual(["openai"])
  })
})
