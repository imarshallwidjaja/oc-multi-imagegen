import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { HostGenerateImageResult, HostImageModel } from "../../src/credential"
import { isolateEnvironment, JPEG_BUFFER, PNG_BASE64, PNG_BUFFER, rejectionOf } from "./fixtures"
import { loadV2Tool, type V2Options } from "./hosts"

isolateEnvironment()
const originalFetch = globalThis.fetch
let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "opencode-"))
  // The backend generates through the host, never through the plugin's own network access.
  globalThis.fetch = mock(async () => {
    throw new Error("the opencode backend must not fetch")
  }) as unknown as typeof fetch
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  await rm(dir, { recursive: true, force: true })
})

const image = (input: string[], output: string[], extra: Partial<HostImageModel> = {}): HostImageModel => ({
  providerID: "openai",
  id: "gpt-image-2",
  modelID: "gpt-image-2",
  name: "GPT Image 2",
  enabled: true,
  status: "active",
  variants: [],
  capabilities: { tools: false, input, output },
  time: { released: 0 },
  cost: [],
  limit: { context: 0, output: 0 },
  ...extra,
})

// An image model with a multi-slash ID and a variant that accepts input images; one that only generates and is
// recognized by its output capability alone; and models the catalog must hide: a disabled image model and a chat model.
const FLUX = image(["text", "image"], ["image"], {
  providerID: "openrouter",
  id: "black-forest-labs/flux-2-pro",
  name: "FLUX.2 Pro",
  type: "image",
  variants: [{ id: "hd" }, { id: "fast" }],
})
const GPT_IMAGE = image(["text"], ["image/png"])
const DISABLED = image(["text", "image"], ["image"], {
  id: "gpt-image-old",
  name: "Old",
  enabled: false,
  type: "image",
})
const CHAT = image(["text", "image"], ["text"], { providerID: "anthropic", id: "claude", name: "Claude", type: "chat" })
const CATALOG = [FLUX, GPT_IMAGE, DISABLED, CHAT]

const FLUX_REF = "openrouter/black-forest-labs/flux-2-pro"
const generateArgs = { prompt: "a cat", out: "cat.png", model: FLUX_REF }
const editArgs = { prompt: "make the cat orange", out: "cat.png", model: FLUX_REF, images: ["ref.png"] }

function load(options: V2Options = {}) {
  return loadV2Tool({ directory: dir, backend: "opencode", imageModels: CATALOG, ...options })
}

// Each request the call made to the method received the call's own signal.
function expectSignal(requests: Array<{ signal?: AbortSignal } | undefined>, signal: AbortSignal) {
  expect(requests.length).toBeGreaterThan(0)
  for (const request of requests) expect(request?.signal).toBe(signal)
}

