import { describe, expect, test } from "bun:test"
import { z } from "zod"
import { selectBackends } from "../../src/backend"
import { SKILL_NAME } from "../../src/skill"
import { isolateEnvironment } from "./fixtures"
import { loadV2Tool, SHARED_SIZE } from "./hosts"

isolateEnvironment()

const toolsOf = (backend: string) => selectBackends({ backend }).backends[0].tools

describe("backend tools", () => {
  test("declares the tools of each backend", () => {
    const names = (backend: string) => toolsOf(backend).map((tool) => tool.name)

    expect(names("codex")).toEqual(["imagegen", "imageedit", "imagegen_models"])
    expect(names("openai-api")).toEqual(["imagegen", "imageedit", "imagegen_models"])
    expect(names("nano-gpt")).toEqual(["imagegen", "imageedit", "imagegen_models"])
    expect(names("gemini-api")).toEqual(["imagegen", "imageedit", "imagegen_models"])
    expect(names("opencode")).toEqual(["imagegen", "imageedit", "imagegen_models"])
  })

  test.each([
    ["codex", { imagegen: "PNG, JPEG or WebP", imageedit: "PNG, JPEG or WebP" }],
    ["openai-api", { imagegen: "PNG, JPEG, WebP, GIF or SVG", imageedit: "PNG, JPEG, WebP, GIF or SVG" }],
    ["nano-gpt", { imagegen: "PNG, JPEG or WebP", imageedit: "PNG, JPEG or WebP" }],
    ["gemini-api", { imagegen: "PNG, JPEG or SVG", imageedit: "PNG, JPEG or SVG" }],
    ["opencode", { imagegen: "PNG, JPEG or WebP", imageedit: "PNG, JPEG or WebP" }],
  ])("each %s image tool's out argument names the formats it saves", (backend, expected) => {
    const images = toolsOf(backend).filter((tool) => tool.kind === "image")

    const described = Object.fromEntries(
      images.map((tool) => {
        const schema = z.toJSONSchema(tool.schema, { io: "input" }) as unknown as {
          properties: { out: { description: string } }
        }
        return [tool.name, /Saves native (.+?) bytes/.exec(schema.properties.out.description)?.[1]]
      }),
    )
    expect(described).toEqual(expected)
  })

  const credentialCue = {
    codex: "ChatGPT OAuth",
    "openai-api": "OpenAI Images API key",
    "nano-gpt": "NanoGPT API key",
    "gemini-api": "Google Gemini API key",
    opencode: "OpenCode provider connection",
  }
  const codexUnverified =
    "Model and quality are sent unchanged but unverified; the result separates requested from verified settings."
  const openaiNoRepeat = "Do not repeat a rejected call unchanged."
  const nativeCues = [openaiNoRepeat, "Await", "-vN", "generate_image permission", "built-in generate_image"]
  const nanoNoRetry = "Never switch a requested model silently or repeat an unchanged call."
  const criticalCue: Record<string, Record<string, string[]>> = {
    codex: { imagegen: [codexUnverified], imageedit: [codexUnverified] },
    "openai-api": {
      imagegen: [openaiNoRepeat],
      imageedit: [openaiNoRepeat, "for every output format", "not an exact trace"],
      imagegen_models: [
        "GET /v1/models",
        "OC_MULTI_IMAGEGEN_OPENAI_API_KEY",
        "openai-images",
        "permission",
        "not cached or retried.",
      ],
    },
    "nano-gpt": { imagegen: [nanoNoRetry], imageedit: [nanoNoRetry] },
    "gemini-api": {
      imagegen: [
        "Do not repeat the call unchanged.",
        "fetches those fonts from Google",
        "show them to the user together with the image, unmodified",
        "can bill search requests",
      ],
      imageedit: [
        "Do not repeat the call unchanged.",
        "show them to the user together with the image, unmodified",
        "opposite of an alpha mask, where transparent pixels mark the edit",
        'task upscale (prompt "")',
      ],
      imagegen_models: ["no key, permission prompt, network request or cost"],
    },
    opencode: {
      imagegen: nativeCues,
      imageedit: ['marks edit: yes (in Code Mode, one whose operations includes "edit")', ...nativeCues],
      imagegen_models: ['edit: yes in direct text, or operations includes "edit" in Code Mode', "permission"],
    },
  }
  test.each(["codex", "openai-api", "nano-gpt", "gemini-api", "opencode"] as const)(
    "each %s tool description is one line with its critical rules",
    (backend) => {
      for (const tool of toolsOf(backend)) {
        expect(tool.description).not.toContain("\n")
        const expected =
          tool.kind === "image"
            ? [
                tool.name === "imagegen" ? "use imageedit" : "use imagegen",
                SKILL_NAME,
                credentialCue[backend],
                "sent to",
                ...(backend === "codex" ? [] : ["Call imagegen_models first"]),
                ...(tool.name === "imageedit" ? ["pixel-exact edits need an image editor"] : []),
                ...criticalCue[backend][tool.name],
                "Use the returned out path for reads or edits.",
              ]
            : ["before choosing a model for imagegen or imageedit", ...(criticalCue[backend][tool.name] ?? [])]
        for (const cue of expected) expect(tool.description, tool.name).toContain(cue)
      }
    },
  )
})

