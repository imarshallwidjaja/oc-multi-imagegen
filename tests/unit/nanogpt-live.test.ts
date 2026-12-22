import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { imageSize } from "image-size"
import { JPEG_BUFFER, PNG_BASE64, PNG_BUFFER, WEBP_BUFFER } from "./fixtures"

const REPO = path.resolve(import.meta.dir, "../..")
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

// Exercise the package script in an isolated project so a .env there tests the script's own flags.
// Preload a transport trap before the runner captures fetch. Record no URL, headers or body. The trap answers attempt i
// with answers[i] as a synthetic JSON body and blocks every attempt past them, so nothing leaves the process.
async function runner(
  mode: string,
  directory: string,
  home: string,
  extra: Record<string, string> = {},
  answers: unknown[] = [],
) {
  const { scripts } = JSON.parse(await readFile(path.join(REPO, "package.json"), "utf8"))
  const name = "test:nanogpt:live"
  const command = scripts[name].replace("scripts/nanogpt-live.ts", "--preload=./fetch-trap.ts scripts/nanogpt-live.ts")
  expect(command).toContain("--preload=./fetch-trap.ts")
  await writeFile(path.join(home, "package.json"), JSON.stringify({ scripts: { [name]: command } }))
  await symlink(path.join(REPO, "scripts"), path.join(home, "scripts"))
  const trap = path.join(home, "fetch-trap.ts")
  await writeFile(
    trap,
    `import { appendFileSync } from "node:fs"
const answers = ${JSON.stringify(answers)}
let attempt = 0
globalThis.fetch = (async (_, init) => {
  const explicit = new Headers(init.headers).get("authorization") === "Bearer synthetic-explicit"
  appendFileSync(${JSON.stringify(path.join(home, "fetch-attempts"))}, explicit ? "explicit\\n" : "other\\n")
  if (attempt < answers.length) return Response.json(answers[attempt++])
  throw new Error("The test's fetch trap blocks every request")
}) as typeof fetch
`,
  )
  return Bun.spawnSync([process.execPath, "run", name, mode, directory], {
    cwd: home,
    env: { PATH: process.env.PATH, HOME: home, XDG_DATA_HOME: home, ...extra },
  })
}

async function fetchAttempts(home: string) {
  const log = path.join(home, "fetch-attempts")
  return existsSync(log) ? (await readFile(log, "utf8")).split("\n").filter(Boolean).length : 0
}