describe("opencode imagegen", () => {
  test("saves all host results and separates requested settings, provider reports and measured pixels", async () => {
    const { calls, run } = await load({
      generateImage: async () => ({
        images: [
          { type: "image", data: PNG_BASE64, mime: "image/png" },
          { type: "image", data: JPEG_BUFFER.toString("base64"), mime: "image/png" },
        ],
        native: {
          openai: { size: "1024x1024", quality: "high", background: "opaque", outputFormat: "png", id: "SECRET" },
          url: "https://host.example/SECRET",
        },
        warnings: ["Resolution adjusted", "https://host.example/SECRET", PNG_BASE64, "x".repeat(9000)],
      }),
    })
    const { output } = await run({ ...generateArgs, model: "openai/gpt-image-2", resolution: "2K" })
    expect((await readdir(dir)).sort()).toEqual(["cat-1.jpg", "cat.png"])
    expect(output.message).toContain("Requested resolution 2K")
    expect(output.message).toContain("Provider reported: size 1024x1024, quality high, background opaque, format png")
    expect(output.message).toContain("JPEG, 3x2 pixels")
    expect(output.message).toContain("Resolution adjusted")
    expect(output.message).not.toContain("does not report")
    expect(output.message).not.toMatch(/SECRET|https:|iVBOR|x{100}/)
    expect(calls.generateImage).toHaveLength(1)
  })

  test("keeps valid host edits after bad data and filters malformed native settings and excess warnings", async () => {
    await Bun.write(path.join(dir, "ref.png"), PNG_BUFFER)
    const { run } = await load({
      generateImage: async () => ({
        images: [
          { type: "image", data: "", mime: "image/png" },
          { type: "image", data: PNG_BASE64, mime: "image/png" },
        ],
        native: { openrouter: { quality: "SECRET", size: ["SECRET"], outputFormat: "https://example.com/SECRET" } },
        warnings: ["One result unavailable", ...Array(1000).fill("Other warning")],
      }),
    })
    const error = await rejectionOf(run(editArgs, undefined, undefined, "imageedit"))
    expect(error.message).toContain("Image 1:")
    expect(error.message).toContain(path.join(dir, "cat.png"))
    expect(error.message).toContain("One result unavailable")
    expect(error.message.length).toBeLessThan(700)
    expect(error.message).not.toContain("SECRET")
    expect(await readFile(path.join(dir, "cat.png"))).toEqual(PNG_BUFFER)
  })

  test("generates through the host with the parsed model, variant, aspect and resolution, and saves the image", async () => {
    const { calls, run } = await load({ sessionDirectories: { ses_test: dir } })
    const { signal } = new AbortController()

    const result = await run({ ...generateArgs, model: `${FLUX_REF}#hd`, aspect: "16:9", resolution: "2K" }, signal)

    expect(calls.generateImage).toEqual([
      {
        model: { providerID: "openrouter", id: "black-forest-labs/flux-2-pro", variant: "hd" },
        prompt: "a cat",
        n: 1,
        aspect: "16:9",
        resolution: "2K",
      },
    ])
    expect(calls.modelList).toEqual([{ types: ["image"] }])
    expectSignal(calls.requestOptions.modelList, signal)
    expectSignal(calls.requestOptions.generateImage, signal)
    expectSignal(calls.requestOptions.sessionGet, signal)
    expect(calls.assert).toMatchObject([
      { action: "imagegen", resources: ["opencode"], save: ["opencode"] },
      {
        action: "generate_image",
        resources: [`${FLUX_REF}#hd`],
        save: [`${FLUX_REF}#hd`],
        sessionID: "ses_test",
        agent: "build",
        source: { type: "tool", messageID: "msg_test", id: "call_test" },
      },
    ])
    expect(await readFile(path.join(dir, "cat.png"))).toEqual(PNG_BUFFER)
    expect(result.output.message).toContain(
      "Requested aspect 16:9 and resolution 2K; OpenCode does not report what the provider applied",
    )
  })

  test("sends no aspect, resolution, variant or images when they are omitted or null, and adds no note", async () => {
    const { calls, run } = await load()

    const result = await run({ ...generateArgs, model: "openai/gpt-image-2", aspect: null, resolution: null })

    expect(calls.generateImage).toEqual([{ model: { providerID: "openai", id: "gpt-image-2" }, prompt: "a cat", n: 1 }])
    expect(result.output.message).not.toContain("Requested")
  })

  test("a grant in one session never authorizes generation in another", async () => {
    const denied = new Error("denied in second session")
    let allowed = true
    const { calls, run } = await load({
      onPermission(action) {
        if (!allowed && action === "generate_image") throw denied
      },
    })
    await run(generateArgs, undefined, "first")
    allowed = false
    expect(await rejectionOf(run(generateArgs, undefined, "second"))).toBe(denied)
    expect(calls.assert.filter(({ action }) => action === "generate_image").map(({ sessionID }) => sessionID)).toEqual([
      "first",
      "second",
    ])
    expect(calls.modelList).toHaveLength(2)
    expect(calls.generateImage).toHaveLength(1)
  })

  test.each([
    [
      "size",
      { ...generateArgs, size: "1024x1024" },
      "Unsupported argument: size. This provider takes no size: use aspect",
    ],
    ["reference images", { ...generateArgs, images: ["ref.png"] }, "use imageedit"],
    ["a model without a provider", { ...generateArgs, model: "flux-2-pro" }, "has no provider"],
    ["a wildcard model grant", { ...generateArgs, model: `${FLUX_REF}#*` }, "wildcard"],
    ['a "?" wildcard model grant', { ...generateArgs, model: "openai/gpt-image-?" }, "wildcard"],
    ["a backslash in a model grant", { ...generateArgs, model: "openai/family\\model" }, "backslash"],
    ["an empty provider ID", { ...generateArgs, model: "/gpt-image-2" }, "empty provider ID"],
    ["an empty model ID", { ...generateArgs, model: "openai/" }, "empty model ID"],
    ["a variant without a model ID", { ...generateArgs, model: "openai/#hd" }, "empty model ID"],
    ["an empty variant", { ...generateArgs, model: `${FLUX_REF}#` }, "empty variant"],
    ['"#" in the provider ID', { ...generateArgs, model: "open#ai/gpt-image-2" }, '"#" in its provider ID'],
    ['a second "#" in the variant', { ...generateArgs, model: "openai/gpt-image-2#low#high" }, 'more than one "#"'],
    ["a malformed aspect", { ...generateArgs, aspect: "wide" }, "WIDTH:HEIGHT"],
    ["a zero aspect", { ...generateArgs, aspect: "0:0" }, "WIDTH:HEIGHT of positive numbers"],
    ["a zero aspect width", { ...generateArgs, aspect: "0:1" }, "WIDTH:HEIGHT of positive numbers"],
    ["a zero aspect height", { ...generateArgs, aspect: "16:0" }, "WIDTH:HEIGHT of positive numbers"],
    ["a decimal zero aspect width", { ...generateArgs, aspect: "0.0:1" }, "WIDTH:HEIGHT of positive numbers"],
    ["an empty resolution", { ...generateArgs, resolution: "" }, "at resolution"],
    ["a missing model", { prompt: "a cat", out: "cat.png" }, "at model"],
  ])("the host-validated input refuses %s before any permission", async (_name, args, message) => {
    const { calls, run, tool } = await load()

    const validated = (await tool.input["~standard"].validate(args)) as {
      issues?: Array<{ message: string; path?: PropertyKey[] }>
    }
    const issues = validated.issues?.map((issue) => `${issue.message} at ${issue.path?.join(".")}`)
    expect(issues?.join(" ")).toContain(message)
    expect((await rejectionOf(run(args))).message).toContain(message)
    expect(calls.assert).toEqual([])
    expect(calls.generateImage).toEqual([])
  })

  test("accepts positive aspect ratios, including decimals", async () => {
    const { tool } = await load()

    for (const aspect of ["16:9", "1:1", "0.5:1", "1.91:1"]) {
      expect(await tool.input["~standard"].validate({ ...generateArgs, aspect })).not.toHaveProperty("issues")
    }
  })

  test.each([
    [
      "an unknown model",
      "openai/dall-e-3",
      "openai/dall-e-3 is not an enabled image model in OpenCode. Call imagegen_models",
    ],
    ["a disabled model", "openai/gpt-image-old", "is not an enabled image model"],
    ["a model that does not make images", "anthropic/claude", "is not an enabled image model"],
    ["an unknown variant", `${FLUX_REF}#ultra`, `${FLUX_REF} has no variant "ultra". Its variants are: hd, fast.`],
    [
      "a variant of a model without variants",
      "openai/gpt-image-2#hd",
      'openai/gpt-image-2 has no variants; omit "#hd".',
    ],
  ])("refuses %s against the session's catalog without generating", async (_name, model, message) => {
    const { calls, run } = await load()

    expect((await rejectionOf(run({ ...generateArgs, model }))).message).toContain(message)
    expect(calls.assert.map(({ action }) => action)).toEqual(["imagegen"])
    expect(calls.generateImage).toEqual([])
    expect(await readdir(dir)).toEqual([])
  })

  test.each([
    ["no images", { images: [] }],
    ["an empty image", { images: [{ type: "image", data: "", mime: "image/png" }] }],
    ["no image list", {}],
  ])("fails and saves nothing when the host returns %s", async (_name, response) => {
    const { run } = await load({ generateImage: async () => response as HostGenerateImageResult })

    expect((await rejectionOf(run(generateArgs))).message).toBe(`OpenCode returned no image for ${FLUX_REF}.`)
    expect(await readdir(dir)).toEqual([])
  })

  test("reports moderation warnings even when no image was returned", async () => {
    const { run } = await load({
      generateImage: async () => ({ images: [], warnings: ["Image withheld by moderation"] }),
    })
    const error = await rejectionOf(run(generateArgs))
    expect(error.message).toContain("Image withheld by moderation")
    expect(error.message).toContain(`OpenCode returned no image for ${FLUX_REF}.`)
    expect(await readdir(dir)).toEqual([])
  })

  test("propagates a host generation failure unchanged and saves nothing", async () => {
    const rejection = new Error("provider rejected the prompt")
    const { run } = await load({ generateImage: async () => Promise.reject(rejection) })

    expect(await rejectionOf(run(generateArgs))).toBe(rejection)
    expect(await readdir(dir)).toEqual([])
  })

  test("a cancellation during generation rejects with the signal's reason at once and saves nothing", async () => {
    const controller = new AbortController()
    let started!: () => void
    const generating = new Promise<void>((resolve) => {
      started = resolve
    })
    // The host never answers, so only the cancellation can settle the call.
    const { run } = await load({
      generateImage: () => {
        started()
        return new Promise(() => {})
      },
    })

    const call = run(generateArgs, controller.signal)
    await generating
    const reason = new Error("stopped by the user")
    controller.abort(reason)

    expect(await rejectionOf(call)).toBe(reason)
    expect(await readdir(dir)).toEqual([])
  })

  test("a cancellation while a host that ignores the signal lists models rejects with its reason and generates nothing", async () => {
    const controller = new AbortController()
    const reason = new Error("stopped by the user")
    // The catalog answers only after the call is cancelled.
    const { calls, run } = await load({
      modelListIgnoresSignal: true,
      imageModels: async () => {
        controller.abort(reason)
        return CATALOG
      },
    })

    expect(await rejectionOf(run(generateArgs, controller.signal))).toBe(reason)
    expect(calls.modelList).toHaveLength(1)
    expect(calls.assert.map(({ action }) => action)).toEqual(["imagegen"])
    expect(calls.generateImage).toEqual([])
    expect(await readdir(dir)).toEqual([])
  })

  test.each([
    ["imagegen", generateArgs],
    ["imagegen_models", {}],
  ])(
    "%s: a cancellation while the host lists models rejects with the signal's reason and generates nothing",
    async (name, args) => {
      const controller = new AbortController()
      let started!: () => void
      const listing = new Promise<void>((resolve) => {
        started = resolve
      })
      // The catalog never answers, so only the cancellation can settle the call.
      const { calls, run } = await load({
        imageModels: () => {
          started()
          return new Promise(() => {})
        },
      })

      const call = run(args, controller.signal, undefined, name)
      await listing
      const reason = new Error("stopped by the user")
      controller.abort(reason)

      expect(await rejectionOf(call)).toBe(reason)
      expect(calls.generateImage).toEqual([])
      expect(await readdir(dir)).toEqual([])
    },
  )
})

