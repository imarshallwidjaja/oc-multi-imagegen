import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { loadPackagedSkill, SKILL_FILE, SKILL_NAME, SKILLS_DIRECTORY } from "../../src/skill"
import { isolateEnvironment } from "./fixtures"

isolateEnvironment()
let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "skill-"))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function skillFile(text: string) {
  const file = path.join(dir, "SKILL.md")
  await writeFile(file, text)
  return file
}

const frontmatter = (name = '"oc-multi-imagegen"', description = '"Use before image work."') =>
  `---\nname: ${name}\ndescription: ${description}\n---\n`

describe("packaged skill", () => {
  test("is an existing SKILL.md in an absolute skills directory that loads", async () => {
    expect(path.isAbsolute(SKILLS_DIRECTORY)).toBe(true)
    expect(existsSync(SKILL_FILE)).toBe(true)

    await expect(loadPackagedSkill()).resolves.toMatchObject({ name: SKILL_NAME })
  })

  test("frontmatter reads the same through a YAML parser and the loader", async () => {
    const text = readFileSync(SKILL_FILE, "utf-8")
    const yaml = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? ""
    const skill = await loadPackagedSkill()

    expect(Bun.YAML.parse(yaml)).toEqual({ name: skill.name, description: skill.description })
  })

  test("teaches the SVG author choice and GIF and SVG output from both OpenAI tools", async () => {
    const { content } = await loadPackagedSkill()

    for (const cue of ["svgAuthor", "`recommended`", "never from memory or the web", "billed separately"]) {
      expect(content).toContain(cue)
    }
    expect(content).toContain("The OpenAI Images API `imagegen` and `imageedit` both offer GIF and SVG output")
    expect(content).not.toMatch(/Only the OpenAI Images API `imagegen` offers/)
  })

  test("teaches clear SVG backgrounds by prompt, kept from references and checked by rendering", async () => {
    const { content } = await loadPackagedSkill()

    for (const cue of [
      "Keep a reference's transparent or clear background unless the operator asks for a background.",
      "text-only and reference-guided, corrections included",
      '"No background rectangle or canvas fill; leave everything outside the subject transparent."',
      "If transparency is required, explain the limitation and ask before spending.",
      "general permission to generate is not acceptance. Once they accept it, do not ask again for the same brief within the authorized budget.",
      "If a clear background was required, report a painted background as a failed requirement; a background the operator asked for is not a failure.",
      "A provider report of `background transparent` does not show that the saved SVG is transparent",
      "Render each saved SVG, edits included, on light and dark backgrounds.",
      "filled holes inside the subject",
      "Reuse the prompt, including any instruction for a clear background",
    ]) {
      expect(content).toContain(cue)
    }
  })

  test("teaches prompt-driven layers and upscaling as technique, leaving size tiers to the tools", async () => {
    const { content } = await loadPackagedSkill()

    for (const cue of [
      "request layers, cut-outs, maps or vector artwork in the prompt",
      "count and inspect every saved output",
      "Correct the image first, then upscale it without a text instruction.",
      "upscale to an intermediate size first",
    ]) {
      expect(content).toContain(cue)
    }
    expect(content).not.toMatch(/\b[1248]K\b/)
  })

  test("teaches when to ground a prompt and that Search Suggestions are shown unmodified", async () => {
    const { content } = await loadPackagedSkill()

    for (const cue of [
      "use it only when the image depends on current or factual information",
      "Image search cannot search for people.",
      "show it to the user together with the image, unmodified",
    ]) {
      expect(content).toContain(cue)
    }
  })

  test.each([
    ["has no frontmatter", "# Body\n", "no frontmatter"],
    [
      "has an unsupported key",
      `${frontmatter().slice(0, -4)}license: "MIT"\n---\nBody`,
      "unsupported frontmatter line",
    ],
    ["sets a key twice", `${frontmatter().slice(0, -4)}name: "oc-multi-imagegen"\n---\nBody`, "name is set twice"],
    [
      "has an unquoted value",
      `${frontmatter('"oc-multi-imagegen"', "plain text")}Body`,
      "unsupported frontmatter line",
    ],
    [
      "has a value that is not JSON",
      `${frontmatter('"oc-multi-imagegen"', '"bad \\q escape"')}Body`,
      "not a JSON string",
    ],
    ["has another name", `${frontmatter('"other"')}Body`, 'name must be "oc-multi-imagegen"'],
    ["has a blank description", `${frontmatter('"oc-multi-imagegen"', '"  "')}Body`, "description is missing"],
    ["has no body", frontmatter(), "the body is empty"],
  ])("rejects a file that %s", async (_label, text, reason) => {
    const file = await skillFile(text)

    await expect(loadPackagedSkill(file)).rejects.toThrow(reason)
    await expect(loadPackagedSkill(file)).rejects.toThrow(file)
  })

  test("reports a missing file instead of loading an empty skill", async () => {
    const file = path.join(dir, "missing", "SKILL.md")

    const error = await loadPackagedSkill(file).then(
      () => new Error("the skill loaded"),
      (caught: Error) => caught,
    )

    expect(error.message).toContain(`${file} could not be read`)
    expect((error.cause as NodeJS.ErrnoException).code).toBe("ENOENT")
  })

  test("accepts CRLF line endings", async () => {
    const file = await skillFile(`${frontmatter()}# Body\n`.replace(/\n/g, "\r\n"))

    expect(await loadPackagedSkill(file)).toMatchObject({ name: SKILL_NAME, content: "# Body" })
  })
})