test("the preflight runs every collector, stops at the controlled edit failure and keeps its evidence", async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "nano-live-"))
  try {
    const directory = path.join(parent, "preflight")
    const result = await runner("--preflight", directory, parent)

    // The process has exited, so the restored fetch and the final write are behind it: what remains is the evidence.
    expect(result.exitCode).toBe(1)
    expect(await fetchAttempts(parent)).toBe(0)
    expect(result.stdout.toString()).toBe(`1-generate: saved ${path.join(directory, "1-generate.png")}\n`)
    expect(result.stderr.toString()).toContain(
      `1-edit: failed after request-recorded (controlled-transport-failure); evidence: ${path.join(directory, "report.json")}`,
    )
    expect((await readdir(directory)).sort()).toEqual(["1-generate.png", "pattern.png", "report.json", "subject.png"])
    const text = await readFile(path.join(directory, "report.json"), "utf8")
    const report = JSON.parse(text)
    expect(report.mode).toBe("controlled-failure")
    expect(report.candidate).toMatch(/^[a-f0-9]{40}$/)

    // The fixtures on disk are the ones the report describes, in the order the edit sends them.
    const references = await Promise.all(
      [path.join(directory, "subject.png"), path.join(directory, "pattern.png")].map(async (file) => {
        const bytes = await readFile(file)
        expect(imageSize(bytes)).toMatchObject({ width: 512, height: 512 })
        return { mime: "image/png", bytes: bytes.length, sha256: sha256(bytes) }
      }),
    )
    expect(references[0].sha256).not.toBe(references[1].sha256)
    expect(
      report.references.map(({ mime, bytes, sha256 }: Record<string, unknown>) => ({ mime, bytes, sha256 })),
    ).toEqual(references)

    // Only the two preflight cases ran, and each records the last boundary it completed.
    expect(report.cases.map((entry: { name: string }) => entry.name)).toEqual(["1-generate", "1-edit"])
    const [generate, edit] = report.cases
    expect(generate).toMatchObject({
      tool: "imagegen",
      status: "saved; visual review required",
      lastCompleted: "output-saved",
      permission: "authorized explicit runner",
      httpStatus: 200,
      request: { model: "qwen-image-3-pro", n: 1, resolution: "1k", aspect_ratio: "auto", references: [] },
      // The synthetic answer is the subject fixture, so the response and output hashes are its hash.
      response: { count: 1, images: [{ inline: { sha256: references[0].sha256 }, url: false }] },
      output: { mime: "image/png", width: 512, height: 512, sha256: references[0].sha256 },
    })
    expect(generate.failure).toBeUndefined()
    expect(edit).toMatchObject({
      tool: "imageedit",
      status: "failed",
      lastCompleted: "request-recorded",
      failure: "controlled-transport-failure",
      request: { model: "qwen-image-3-pro", n: 1, resolution: "1k", references },
    })
    expect(edit.response).toBeUndefined()
    expect(edit.output).toBeUndefined()

    // Hashes and sizes only: no key, header, data URL or base64 payload is serialized.
    const subject = (await readFile(path.join(directory, "subject.png"))).toString("base64")
    expect(text).not.toContain("synthetic-preflight-key")
    expect(text).not.toContain("Authorization")
    expect(text).not.toContain("base64")
    expect(text).not.toContain(subject.slice(0, 64))
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("the runner ignores saved credentials and .env when the namespaced key is absent", async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "nano-missing-"))
  try {
    const directory = path.join(parent, "missing")
    await writeFile(path.join(parent, ".env"), "OC_MULTI_IMAGEGEN_NANOGPT_API_KEY=sk-nano-synthetic-dotenv-key\n")
    const result = await runner("--live", directory, parent, {
      OPENCODE_AUTH_CONTENT: JSON.stringify({ "nano-gpt-images": { type: "api", key: "synthetic-saved" } }),
    })
    expect(result.exitCode).toBe(1)
    expect(await fetchAttempts(parent)).toBe(0)
    expect(result.stderr.toString()).toContain("1-generate: failed after permission-granted (missing-credential)")
    const report = JSON.parse(await readFile(path.join(directory, "report.json"), "utf8"))
    expect(report.cases).toHaveLength(1)
    expect(report.cases[0]).toMatchObject({
      status: "failed",
      lastCompleted: "permission-granted",
      failure: "missing-credential",
    })
    expect(report.cases[0].request).toBeUndefined()
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("the report keeps every saved path and hash of a batch, and the retained file of a partial failure", async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "nano-batch-"))
  try {
    const directory = path.join(parent, "batch")
    // The first generation returns two valid images; the first edit returns one valid image and a malformed sibling.
    const answers = [
      { data: [{ b64_json: PNG_BASE64 }, { b64_json: JPEG_BUFFER.toString("base64") }] },
      { data: [{ b64_json: WEBP_BUFFER.toString("base64") }, {}] },
    ]
    const key = { OC_MULTI_IMAGEGEN_NANOGPT_API_KEY: "synthetic-explicit" }
    const result = await runner("--live", directory, parent, key, answers)

    // The partial failure stops the run: no later case and no further request.
    expect(result.exitCode).toBe(1)
    expect(await readFile(path.join(parent, "fetch-attempts"), "utf8")).toBe("explicit\nexplicit\n")
    const report = JSON.parse(await readFile(path.join(directory, "report.json"), "utf8"))
    expect(report.cases.map((entry: { name: string }) => entry.name)).toEqual(["1-generate", "1-edit"])
    const [generate, edit] = report.cases

    // Each recorded output names a file that exists, with the bytes the synthetic answer carried.
    const saved = async (file: string, mime: string, source: Uint8Array) => {
      expect(sha256(await readFile(file))).toBe(sha256(source))
      return { path: file, mime, bytes: source.length, sha256: sha256(source) }
    }
    const primary = await saved(path.join(directory, "1-generate.png"), "image/png", PNG_BUFFER)
    const sibling = await saved(path.join(directory, "1-generate-1.jpg"), "image/jpeg", JPEG_BUFFER)
    expect(primary.sha256).not.toBe(sibling.sha256)
    expect(generate).toMatchObject({ status: "saved; visual review required", lastCompleted: "output-saved" })
    expect(generate.response).toMatchObject({ count: 2 })
    expect(generate.output).toMatchObject(primary)
    expect(generate.outputs).toHaveLength(2)
    expect(generate.outputs).toMatchObject([primary, sibling])

    const retained = await saved(path.join(directory, "1-edit.webp"), "image/webp", WEBP_BUFFER)
    expect(edit).toMatchObject({
      status: "failed",
      lastCompleted: "response-recorded",
      failure: "error",
      response: { count: 2 },
      output: retained,
    })
    expect(edit.outputs).toBeUndefined()
    expect(result.stdout.toString()).toBe(
      `1-generate: saved ${primary.path}\n1-generate: saved ${sibling.path}\n1-edit: saved ${retained.path}\n`,
    )
    expect(result.stderr.toString()).toContain(
      `1-edit: failed after response-recorded (error); evidence: ${path.join(directory, "report.json")}`,
    )
    expect((await readdir(directory)).sort()).toEqual([
      "1-edit.webp",
      "1-generate-1.jpg",
      "1-generate.png",
      "pattern.png",
      "report.json",
      "subject.png",
    ])
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("only an explicit namespaced key reaches the trapped transport and it stays out of reports", async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "nano-key-"))
  try {
    const directory = path.join(parent, "trapped")
    const result = await runner("--live", directory, parent, {
      OC_MULTI_IMAGEGEN_NANOGPT_API_KEY: "synthetic-explicit",
    })
    expect(result.exitCode).toBe(1)
    expect(await fetchAttempts(parent)).toBe(1)
    expect(await readFile(path.join(parent, "fetch-attempts"), "utf8")).toBe("explicit\n")
    const report = await readFile(path.join(directory, "report.json"), "utf8")
    expect(report + result.stdout + result.stderr).not.toContain("synthetic-explicit")
    expect(JSON.parse(report).cases[0]).toMatchObject({ status: "failed", lastCompleted: "request-recorded" })
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})