describe("opencode imageedit", () => {
  test("authorizes the backend, checks the catalog and grants the model before loading 16 references", async () => {
    const events: string[] = []
    const { calls, run } = await load({
      backend: undefined,
      onPermission: (action) => events.push(action),
      imageModels: async () => {
        events.push("catalog")
        return CATALOG
      },
    })
    globalThis.fetch = mock(async () => {
      events.push("fetch")
      return new Response(PNG_BUFFER)
    }) as unknown as typeof fetch
    await Bun.write(path.join(dir, "ref.png"), PNG_BUFFER)
    const { signal } = new AbortController()

    const images = ["https://example.com/a.png", ...Array(15).fill("ref.png")]
    await run({ ...editArgs, provider: "opencode", images }, signal, undefined, "imageedit")

    expect(events).toEqual(["imageedit", "catalog", "generate_image", "webfetch", "fetch"])
    expect(calls.assert[1]).toMatchObject({ resources: [FLUX_REF], save: [FLUX_REF] })
    expect(calls.generateImage).toEqual([
      {
        model: { providerID: "openrouter", id: "black-forest-labs/flux-2-pro" },
        prompt: "make the cat orange",
        n: 1,
        images: Array(16).fill({ data: PNG_BASE64, mime: "image/png" }),
      },
    ])
    expectSignal(calls.requestOptions.modelList, signal)
    expectSignal(calls.requestOptions.generateImage, signal)
  })

  test.each(["missing.png", "https://example.com/ref.png"])(
    "model denial prevents access to %s and generation",
    async (reference) => {
      const denial = new Error("model denied")
      const { calls, run } = await load({
        backend: undefined,
        onPermission(action) {
          if (action === "generate_image") throw denial
        },
      })
      const call = run({ ...editArgs, provider: "opencode", images: [reference] }, undefined, undefined, "imageedit")
      expect(await rejectionOf(call)).toBe(denial)
      expect(calls.assert.map(({ action }) => action)).toEqual(["imageedit", "generate_image"])
      expect(calls.modelList).toHaveLength(1)
      expect(globalThis.fetch).not.toHaveBeenCalled()
      expect(calls.generateImage).toEqual([])
    },
  )

  test("cancellation during the model grant stops before reading the reference", async () => {
    const controller = new AbortController()
    const reason = new Error("cancelled")
    const { calls, run } = await load({
      onPermission(action) {
        if (action === "generate_image") controller.abort(reason)
      },
    })
    expect(await rejectionOf(run(editArgs, controller.signal, undefined, "imageedit"))).toBe(reason)
    expect(calls.generateImage).toEqual([])
  })

  test("refuses a model that does not accept input images and names ones that do", async () => {
    const { calls, run } = await load()

    const error = await rejectionOf(
      run({ ...editArgs, model: "openai/gpt-image-2" }, undefined, undefined, "imageedit"),
    )

    expect(error.message).toBe(
      `openai/gpt-image-2 does not accept input images, so it cannot edit. Models that can include: ${FLUX_REF}.`,
    )
    expect(calls.assert.map(({ action }) => action)).toEqual(["imageedit"])
    expect(calls.generateImage).toEqual([])
  })

  test("says so when no enabled image model accepts input images", async () => {
    await Bun.write(path.join(dir, "ref.png"), PNG_BUFFER)
    const { run } = await load({ imageModels: [GPT_IMAGE, DISABLED] })

    const error = await rejectionOf(
      run({ ...editArgs, model: "openai/gpt-image-2" }, undefined, undefined, "imageedit"),
    )

    expect(error.message).toContain("and no enabled image model in OpenCode does.")
  })

  test.each([
    ["size", { ...editArgs, size: "1024x1024" }, "use aspect"],
    ["no reference image", { ...editArgs, images: [] }, "needs at least one reference image"],
    ["17 reference images", { ...editArgs, images: Array(17).fill("ref.png") }, "takes at most 16 reference images"],
  ])("refuses %s before any permission", async (_name, args, message) => {
    const { calls, run } = await load()

    expect((await rejectionOf(run(args, undefined, undefined, "imageedit"))).message).toContain(message)
    expect(calls.assert).toEqual([])
  })
})