describe("OpenCode 2 backend selection", () => {
  test.each([
    [
      "an unknown backend variable",
      () => (process.env.OC_MULTI_IMAGEGEN_BACKEND = "dall-e"),
      "OC_MULTI_IMAGEGEN_BACKEND",
    ],
    ["an empty backend variable", () => (process.env.OC_MULTI_IMAGEGEN_BACKEND = ""), "is empty"],
  ])("fails the load for %s, and the tool is not registered", async (_name, arrange, message) => {
    arrange()

    await expect(loadV2Tool()).rejects.toThrow(message)
  })

  test("OpenCode 2 loads the backend its option selects", async () => {
    const { tool } = await loadV2Tool({ pluginOptions: { backend: "openai-api" } })

    const input = { prompt: "a cat", out: "cat.png", size: SHARED_SIZE }
    expect(tool.input.safeParse({ ...input, output_format: "webp" }).success).toBe(true)
    expect(tool.input.safeParse({ ...input, provider: "codex" }).success).toBe(false)
  })
})

// OpenCode 2 selects one or more backends from its plugin options, or else from the variable.
describe("selectBackends", () => {
  const ids = (options: unknown) => selectBackends(options).backends.map((backend) => backend.id)
  // An operator can misplace a secret in the options, so no error may repeat an option's value.
  const SECRET = "sk-misplaced-secret"
  const failure = (options: unknown) => {
    try {
      selectBackends(options)
    } catch (caught) {
      return (caught as Error).message
    }
    throw new Error("selectBackends did not fail")
  }

  test.each([undefined, null, {}, { disabledProviders: [] }])("permits all providers for %p", (options) => {
    expect(ids(options)).toEqual(["codex", "openai-api", "nano-gpt", "gemini-api", "opencode"])
  })

  test("exclusions narrow default, ordered and environment selections", () => {
    const disabledProviders = ["nano-gpt", "codex", "gemini-api"]
    expect(ids({ disabledProviders })).toEqual(["openai-api", "opencode"])
    expect(ids({ backends: ["opencode", "codex", "openai-api"], disabledProviders })).toEqual([
      "opencode",
      "openai-api",
    ])
    process.env.OC_MULTI_IMAGEGEN_BACKEND = "opencode"
    expect(ids({ disabledProviders })).toEqual(["opencode"])
    expect(failure({ disabledProviders: ["opencode"] })).toContain("no image providers")
  })

  test.each(["codex", "openai-api", "nano-gpt", "gemini-api", "opencode"])(
    "selects %s from the variable",
    (backend) => {
      process.env.OC_MULTI_IMAGEGEN_BACKEND = backend
      expect(ids({})).toEqual([backend])
    },
  )

  test.each([
    ["", "is empty"],
    ["dall-e", "is not a known backend"],
    ["OPENAI-API", "is not a known backend"],
    ["nano-gpt ", "is not a known backend"],
    [" openai-api", "is not a known backend"],
  ])("fails for the value %j without repeating it", (value, reason) => {
    process.env.OC_MULTI_IMAGEGEN_BACKEND = value
    const error = failure(undefined)
    expect(error).toContain(
      `OC_MULTI_IMAGEGEN_BACKEND ${reason}. Use codex, openai-api, nano-gpt, gemini-api or opencode`,
    )
    if (value === "dall-e") expect(error).not.toContain(value)
  })

  test("selects one backend by the backend option and several, in order, by the backends option", () => {
    expect(ids({ backend: "nano-gpt" })).toEqual(["nano-gpt"])
    expect(ids({ backends: ["opencode", "codex", "openai-api"] })).toEqual(["opencode", "codex", "openai-api"])
  })

  test.each([
    ["a backend option", { backend: "codex" }, "openai-api"],
    ["a backends option", { backends: ["codex"] }, "openai-api"],
    ["any option while the variable is present but empty", { backend: "codex" }, ""],
  ])("fails for %s while OC_MULTI_IMAGEGEN_BACKEND is set, instead of ignoring either", (_name, options, value) => {
    process.env.OC_MULTI_IMAGEGEN_BACKEND = value

    expect(failure(options)).toContain(
      "OC_MULTI_IMAGEGEN_BACKEND is set and the plugin options select backends. Configure one or the other.",
    )
  })

  test.each([
    ["a string", SECRET, "plugin options must be an object"],
    ["a list", [SECRET], "plugin options must be an object"],
    ["an unknown option", { apiKey: SECRET }, "does not take the plugin option apiKey."],
    ["both options", { backend: "codex", backends: ["codex"] }, 'takes "backend" or "backends", not both'],
    ["an unknown backend", { backend: SECRET }, '"backend" option is not a known backend'],
    ["an empty backend", { backend: "" }, '"backend" option is empty'],
    ["a non-string backend", { backend: 3 }, '"backend" option is not a string'],
    ["an empty backends list", { backends: [] }, '"backends" option must be a non-empty list'],
    ["a backends string", { backends: SECRET }, '"backends" option must be a non-empty list'],
    ["an unknown entry in backends", { backends: ["codex", SECRET] }, "backends[1] in the oc-multi-imagegen options"],
    ["a repeated backend", { backends: ["codex", "codex"] }, '"backends" option lists codex more than once'],
    ["a disabledProviders string", { disabledProviders: SECRET }, '"disabledProviders" option must be a list'],
    ["an unknown exclusion", { disabledProviders: ["codex", SECRET] }, "disabledProviders[1]"],
    ["a repeated exclusion", { disabledProviders: ["codex", "codex"] }, "lists codex more than once"],
    ["an excluded selection", { backend: "codex", disabledProviders: ["codex"] }, "no image providers"],
  ])("fails for %s without repeating any value", (_name, options, message) => {
    const error = failure(options)

    expect(error).toContain(message)
    expect(error).not.toContain(SECRET)
  })
})
