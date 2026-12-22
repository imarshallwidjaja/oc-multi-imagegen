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
  imageResponse,
  loadV2Tool,
  SHARED_SIZE,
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

// Answers every request with one PNG in the flavour's response shape; Codex's by default.
function stubFetch(flavour: Flavour = FLAVOURS[0]) {
  const fetchMock = mock(async (_url: string, _init: RequestInit) => imageResponse(flavour, PNG_BUFFER))
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

const base = { prompt: "a cat", out: "cat.png", size: SHARED_SIZE } as const
const args = { provider: "codex", ...base }

describe("OpenCode 2 tool registration", () => {
  test("declares the input schema the model sees", async () => {
    const { tool } = await loadV2Tool({ directory: dir, backend: "codex" })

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
      "provider",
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
    const declared = selectBackends({ backend: flavour.backend }).backends[0].tools

    const { registered } = await loadV2Tool({ directory: dir, backend: flavour.backend })
    expect(registered.map((tool) => tool.name)).toEqual(declared.map((tool) => tool.name))
    for (const [index, tool] of registered.entries()) {
      expect(tool.description).toContain(declared[index].description)
      const args = flavour.operations.find((operation) => operation.tool === tool.name)?.args ?? {}
      expect(tool.input.safeParse(args).success).toBe(true)
      expect(tool.input.safeParse({ ...args, provider: flavour.backend }).success).toBe(true)
      expect(tool.input.safeParse({ ...args, provider: "other" }).success).toBe(false)
      // The namespace makes the Code Mode path tools.image.<name>; the permission override keeps the bare tool name as
      // the permission action, so existing rules for imagegen and imageedit still apply.
      expect(tool.options).toEqual({ namespace: "image", permission: tool.name, codemode: true })
      expect(tool.output).toBeDefined()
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

  test("registers three shared tools and describes only the allowed providers", async () => {
    const { namespaces, registered } = await loadV2Tool({
      directory: dir,
      pluginOptions: { backends: ["openai-api", "codex"] },
    })

    expect(namespaces.map((namespace) => namespace.name)).toEqual(["image"])
    expect(namespaces[0].description).toContain("openai-api")
    expect(namespaces[0].description).toContain("codex")
    expect(namespaces[0].description).not.toContain("nano-gpt")
    expect(namespaces[0].description).not.toContain("gemini-api")
    expect(registered.map((tool) => [tool.options.namespace, tool.name, tool.options.permission])).toEqual([
      ["image", "imagegen", "imagegen"],
      ["image", "imageedit", "imageedit"],
      ["image", "imagegen_models", "imagegen_models"],
    ])
    for (const tool of registered) {
      const schema = z.toJSONSchema(tool.input, { io: "input" })
      expect(schema.properties?.provider).toMatchObject({ enum: ["openai-api", "codex"] })
      expect(schema.properties).not.toHaveProperty("seed")
      if (tool.name !== "imagegen_models") expect(schema.required).toContain("size")
    }
  })

  test("registers the integration of every selected key backend", async () => {
    const { integrations } = await loadV2Tool({
      directory: dir,
      pluginOptions: { backends: ["codex", "openai-api", "nano-gpt", "gemini-api"] },
    })

    expect([...integrations.keys()]).toEqual(["openai-images", "nano-gpt-images", "google-images"])
  })

  test("each of several backends asks for permission on its own resource and uses its own credential", async () => {
    const fetchMock = stubFetch()
    const { calls, run } = await loadV2Tool({
      directory: dir,
      pluginOptions: { backends: ["codex", "openai-api"] },
    })
    await run({ ...base, provider: "openai-api" })
    await run(args)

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
    const { integrations, integrationMethods } = await loadV2Tool({ directory: dir, backend: "codex" })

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

describe("shared image providers", () => {
  test("publishes flat strict inputs with descriptions, operation-specific controls and all provider IDs", async () => {
    const { registered } = await loadV2Tool()
    expect(registered.map((tool) => tool.name)).toEqual(["imagegen", "imageedit", "imagegen_models"])
    for (const tool of registered) {
      const schema = z.toJSONSchema(tool.input, { io: "input" })
      expect(schema).toMatchObject({ type: "object", additionalProperties: false })
      const fields = schema.properties ?? {}
      expect(fields.provider).toMatchObject({ enum: ["codex", "openai-api", "nano-gpt", "gemini-api", "opencode"] })
      for (const field of Object.values(fields)) {
        expect(typeof field === "object" && field.description).toEqual(expect.stringMatching(/\S/))
      }
      if (tool.name === "imagegen_models") {
        expect(schema.required ?? []).toEqual([])
        expect(Object.keys(fields).sort()).toEqual(["all", "family", "model", "operation", "provider", "query"])
        const output = z.toJSONSchema(tool.output) as unknown as {
          properties: { providers: { type: string; items: { properties: Record<string, unknown> } } }
        }
        expect(output.properties.providers).toMatchObject({ type: "array" })
        // Code Mode sees the SVG author choice as typed fields.
        expect(output.properties.providers.items.properties.svgAuthor).toMatchObject({
          type: "object",
          required: ["recommended", "alternatives", "guidance"],
          properties: {
            recommended: { type: ["string", "null"] },
            alternatives: { type: "array", items: { type: "string" } },
            guidance: { type: "string" },
          },
        })
        continue
      }
      const edit = tool.name === "imageedit"
      expect(schema.required?.sort()).toEqual([...(edit ? ["images"] : []), "out", "prompt", "provider"])
      expect(fields).toHaveProperty("frame_count")
      expect(fields).toHaveProperty("svg_model")
      expect(fields).toHaveProperty("svg_reasoning_effort")
      if (edit) {
        expect(fields).toHaveProperty("mask")
        // Shared tool descriptions summarize each provider, so the images field carries the SVG reference cue.
        expect(typeof fields.images === "object" && fields.images.description).toContain(
          "openai-api: Required reference images, 1 to 16",
        )
        expect(typeof fields.images === "object" && fields.images.description).toContain(
          "For svg from a reference with a transparent background, keep the background clear unless the operator asks for one: say so in the prompt of each call, corrections included",
        )
        expect(fields).toHaveProperty("task")
      } else {
        expect(fields).not.toHaveProperty("mask")
        expect(fields).not.toHaveProperty("task")
      }
      for (const name of [
        "complexity",
        "output_compression",
        "aspect_ratio",
        "aspect",
        "resolution",
        "seed",
        "thinking_level",
      ]) {
        expect(fields).toHaveProperty(name)
      }
      for (const cue of ["codex", "openai-api", "nano-gpt", "gemini-api", "opencode"]) {
        expect(typeof fields.model === "object" && fields.model.description).toContain(cue)
      }
    }
  })

  test.each([
    ["imagegen", base, "provider"],
    ["imagegen", { ...base, provider: "openai" }, "provider"],
    ["imagegen", { ...args, output_format: "png" }, "output_format"],
    ["imagegen", { ...base, provider: "openai-api", frame_count: 3 }, "frame_count"],
    ["imagegen", { ...base, provider: "nano-gpt", model: "nano-banana-pro" }, "size"],
    ["imageedit", { ...args, images: ["ref.png"], mask: "mask.png" }, "mask"],
    [
      "imageedit",
      { ...base, provider: "openai-api", images: ["ref.png"], output_format: "gif", mask: "mask.png" },
      "mask",
    ],
    ["imagegen_models", { query: "cat" }, "provider"],
    ["imagegen_models", { all: true, provider: "codex" }, "all"],
    ["imagegen_models", { all: true, query: "cat" }, "all"],
    ["imagegen_models", { all: false }, "all"],
    ["imagegen_models", { provider: "openai-api", operation: "generate" }, "operation"],
  ] as const)("refuses invalid %s input %p before any access", async (tool, input, reason) => {
    const network = stubFetch()
    const { calls, toolNamed, run } = await loadV2Tool({
      directory: dir,
      integrations: { "openai-images": {}, "nano-gpt-images": {}, "google-images": {} },
    })
    await expect(run(input, undefined, undefined, tool)).rejects.toThrow(reason)
    expect(toolNamed(tool).input.safeParse(input).success).toBe(false)
    expect([...calls.assert, ...calls.sessionGet, ...calls.active, ...calls.resolve, ...calls.modelList]).toEqual([])
    expect(network).not.toHaveBeenCalled()
  })

  test("excludes disabled providers from registration, discovery and execution", async () => {
    const { calls, integrations, run, models } = await loadV2Tool({
      pluginOptions: { disabledProviders: ["openai-api", "opencode"] },
    })
    expect([...integrations.keys()]).toEqual(["nano-gpt-images", "google-images"])
    const { content } = await run({}, undefined, undefined, "imagegen_models")
    expect(content).not.toContain("openai-api")
    expect(content).not.toContain("opencode")
    await expect(run({ ...base, provider: "openai-api" })).rejects.toThrow("provider")
    await expect(run({ provider: "opencode" }, undefined, undefined, "imagegen_models")).rejects.toThrow("provider")
    expect((await models({ all: true })).output.providers.map((p) => p.provider)).toEqual([
      "codex",
      "nano-gpt",
      "gemini-api",
    ])
    expect(calls.active).toEqual([
      "openai",
      "nano-gpt-images",
      "google-images",
      "openai",
      "nano-gpt-images",
      "google-images",
    ])
    expect(calls.assert).toEqual([])
  })

  test("reads fresh metadata on discovery only, without exposing connection details or probing accounts", async () => {
    const network = stubFetch()
    const saved: { connection?: unknown } = {}
    const { calls, models } = await loadV2Tool({
      integrations: {
        "openai-images": saved,
        "nano-gpt-images": {
          connection: { type: "credential", method: "key", status: { status: "needs_auth", message: "PRIVATE" } },
        },
      },
    })
    expect(calls.active).toEqual([])
    const discover = async () => {
      const { text, output } = await models({})
      expect(JSON.stringify(output)).not.toContain("PRIVATE")
      expect(output.providers.map((p) => [p.provider, p.source, p.models.length])).toEqual([
        ["codex", "local", 1],
        ["openai-api", "unchecked", 0],
        ["nano-gpt", "local", 13],
        ["gemini-api", "local", 1],
        ["opencode", "unchecked", 0],
      ])
      expect(output.next).toContain("all")
      return text
    }
    const first = await discover()
    expect(first).toContain("codex: provisional")
    expect(first).toContain("openai-api: missing")
    expect(first).toContain("nano-gpt: needs_auth")
    expect(first).toContain("gemini-api: saved key")
    expect(first).toContain("opencode: unchecked")
    expect(first).toContain('imagegen_models({ provider: "opencode" })')
    expect(first).not.toContain("PRIVATE")
    saved.connection = { type: "credential", method: "key", label: "PRIVATE", id: "PRIVATE" }
    const connected = await discover()
    expect(connected).toContain("openai-api: saved key")
    expect(connected).not.toContain("PRIVATE")
    saved.connection = undefined
    expect(await discover()).toEqual(first)
    process.env.OC_MULTI_IMAGEGEN_OPENAI_API_KEY = ENVIRONMENT_KEY
    const overridden = await discover()
    expect(overridden).toContain("openai-api: environment override")
    expect(overridden).not.toContain(ENVIRONMENT_KEY)
    expect(calls.active.filter((id) => id === "openai-images")).toHaveLength(3)
    expect([...calls.assert, ...calls.resolve, ...calls.modelList, ...calls.sessionGet]).toEqual([])
    expect(network).not.toHaveBeenCalled()
  })

  test("a native OpenAI API key enables neither Codex nor the dedicated Images API", async () => {
    const network = stubFetch()
    const { calls, run } = await loadV2Tool({
      connection: { type: "credential", method: "key" },
      credential: { type: "key", key: "chat-only" },
      integrations: { "openai-images": {}, "nano-gpt-images": {}, "google-images": {} },
    })
    const { content } = await run({}, undefined, undefined, "imagegen_models")
    expect(content).toContain("codex: incompatible")
    expect(content).toContain("openai-api: missing")
    await expect(run(args)).rejects.toThrow("not a ChatGPT sign-in")
    await expect(run({ ...base, provider: "openai-api" })).rejects.toThrow("No OpenAI Images API connection")
    expect(calls.resolve).toEqual([])
    expect(network).not.toHaveBeenCalled()
  })

  test("all asks once per live provider and keeps local models distinct without resolving their credentials", async () => {
    const network = mock(async (_url: string, _init: RequestInit) =>
      Response.json({ data: [{ id: "gpt-image-2" }, { id: "gpt-image-2" }, { id: "chat-only" }] }),
    )
    globalThis.fetch = network as unknown as typeof fetch
    const { models, calls } = await loadV2Tool()
    const { output, text } = await models({ all: true })
    expect(calls.assert.map(({ action, resources }) => [action, resources])).toEqual([
      ["imagegen_models", ["openai-api"]],
      ["imagegen_models", ["opencode"]],
    ])
    expect(network.mock.calls.map(([url, init]) => [url, init.method, init.headers])).toEqual([
      ["https://api.openai.com/v1/models", "GET", { Authorization: "Bearer sk-images" }],
    ])
    expect(calls.resolve).toHaveLength(1)
    expect(calls.modelList).toEqual([{ types: ["image"] }])
    expect([...calls.generateImage, ...calls.sessionGet]).toEqual([])
    expect(output.providers.map((p) => [p.provider, p.source, p.models.length])).toEqual([
      ["codex", "local", 1],
      ["openai-api", "live", 1],
      ["nano-gpt", "local", 13],
      ["gemini-api", "local", 1],
      ["opencode", "live", 0],
    ])
    expect(output.providers[0].status).toBe("provisional")
    expect(output.providers[1].models[0].id).toBe("gpt-image-2")
    expect(output.providers[2].models.find((m) => m.id === "wan2.7-image-pro")?.operations).toEqual([
      "generate",
      "edit",
    ])
    expect(JSON.stringify(output)).not.toContain("sk-images")
    expect(JSON.stringify(output)).not.toContain("properties")
    expect(text).toContain("wan2.7-image-pro")
  })

  test("all skips unavailable live providers and reports local entries without a key or OAuth", async () => {
    const network = stubFetch()
    const { models, calls } = await loadV2Tool({
      connection: undefined,
      integrations: { "openai-images": {}, "nano-gpt-images": {}, "google-images": {} },
      hostImageApi: false,
    })
    const { providers } = (await models({ all: true })).output
    expect(providers.map((p) => [p.status, p.models.length])).toEqual([
      ["missing", 1],
      ["missing", 0],
      ["missing", 13],
      ["missing", 1],
      ["unavailable", 0],
    ])
    expect([...calls.assert, ...calls.resolve, ...calls.modelList]).toEqual([])
    expect(network).not.toHaveBeenCalled()
  })

  test("all reports failed and empty catalogs without raw errors, retries or exact-lookup advice", async () => {
    const network = mock(async () => new Response("PRIVATE", { status: 403 }))
    globalThis.fetch = network as unknown as typeof fetch
    const { models } = await loadV2Tool({
      imageModels: async () => {
        throw new Error("PRIVATE")
      },
    })
    const result = await models({ all: true })
    expect(result.output.providers.map((p) => p.source)).toEqual(["local", "failed", "local", "local", "failed"])
    expect(JSON.stringify(result)).not.toContain("PRIVATE")
    expect(network).toHaveBeenCalledTimes(1)
    const failing = await loadV2Tool({
      backend: "opencode",
      imageModels: async () => {
        throw new Error("PRIVATE")
      },
    })
    const failed = await failing.models({ all: true })
    expect(failed.output.providers[0]).toMatchObject({ source: "failed", models: [] })
    expect(failed.output.next).toContain(
      "opencode (failed): the catalog was unavailable; this does not show that the provider has no models, so do not repeat the lookup unchanged.",
    )
    expect(failing.calls.modelList).toHaveLength(1)
    const empty = await (await loadV2Tool({ backend: "opencode", imageModels: [] })).models({ all: true })
    expect(empty.output.providers[0]).toMatchObject({ source: "live", status: "listed", models: [] })
    expect(empty.output.next).toContain(
      "opencode (live): the live list was empty; enable an image model or check the account's model access.",
    )
    for (const { output } of [failed, empty]) {
      expect(output.next).toStartWith("No provider returned a model ID.")
      expect(output.next).not.toContain("exact model")
    }
    expect(JSON.stringify(failed)).not.toContain("PRIVATE")
  })

  test("all skips stale key metadata and never falls back from an unusable environment override", async () => {
    const network = stubFetch()
    const { models, calls } = await loadV2Tool({
      backend: "openai-api",
      integrations: {
        "openai-images": {
          connection: { type: "credential", method: "key", status: { status: "needs_auth" } },
          credential: { type: "key", key: "sk-saved" },
        },
      },
    })
    expect((await models({ all: true })).output.providers[0]).toMatchObject({ source: "skipped", status: "needs_auth" })
    expect(calls.assert).toEqual([])
    process.env.OC_MULTI_IMAGEGEN_OPENAI_API_KEY = ""
    expect((await models({ all: true })).output.providers[0]).toMatchObject({ source: "failed", status: "environment" })
    expect(calls.resolve).toEqual([{ type: "env", name: "OC_MULTI_IMAGEGEN_OPENAI_API_KEY" }])
    expect(calls.active).toEqual(["openai-images"])
    expect(network).not.toHaveBeenCalled()
  })

  test.each(["openai-api", "opencode"] as const)(
    "all propagates %s denial before a live read even when pinned",
    async (backend) => {
      const network = stubFetch()
      const { models, calls, denyPermission, run, toolNamed } = await loadV2Tool({ backend })
      const denied = new Error("Denied")
      denyPermission(denied)
      const invalid = { all: true, provider: backend }
      expect(toolNamed("imagegen_models").input.safeParse(invalid).success).toBe(false)
      await expect(run(invalid, undefined, undefined, "imagegen_models")).rejects.toThrow("all")
      await expect(models({ all: true })).rejects.toBe(denied)
      expect(calls.assert).toHaveLength(1)
      expect([...calls.resolve, ...calls.modelList]).toEqual([])
      expect(network).not.toHaveBeenCalled()
    },
  )

  test("all propagates cancellation during permission before resolving or reading the next provider", async () => {
    const network = stubFetch()
    const controller = new AbortController()
    const reason = new Error("Stopped")
    const { models, calls } = await loadV2Tool({ onPermission: () => controller.abort(reason) })
    await expect(models({ all: true }, controller.signal)).rejects.toBe(reason)
    expect(calls.assert).toHaveLength(1)
    expect([...calls.resolve, ...calls.modelList]).toEqual([])
    expect(network).not.toHaveBeenCalled()
  })

  test("all propagates cancellation during the OpenAI read before asking for the next provider", async () => {
    const controller = new AbortController()
    const reason = new Error("Stopped")
    const network = mock(async (_url: string, init: RequestInit) => {
      controller.abort(reason)
      throw init.signal?.reason
    })
    globalThis.fetch = network as unknown as typeof fetch
    const { models, calls } = await loadV2Tool()
    await expect(models({ all: true }, controller.signal)).rejects.toBe(reason)
    expect(calls.assert.map(({ resources }) => resources)).toEqual([["openai-api"]])
    expect(network).toHaveBeenCalledTimes(1)
    expect([...calls.modelList, ...calls.generateImage, ...calls.sessionGet]).toEqual([])
  })

  test("all propagates cancellation when the host catalog answers after the abort", async () => {
    const network = stubFetch()
    const controller = new AbortController()
    const reason = new Error("Stopped")
    const { models, calls } = await loadV2Tool({
      backend: "opencode",
      modelListIgnoresSignal: true,
      imageModels: async () => {
        controller.abort(reason)
        return []
      },
    })
    await expect(models({ all: true }, controller.signal)).rejects.toBe(reason)
    expect(calls.assert.map(({ action }) => action)).toEqual(["imagegen_models"])
    expect(calls.modelList).toHaveLength(1)
    expect([...calls.generateImage, ...calls.sessionGet]).toEqual([])
    expect(network).not.toHaveBeenCalled()
  })

  test("all reports unknown metadata without a live read or the host's error", async () => {
    const network = stubFetch()
    const { models, calls } = await loadV2Tool({ backend: "openai-api", activeError: new Error("PRIVATE") })
    const { output, text } = await models({ all: true })
    expect(output.providers[0]).toMatchObject({ status: "unknown", source: "skipped", models: [] })
    expect(output.next).toBe(
      "No provider returned a model ID. Check each provider's source and status: openai-api (skipped): no live lookup ran; check the connection status and whether the host image APIs are available.",
    )
    expect([...calls.assert, ...calls.resolve]).toEqual([])
    expect(network).not.toHaveBeenCalled()
    expect(`${text}${JSON.stringify(output)}`).not.toContain("PRIVATE")
  })

  test("qualified local answers give provider instructions without accessing the host", async () => {
    const { calls, run, models, toolNamed } = await loadV2Tool()
    const codex = await models({ provider: "codex" })
    for (const cue of ["gpt-image-2", "auto", "prompt", "5 reference", "unverified", "no authoritative"]) {
      expect(codex.text).toContain(cue)
    }
    const info = codex.output.providers[0]
    expect(info.defaultModel).toBe("gpt-image-2")
    expect(info.details?.map((d) => d.tool)).toEqual(["imagegen", "imageedit"])
    for (const detail of info.details ?? []) {
      expect(detail.required).toContain("size")
      expect(detail.properties.size).toMatchObject({ enum: expect.arrayContaining(["1536x1024"]) })
      expect(toolNamed(detail.tool).input.safeParse(detail.example).success).toBe(true)
    }
    const nano = await run({ provider: "nano-gpt", model: "nano-banana-pro" }, undefined, undefined, "imagegen_models")
    expect(nano.content).toContain("nano-banana-pro")
    const text = String(nano.content)
    const schema = JSON.parse(text.slice(text.indexOf("{")))
    expect(schema.required).toContain("provider")
    expect(schema.properties.provider).toEqual({ const: "nano-gpt" })
    const pair = await run({ provider: "nano-gpt", model: "wan2.7-image-pro" }, undefined, undefined, "imagegen_models")
    const details = String(pair.content)
    const schemas = JSON.parse(details.slice(details.indexOf("{")))
    for (const tool of ["imagegen", "imageedit"]) expect(schemas[tool].required).toContain("provider")
    expect([...calls.assert, ...calls.resolve, ...calls.active, ...calls.modelList, ...calls.sessionGet]).toEqual([])
  })

  test("the metadata overview stays provisional for token-sharing OAuth and cannot authorize a call", async () => {
    const network = stubFetch()
    const { run, calls } = await loadV2Tool({
      directory: dir,
      credential: { ...CHATGPT_BROWSER_CREDENTIAL, methodID: "chatgpt-token-sharing" },
    })
    expect((await run({}, undefined, undefined, "imagegen_models")).content).toContain("codex: provisional")
    expect(calls.resolve).toEqual([])
    await expect(run(args)).rejects.toThrow("token-sharing")
    expect(calls.resolve).toHaveLength(1)
    expect(network).not.toHaveBeenCalled()
  })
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
    const result = await run({ ...base, preview: true, out: "cat.v1" })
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
      stubFetch(flavour)
      await Bun.write(path.join(dir, "ref.png"), PNG_BUFFER)
      const { calls, run, toolNamed } = await loadV2Tool({ directory: dir })

      const input = { ...operation.args, provider: flavour.backend }
      const validated = await toolNamed(name).input["~standard"].validate(input)
      expect(validated).toEqual({ value: input })
      await run(input, undefined, undefined, name)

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
      const fetchMock = stubFetch(flavour)
      const { calls, denyPermission, run, skills } = await loadV2Tool({ directory: dir })
      const denial = new Error("denied by the host")
      denyPermission(denial)

      await expect(run({ ...operation.args, provider: flavour.backend }, undefined, undefined, name)).rejects.toBe(
        denial,
      )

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
    const { calls, run } = await loadV2Tool({ directory: dir })

    const result = await run({ provider: "openai-api", query: "image" }, undefined, undefined, "imagegen_models")

    expect(result.content).toContain('that contain "image": 0 of 0 model IDs')
    expect(result.output).toMatchObject({ providers: [{ provider: "openai-api", source: "live", models: [] }] })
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
  const savedAuthorization = flavour.auth.value(saved)
  const authorizations = (fetchMock: ReturnType<typeof stubFetch>) =>
    fetchMock.mock.calls.map(([, init]) => (init.headers as Record<string, string>)[flavour.auth.header])

  function runWith(options: Parameters<typeof loadV2Tool>[0] = {}) {
    return loadV2Tool({ directory: dir, backend: flavour.backend, ...options })
  }
  const run = (loaded: Awaited<ReturnType<typeof runWith>>, name = operation.tool) =>
    loaded.run(operation.args, undefined, undefined, name)

  test(`resolves only the ${flavour.provider} connection, on every call, and sends its key`, async () => {
    const fetchMock = stubFetch(flavour)
    const loaded = await runWith()

    await run(loaded)
    await run(loaded)

    expect(loaded.calls.active).toEqual([flavour.provider, flavour.provider])
    expect(loaded.calls.resolve).toHaveLength(2)
    expect(authorizations(fetchMock)).toEqual([savedAuthorization, savedAuthorization])
    expect(fetchMock.mock.calls[0][0]).toBe(operation.url)
  })

  test("never falls back to the OpenAI sign-in", async () => {
    const fetchMock = stubFetch(flavour)
    const loaded = await runWith({ integrations: { [flavour.provider]: { connection: undefined } } })

    await expect(run(loaded)).rejects.toThrow(
      `No ${label} connection is active. Set ${variable} in the environment of the OpenCode process, or add an API key to the ${flavour.provider} integration.`,
    )

    expect(loaded.calls.active).toEqual([flavour.provider])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test(`resolves ${variable} through the host as an environment connection, not the saved key`, async () => {
    process.env[variable] = ENVIRONMENT_KEY
    const fetchMock = stubFetch(flavour)
    const loaded = await runWith()

    await run(loaded)

    // The host lists the saved credential first, so `active` would return it: the plugin selects the environment
    // connection itself and leaves the saved one alone.
    expect(loaded.calls.active).toEqual([])
    expect(loaded.calls.resolve).toEqual([{ type: "env", name: variable }])
    expect(authorizations(fetchMock)).toEqual([flavour.auth.value(ENVIRONMENT_KEY)])
  })

  test("a present variable that the host cannot resolve fails without looking up the saved key", async () => {
    process.env[variable] = ENVIRONMENT_KEY
    const fetchMock = stubFetch(flavour)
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
    const fetchMock = stubFetch(flavour)
    const connection = { type: "credential", id: "cred_x", method: "key" }
    const loaded = await runWith({ integrations: { [flavour.provider]: { connection, credential } } })

    await expect(run(loaded)).rejects.toThrow(message)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test.each([
    ["active", new Error("connection store unavailable")],
    ["resolve", new Error("could not read the connection")],
  ])("propagates a %s lookup failure unchanged", async (stage, failure) => {
    const fetchMock = stubFetch(flavour)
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