describe("opencode imagegen_models", () => {
  const lookup = async (args: Record<string, unknown>, options: V2Options = {}, signal?: AbortSignal) => {
    const loaded = await load(options)
    return { ...loaded, ...(await loaded.models(args, signal)) }
  }

  test("lists the enabled image models with their variants and edit capability, after asking for permission", async () => {
    const { signal } = new AbortController()
    const { calls, text } = await lookup({ provider: "opencode" }, { backend: undefined }, signal)

    expect(text.split("\n")).toEqual([
      "Enabled OpenCode image models (2 of 2). Pass providerID/modelID, or providerID/modelID#variant, as model:",
      `- ${FLUX_REF} (FLUX.2 Pro); edit: yes; variants: hd, fast`,
      "- openai/gpt-image-2 (GPT Image 2); edit: no",
    ])
    expect(calls.assert.map((request) => [request.action, request.resources])).toEqual([
      ["imagegen_models", ["opencode"]],
    ])
    expect(calls.modelList).toEqual([{ types: ["image"] }])
    expectSignal(calls.requestOptions.modelList, signal)
    // A lookup resolves no session directory.
    expect(calls.sessionGet).toEqual([])
    expect(calls.generateImage).toEqual([])
  })

  test("filters by query words that must all match the reference or the name, ignoring case", async () => {
    expect((await lookup({ query: "FLUX openrouter" })).text).toContain(`(1 of 2)`)
    expect((await lookup({ query: "flux openai" })).text).toContain('No enabled image model matching "flux openai"')
  })

  test("checks one exact model reference", async () => {
    const { text, output } = await lookup({ model: "openai/gpt-image-2" })
    expect(text).toStartWith("- openai/gpt-image-2 (GPT Image 2); edit: no")
    expect(output.providers[0].details?.map((d) => d.tool)).toEqual(["imagegen"])
    expect((await lookup({ model: "openai/gpt-image-old" })).text).toContain(
      "openai/gpt-image-old is not an enabled image model in OpenCode.",
    )
  })

  test("all and exact lookup expose only enabled image models, usable variants and tool examples", async () => {
    const { models, toolNamed } = await load({ backend: undefined, integrations: { "openai-images": {} } })
    const index = (await models({ all: true })).output.providers.find((p) => p.provider === "opencode")
    expect(index?.models.map((m) => [m.id, m.operations, m.variants])).toEqual([
      [FLUX_REF, ["generate", "edit"], ["hd", "fast"]],
      ["openai/gpt-image-2", ["generate"], []],
    ])
    const { output, text } = await models({ provider: "opencode", model: FLUX_REF })
    expect(text).toContain("resolution")
    const details = output.providers[0].details
    expect(details?.map((d) => d.tool)).toEqual(["imagegen", "imageedit"])
    expect(details?.[1].properties.images).toMatchObject({ maxItems: 16 })
    for (const entry of details ?? []) {
      expect(entry.example).toMatchObject({ provider: "opencode", model: FLUX_REF })
      expect(toolNamed(entry.tool).input.safeParse(entry.example).success).toBe(true)
    }
  })

  test("says when no image model is connected", async () => {
    expect((await lookup({}, { imageModels: [CHAT] })).text).toContain(
      "No enabled image model is connected in OpenCode.",
    )
  })

  test("refuses a model combined with a query before any permission", async () => {
    const loaded = await load()

    const error = await rejectionOf(
      loaded.run({ model: "a/b", query: "flux" }, undefined, undefined, "imagegen_models"),
    )

    expect(error.message).toContain("model cannot be combined with query.")
    expect(loaded.calls.assert).toEqual([])
  })
})

describe("opencode backend load", () => {
  test("fails the load on a host without image generation and a model catalog, without registering a tool", async () => {
    const error = await rejectionOf(load({ hostImageApi: false }))

    expect(error.message).toBe(
      'The "opencode" backend requires an OpenCode 2 host with ctx.experimental.generate.image and ctx.model.list.',
    )
  })

  test("other backends still load on such a host", async () => {
    const { registered, run } = await loadV2Tool({ directory: dir, hostImageApi: false })

    expect(registered.map((tool) => tool.name)).toEqual(["imagegen", "imageedit", "imagegen_models"])
    expect((await run({}, undefined, undefined, "imagegen_models")).content).toContain("opencode: unavailable")
    await expect(run({ provider: "opencode", ...generateArgs })).rejects.toThrow("ctx.experimental.generate.image")
  })
})
