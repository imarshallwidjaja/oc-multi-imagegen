import { afterEach, describe, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import os from "node:os"
import path from "node:path"

// The container runbook's scripts, run as subprocesses with a fake `docker` and, for the
// in-container probes, a fake `opencode` and `wget`. Nothing here needs Docker, OpenCode, a real credential or the
// network.

const repoRoot = path.resolve(import.meta.dir, "../..")
const helper = path.join(repoRoot, "scripts/opencode-container.sh")
const probe = path.join(repoRoot, "scripts/container-skill-probe.sh")
const backendProbe = path.join(repoRoot, "scripts/container-backend-probe.sh")

const temporaryDirectories: string[] = []
afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function temporaryDirectory() {
  const directory = realpathSync(mkdtempSync(path.join(os.tmpdir(), "oc-container-test-")))
  temporaryDirectories.push(directory)
  return directory
}

// Every subprocess here starts through spawn, which gives it this environment and nothing else of the shell that
// launched the tests: PATH to find Bash, Bun and the coreutils, a synthetic HOME, and what the test passes. A
// launching shell's credentials, its OC_SANDBOX or OC_TIMEOUT, OpenCode and plugin settings,
// XDG directories and the fakes' FAKE_* and PROBE_* switches therefore cannot change what a script does.
const LAUNCH_PATH = process.env.PATH ?? "/usr/bin:/bin"
function spawn(command: string[], env: Record<string, string>) {
  return Bun.spawn(command, {
    env: { PATH: LAUNCH_PATH, HOME: env.HOME ?? temporaryDirectory(), ...env },
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  })
}

async function exec(command: string[], env: Record<string, string>) {
  const proc = spawn(command, env)
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { stdout, stderr, code, output: stdout + stderr }
}

function privateDirectory(parent: string, name: string) {
  const directory = path.join(parent, name)
  mkdirSync(directory)
  chmodSync(directory, 0o700)
  return directory
}

// Stands in for docker: records each call, behaves like `docker run` for --name and --cidfile, and acts per
// FAKE_DOCKER_MODE: ok, prompt (check stdin), fail (exit FAKE_DOCKER_EXIT), collide (name in use, no container), hang (a
// container that ignores SIGTERM and exits only when `docker stop` names its id). In ok mode an agent run saves every
// image file its prompt names in the /work mount, as a nonempty file. The modes nooutput, empty, symlink and directory
// also exit 0, but save nothing, empty files, symbolic links to a nonempty file outside /work, or nonempty directories
// with the expected names. A container is gone once its listing is empty. FAKE_DOCKER_STUCK keeps it listed and makes
// stop and kill fail; FAKE_DOCKER_DAEMON_DOWN makes stop, kill and every listing fail, as when the daemon dies after the
// container was created.
const FAKE_DOCKER = `#!/usr/bin/env bash
cmd=$1; shift
case $cmd in
  run)
    args=("$@"); name=; cid=; work=
    for ((i = 0; i < \${#args[@]}; i++)); do
      case \${args[i]} in
        --name) name=\${args[i+1]} ;;
        --cidfile) cid=\${args[i+1]} ;;
        -v) case \${args[i+1]} in *:/work) work=\${args[i+1]%:/work} ;; esac ;;
      esac
    done
    case \${FAKE_DOCKER_MODE:-ok} in
      collide) echo "name already in use" >&2; exit 125 ;;
    esac
    echo "id-$name" >"$cid"
    echo "run $name :: $*" >>"$FAKE_DOCKER_LOG"
    if [ -n "$work" ]; then
      for file in $(grep -oE '[A-Za-z0-9_-]+[.](png|svg|gif)' <<<"\${@: -1}" || true); do
        case \${FAKE_DOCKER_MODE:-ok} in
          ok) echo image >"$work/$file" ;;
          empty) : >"$work/$file" ;;
          symlink) ln -sf "$FAKE_DOCKER_LOG" "$work/$file" ;;
          directory) mkdir -p "$work/$file" && echo image >"$work/$file/inner" ;;
        esac
      done
    fi
    case \${FAKE_DOCKER_MODE:-ok} in
      prompt) read -r input && [ "$input" = ready ] || exit 9 ;;
      fail) exit "\${FAKE_DOCKER_EXIT:-1}" ;;
      hang) trap '' TERM; while [ ! -e "$FAKE_DOCKER_LOG.stopped-id-$name" ]; do sleep 0.1; done ;;
    esac
    ;;
  stop | kill)
    id=\${@: -1}
    echo "$cmd $id" >>"$FAKE_DOCKER_LOG"
    [ -z "\${FAKE_DOCKER_STUCK:-}\${FAKE_DOCKER_DAEMON_DOWN:-}" ] || exit 1
    touch "$FAKE_DOCKER_LOG.stopped-$id"
    ;;
  ps)
    echo "ps $*" >>"$FAKE_DOCKER_LOG"
    [ -z "\${FAKE_DOCKER_DAEMON_DOWN:-}" ] || { echo "Cannot connect to the Docker daemon" >&2; exit 1; }
    case $* in
      *id=*) [ -z "\${FAKE_DOCKER_STUCK:-}" ] || echo "\${*##*id=}" ;;
      *) printf '%s' "\${FAKE_DOCKER_PS:-}" ;;
    esac
    ;;
esac
`

// The two ways a stopped container can stay unproven: still listed after stop and kill failed, or no answer at all.
const UNREACHABLE: Array<Record<string, string>> = [{ FAKE_DOCKER_STUCK: "1" }, { FAKE_DOCKER_DAEMON_DOWN: "1" }]

// The environment every container gets: its private HOME and XDG directories.
const CONTAINER_ENV = [
  "HOME=/home/oc",
  "XDG_CONFIG_HOME=/xdg/config",
  "XDG_DATA_HOME=/xdg/data",
  "XDG_STATE_HOME=/xdg/state",
  "XDG_CACHE_HOME=/xdg/cache",
]
const CODEX_ENV = [...CONTAINER_ENV, "OC_MULTI_IMAGEGEN_BACKEND=codex"]

// The `-e NAME=value` arguments of a logged `docker run`. A bare `-e NAME`, `--env` or `--env-file` would hand the
// caller's own value to the container without the value appearing in the call, so the call may hold no other form.
function containerEnv(run: string) {
  expect(run.replace(/ -e [A-Za-z_][A-Za-z0-9_]*=\S*/g, "")).not.toMatch(/ (-e|--env)/)
  return [...run.matchAll(/ -e (\S+)/g)].map((match) => match[1])
}

function container() {
  const root = temporaryDirectory()
  const bin = path.join(root, "bin")
  mkdirSync(bin)
  writeFileSync(path.join(bin, "docker"), FAKE_DOCKER, { mode: 0o755 })
  // The helper waits half a second between checks that a container is gone; the shim keeps unsettled cases fast.
  writeFileSync(path.join(bin, "sleep"), "#!/bin/sh\nexec /bin/sleep 0.01\n", { mode: 0o755 })
  const log = path.join(root, "docker.log")
  const env = {
    PATH: `${bin}:${path.dirname(process.execPath)}:${LAUNCH_PATH}`,
    HOME: root,
    FAKE_DOCKER_LOG: log,
    TMPDIR: root,
  }
  const run = (args: string[], extra: Record<string, string> = {}) =>
    exec(["bash", helper, ...args], { ...env, ...extra })
  return {
    root,
    bin,
    run,
    login: (integration: string, extra: Record<string, string>) =>
      exec(["bash", "-c", 'exec bash "$@" <<< ready', "bash", helper, "login", "v2", integration], {
        ...env,
        ...extra,
        FAKE_DOCKER_MODE: "prompt",
      }),
    start: (args: string[], extra: Record<string, string> = {}) =>
      spawn(["bash", helper, ...args], { ...env, ...extra }),
    calls: () => (existsSync(log) ? readFileSync(log, "utf-8").split("\n").filter(Boolean) : []),
    async sandbox() {
      const result = await run(["init"])
      expect(result.code).toBe(0)
      return result.stdout.trim()
    },
    // A sandbox as `pack` and `prepare` leave it, without packing anything.
    async ready() {
      const sandbox = await this.sandbox()
      mkdirSync(path.join(sandbox, "pkg/package"), { recursive: true })
      expect((await run(["prepare", "v2"], { OC_SANDBOX: sandbox })).code).toBe(0)
      return sandbox
    },
  }
}

async function until(condition: () => boolean) {
  for (let i = 0; i < 100 && !condition(); i++) await Bun.sleep(50)
  expect(condition()).toBe(true)
}

function isRunning(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe("opencode-container.sh sandbox", () => {
  test("init makes a private marked sandbox outside the repository, and refuses a TMPDIR inside it", async () => {
    const c = container()
    const sandbox = await c.sandbox()

    expect(sandbox.startsWith(c.root)).toBe(true)
    expect(statSync(sandbox).mode & 0o777).toBe(0o700)
    expect(
      readdirSync(sandbox, { withFileTypes: true })
        .map((entry) => entry.name)
        .sort(),
    ).toEqual([".oc-multi-imagegen-v2-sandbox", "cid", "logs", "pack"])

    const before = readdirSync(repoRoot).sort()
    const inside = await c.run(["init"], { TMPDIR: repoRoot })
    expect(inside.code).not.toBe(0)
    expect(readdirSync(repoRoot).sort()).toEqual(before)
  })

  test("rejects an unsafe OC_SANDBOX before creating or changing anything", async () => {
    const c = container()
    const real = await c.sandbox()
    const alias = path.join(c.root, "alias")
    symlinkSync(real, alias)
    const homeLike = privateDirectory(c.root, "home-like")
    const insideRepo = path.join(repoRoot, "tests")
    const unsafe: Array<[string, string]> = [
      ["relative path", "relative-sandbox"],
      ["symlink to a real sandbox", alias],
      ["directory that init did not make", homeLike],
      ["directory inside the repository", insideRepo],
      ["missing path inside the repository", path.join(repoRoot, "not-a-sandbox")],
      ["parent of the repository", path.dirname(repoRoot)],
      ["filesystem root", "/"],
    ]
    const watched = [real, homeLike, insideRepo, path.dirname(repoRoot)]
    const listing = () => watched.map((dir) => readdirSync(dir).sort())
    const before = listing()

    for (const [label, sandbox] of unsafe) {
      const result = await c.run(["prepare", "v2"], { OC_SANDBOX: sandbox })
      expect({ label, code: result.code }).toEqual({ label, code: 2 })
    }

    expect(listing()).toEqual(before)
    expect(existsSync(path.join(repoRoot, "not-a-sandbox"))).toBe(false)
    expect(c.calls()).toEqual([])
  })

  test.each(["v1", "v1-floor"])("rejects unsupported host %s before writing a config", async (host) => {
    const c = container()
    const sandbox = await c.sandbox()
    expect((await c.run(["prepare", host], { OC_SANDBOX: sandbox })).code).toBe(2)
    expect(existsSync(path.join(sandbox, host))).toBe(false)
  })

  test("refuses to mount a linked data directory", async () => {
    const c = container()
    const sandbox = await c.ready()
    const data = path.join(sandbox, "v2/data")
    rmSync(data, { recursive: true })
    symlinkSync(temporaryDirectory(), data)
    expect((await c.run(["run", "v2", "check", "--", "--version"], { OC_SANDBOX: sandbox })).code).toBe(2)
    expect(c.calls()).toEqual([])
  })

  test("run refuses a host that was not prepared, so docker never creates root-owned mount sources", async () => {
    const c = container()
    const sandbox = await c.sandbox()

    const result = await c.run(["run", "v2", "early", "--", "--version"], { OC_SANDBOX: sandbox })

    expect(result.code).toBe(2)
    expect(result.stderr).toContain("is missing")
    expect(c.calls()).toEqual([])
  })

  test("rejects a timeout that is not a positive whole number before docker is called", async () => {
    const c = container()
    const sandbox = await c.sandbox()

    for (const timeout of ["0", "00", "abc", "1.5", "-1"]) {
      const result = await c.run(["run", "v2", "t", "--", "serve"], { OC_SANDBOX: sandbox, OC_TIMEOUT: timeout })
      expect({ timeout, code: result.code }).toEqual({ timeout, code: 2 })
      expect(result.stderr).toContain("OC_TIMEOUT")
    }
    expect(c.calls()).toEqual([])
  })

  test("pack builds and packs a copy of the checkout in the sandbox, records its identity and leaves dist/ alone", async () => {
    const c = container()
    // npm install would fetch the runtime dependencies; the fake records it and passes every other command on.
    writeFileSync(
      path.join(c.bin, "npm"),
      `#!/bin/sh\n[ "$1" != install ] || { echo "npm $*" >>"$FAKE_DOCKER_LOG"; exit 0; }\nexec ${Bun.which("npm")} "$@"\n`,
      { mode: 0o755 },
    )
    const sandbox = await c.sandbox()
    const checkoutBuild = () => statSync(path.join(repoRoot, "dist"), { throwIfNoEntry: false })?.mtimeMs ?? "absent"
    const buildBefore = checkoutBuild()

    const result = await c.run(["pack"], { OC_SANDBOX: sandbox })

    expect(result.code).toBe(0)
    const [tarball] = readdirSync(path.join(sandbox, "pack")).filter((name) => name.endsWith(".tgz"))
    const staged = path.join(sandbox, "pack/source/dist/index.js")
    const sha256 = (file: string) => new Bun.CryptoHasher("sha256").update(readFileSync(file)).digest("hex")
    // The extracted package holds the staged build, and the identity names both files by hash.
    expect(sha256(path.join(sandbox, "pkg/package/dist/index.js"))).toBe(sha256(staged))
    const identity = readFileSync(path.join(sandbox, "identity.txt"), "utf-8").split("\n")
    expect(identity[0]).toMatch(/^commit: [0-9a-f]{40}$/)
    expect(identity[1]).toMatch(/^uncommitted paths: \d+$/)
    expect(identity.slice(2, 4)).toEqual([
      `${sha256(staged)}  ${staged}`,
      `${sha256(path.join(sandbox, "pack", tarball))}  ${path.join(sandbox, "pack", tarball)}`,
    ])
    expect(c.calls()).toEqual(["npm install --omit=dev --ignore-scripts --no-audit --no-fund"])
    expect(checkoutBuild()).toBe(buildBefore)
  }, 60_000)

  test("pack refuses a sandbox that already holds a package", async () => {
    const c = container()
    const sandbox = await c.sandbox()
    mkdirSync(path.join(sandbox, "pkg"))

    const result = await c.run(["pack"], { OC_SANDBOX: sandbox })

    expect(result.code).toBe(2)
    expect(result.stderr).toContain("already holds a package")
    expect(readdirSync(path.join(sandbox, "pack"))).toEqual([])
  })

  test("clean refuses live or unconfirmed containers, then removes private state and keeps work and logs", async () => {
    const c = container()
    const sandbox = await c.ready()
    const state = ["home", "data", "state", "cache", "config"].map((dir) => path.join(sandbox, "v2", dir))
    for (const dir of state) writeFileSync(path.join(dir, "private"), "synthetic state")
    writeFileSync(path.join(sandbox, "v2/work/character.png"), "image")
    writeFileSync(path.join(sandbox, "logs/v2-case-A.out"), "log")

    const refused: Record<string, string>[] = [{ FAKE_DOCKER_PS: "abc123" }, { FAKE_DOCKER_DAEMON_DOWN: "1" }]
    for (const mode of refused) {
      const result = await c.run(["clean"], { OC_SANDBOX: sandbox, ...mode })
      expect(result.code).toBe(2)
      for (const dir of state) expect(existsSync(path.join(dir, "private"))).toBe(true)
    }
    expect((await c.run(["clean"], { OC_SANDBOX: sandbox })).code).toBe(0)
    for (const dir of state) expect(existsSync(dir)).toBe(false)
    expect(readFileSync(path.join(sandbox, "v2/work/character.png"), "utf-8")).toBe("image")
    expect(readFileSync(path.join(sandbox, "logs/v2-case-A.out"), "utf-8")).toBe("log")
  })
})

describe("test subprocesses", () => {
  test("launching shell settings do not reach test scripts or probes", async () => {
    const c = container()
    const sandbox = await c.ready()
    const probe = backendProbeRunner()
    const elsewhere = temporaryDirectory()
    const launching: Record<string, string> = {
      OC_SANDBOX: elsewhere,
      OC_TIMEOUT: "not-a-number",
      OC_MULTI_IMAGEGEN_BACKEND: "launch-shell-backend",
      OC_MULTI_IMAGEGEN_OPENAI_API_KEY: "sk-LAUNCH-SHELL-SENTINEL",
      OPENCODE_AUTH_CONTENT: "{}",
      XDG_CONFIG_HOME: elsewhere,
      FAKE_DOCKER_MODE: "fail",
      FAKE_DOCKER_DAEMON_DOWN: "1",
      FAKE_PLUGIN: "failed",
      PROBE_TMP: elsewhere,
    }
    const saved = Object.keys(launching).map((name) => [name, process.env[name]] as const)
    Object.assign(process.env, launching)
    try {
      const listed = await exec(["env"], {})
      // The helper through exec and through spawn directly, and a probe started directly.
      const result = await c.run(["skills", "v2"], { OC_SANDBOX: sandbox })
      const startedCode = await c.start(["login", "v2"], { OC_SANDBOX: sandbox }).exited
      const probed = probe.start(["v2", "codex"])
      const [probedOutput, probedCode] = await Promise.all([new Response(probed.stdout).text(), probed.exited])

      expect(Object.keys(launching).filter((name) => listed.stdout.includes(`${name}=`))).toEqual([])
      expect(result.code).toBe(0)
      expect(startedCode).toBe(0)
      expect(probedCode).toBe(0)
      expect(probedOutput).toContain("plugin: active")
      expect(c.calls().join("\n")).not.toMatch(/SENTINEL|launch-shell-backend/)
      const [skills, login] = c.calls().filter((line) => line.startsWith("run "))
      expect(containerEnv(skills)).toEqual([...CODEX_ENV, "OPENCODE_SERVER_PASSWORD=probe"])
      expect(containerEnv(login)).toEqual(CODEX_ENV)
      expect(readdirSync(elsewhere)).toEqual([])
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  })
})

describe("opencode-container.sh container lifecycle", () => {
  test("run refuses credential management commands", async () => {
    const c = container()
    const sandbox = await c.ready()
    expect((await c.run(["run", "v2", "check", "--", "auth", "list"], { OC_SANDBOX: sandbox })).code).toBe(2)
    expect(c.calls()).toEqual([])
  })

  test.each([
    ["openai", "chatgpt-headless"],
    ["openai-images", "key"],
  ])("login prompts for %s using only sandbox data and no Docker logs", async (integration, method) => {
    const c = container()
    const sandbox = await c.ready()
    const env = {
      OC_SANDBOX: sandbox,
      XDG_DATA_HOME: path.join(c.root, "host-data"),
      OC_MULTI_IMAGEGEN_OPENAI_API_KEY: "sk-CALLER",
    }
    if (integration === "openai-images") {
      expect((await c.run(["prepare", "v2", "allow", "openai-api"], env)).code).toBe(0)
    }
    const result = await c.login(integration, env)
    expect(result.code).toBe(0)
    const login = c.calls()[0]
    expect(login).toContain("-it --log-driver none")
    expect([...login.matchAll(/ -v (\S+)/g)].map((match) => match[1])).toEqual([
      `${sandbox}/v2/home:/home/oc`,
      `${sandbox}/v2/config:/xdg/config`,
      `${sandbox}/v2/data:/xdg/data`,
      `${sandbox}/v2/state:/xdg/state`,
      `${sandbox}/v2/cache:/xdg/cache`,
      `${sandbox}/v2/work:/work`,
      `${sandbox}/pkg/package:/pluginpkg:ro`,
    ])
    expect(containerEnv(login)).toEqual(
      integration === "openai-images" ? [...CONTAINER_ENV, "OC_MULTI_IMAGEGEN_BACKEND=openai-api"] : CODEX_ENV,
    )
    expect(login).toEndWith(`auth login ${integration} --standalone --method ${method}`)
    expect(login + result.output).not.toMatch(/host-data|sk-CALLER|--env-file|OPENCODE_AUTH_CONTENT/)
    expect(readdirSync(path.join(sandbox, "logs"))).toEqual([])
  })

  test.each([
    ["an unavailable integration", ["openai-images"]],
    ["an unknown integration", ["unknown"]],
    ["extra arguments", ["openai", "--answer", "sk-CALLER"]],
  ])("login refuses %s", async (_reason, args) => {
    const c = container()
    const sandbox = await c.ready()
    const result = await c.run(["login", "v2", ...args], { OC_SANDBOX: sandbox })
    expect(result.code).toBe(2)
    expect(result.output).not.toContain("sk-CALLER")
    expect(c.calls()).toEqual([])
  })

  test("a failed login exits with docker's status", async () => {
    const c = container()
    const sandbox = await c.ready()
    const result = await c.run(["login", "v2"], {
      OC_SANDBOX: sandbox,
      FAKE_DOCKER_MODE: "fail",
      FAKE_DOCKER_EXIT: "7",
    })

    expect(result.code).toBe(7)
    expect(c.calls().filter((line) => line.startsWith("run "))).toHaveLength(1)
  })

  test("a signal during login stops only that container", async () => {
    const c = container()
    const sandbox = await c.ready()
    const proc = c.start(["login", "v2"], { OC_SANDBOX: sandbox, FAKE_DOCKER_MODE: "hang" })

    await until(() => c.calls().some((line) => line.startsWith("run ")))
    proc.kill("SIGTERM")
    const code = await proc.exited

    const name = c.calls()[0].split(" ")[1]
    expect(code).toBe(143)
    expect(c.calls().filter((line) => line.startsWith("stop "))).toEqual([`stop id-${name}`])
  }, 15_000)

  test("a timed-out login exits 124", async () => {
    const c = container()
    const sandbox = await c.ready()

    const result = await c.run(["login", "v2"], { OC_SANDBOX: sandbox, OC_TIMEOUT: "1", FAKE_DOCKER_MODE: "hang" })

    expect(result.code).toBe(124)
  }, 30_000)

  test("a container that cannot be confirmed gone fails login and names the container", async () => {
    for (const unreachable of UNREACHABLE) {
      const c = container()
      const sandbox = await c.ready()

      // Docker itself exits 0, so only the unconfirmed container can fail login.
      const result = await c.run(["login", "v2"], { OC_SANDBOX: sandbox, ...unreachable })

      const name = c.calls()[0].split(" ")[1]
      expect({ unreachable, code: result.code }).toEqual({ unreachable, code: 1 })
      expect(result.stderr).toContain(`Could not confirm that container id-${name} is gone`)
    }
  })

  test("an unconfirmed container does not hide docker's own failure status", async () => {
    const c = container()
    const sandbox = await c.ready()

    const result = await c.run(["run", "v2", "stuck", "--", "serve"], {
      OC_SANDBOX: sandbox,
      FAKE_DOCKER_MODE: "fail",
      FAKE_DOCKER_EXIT: "7",
      FAKE_DOCKER_DAEMON_DOWN: "1",
    })

    expect(result.code).toBe(7)
    expect(result.stderr).toContain("Could not confirm that container")
  })

  test("a timeout stops the container the helper started, waits for it, and returns 124", async () => {
    const c = container()
    const sandbox = await c.ready()

    const result = await c.run(["run", "v2", "slow", "--", "serve"], {
      OC_SANDBOX: sandbox,
      OC_TIMEOUT: "1",
      FAKE_DOCKER_MODE: "hang",
    })

    const name = c.calls()[0].split(" ")[1]
    expect(result.code).toBe(124)
    expect(result.stderr).toContain("OC_TIMEOUT")
    expect(c.calls().filter((line) => line.startsWith("run "))).toHaveLength(1)
    expect(c.calls().filter((line) => line.startsWith("stop "))).toEqual([`stop id-${name}`])
  }, 30_000)

  // container_run itself refuses, so a caller that goes on after a failed run still cannot start a second container.
  test("after a container that cannot be confirmed gone, container_run starts no other container", async () => {
    const c = container()
    const script = `source "$1"
for name in first second; do
  cidfile=$2/$name.cid
  ARGS=(run --name "$name" --cidfile "$cidfile")
  container_run || echo "$name=$?"
done`

    const result = await exec(["bash", "-c", script, "bash", helper, c.root], {
      PATH: `${c.bin}:${LAUNCH_PATH}`,
      FAKE_DOCKER_LOG: path.join(c.root, "docker.log"),
      FAKE_DOCKER_STUCK: "1",
    })

    expect(result.stdout).toBe("first=1\nsecond=1\n")
    expect(c.calls().filter((line) => line.startsWith("run "))).toEqual([expect.stringMatching(/^run first /)])
    expect(result.stderr).toContain("Could not confirm that container id-first is gone")
    expect(result.stderr).toContain("Not starting another container: container id-first could not be confirmed gone.")
  })

  test("a container name collision stops nothing", async () => {
    const c = container()
    const sandbox = await c.ready()

    const result = await c.run(["run", "v2", "taken", "--", "serve"], {
      OC_SANDBOX: sandbox,
      FAKE_DOCKER_MODE: "collide",
    })

    expect(result.code).toBe(125)
    expect(c.calls().filter((line) => /^(stop|kill) /.test(line))).toEqual([])
  })
})

describe("opencode-container.sh cases", () => {
  const prepared = async () => {
    const c = container()
    const sandbox = await c.ready()
    return { c, sandbox, env: { OC_SANDBOX: sandbox, OC_MODEL: "provider/model-under-test" } }
  }

  test("runs the four cases in order and logs each", async () => {
    const { c, sandbox, env } = await prepared()

    const result = await c.run(["cases", "v2"], env)

    expect(result.code).toBe(0)
    const runs = c.calls().filter((line) => line.startsWith("run "))
    expect(runs.map((line) => line.split(" ")[1].replace(/-\d+-\d+$/, ""))).toEqual([
      "ocimg-v2-case-A",
      "ocimg-v2-case-B",
      "ocimg-v2-case-C",
      "ocimg-v2-case-D",
    ])
    for (const line of runs) expect(line).toContain("run --standalone --format json --model provider/model-under-test")
    expect(readdirSync(path.join(sandbox, "logs")).sort()).toEqual([
      "v2-case-A.err",
      "v2-case-A.out",
      "v2-case-B.err",
      "v2-case-B.out",
      "v2-case-C.err",
      "v2-case-C.out",
      "v2-case-D.err",
      "v2-case-D.out",
    ])
  })

  test("smoke runs one low-quality generation and one edit of its output, and rejects other modes", async () => {
    const { c, sandbox, env } = await prepared()

    const result = await c.run(["cases", "v2", "smoke"], env)

    expect(result.code).toBe(0)
    const runs = c.calls().filter((line) => line.startsWith("run "))
    expect(runs.map((line) => line.split(" ")[1].replace(/-\d+-\d+$/, ""))).toEqual([
      "ocimg-v2-case-G",
      "ocimg-v2-case-E",
    ])
    expect(runs[0]).toContain("quality low")
    expect(runs[0]).toContain("size 1536x1024")
    expect(runs[1]).toContain("size 1536x1024")
    expect(runs[1]).toContain("smoke-generate.png")
    // Plain-language requests: the agent chooses imagegen for the new image and imageedit for the edit.
    for (const run of runs) {
      expect(run.split("--model provider/model-under-test ")[1]).not.toMatch(/imagegen|imageedit|images argument/i)
    }
    expect(readdirSync(path.join(sandbox, "logs")).sort()).toEqual([
      "v2-case-E.err",
      "v2-case-E.out",
      "v2-case-G.err",
      "v2-case-G.out",
    ])
    expect((await c.run(["cases", "v2", "everything"], env)).code).toBe(2)
  })

  test("formats runs one SVG and one GIF generation, and only on a host prepared for openai-api", async () => {
    const { c, sandbox, env } = await prepared()

    const refused = await c.run(["cases", "v2", "formats"], env)
    expect(refused.code).toBe(2)
    expect(refused.stderr).toContain("need the openai-api backend")
    expect(c.calls()).toEqual([])

    expect((await c.run(["prepare", "v2", "allow", "openai-api"], { OC_SANDBOX: sandbox })).code).toBe(0)
    const result = await c.run(["cases", "v2", "formats"], env)

    expect(result.code).toBe(0)
    const runs = c.calls().filter((line) => line.startsWith("run "))
    expect(runs.map((line) => line.split(" ")[1].replace(/-\d+-\d+$/, ""))).toEqual([
      "ocimg-v2-case-V",
      "ocimg-v2-case-F",
    ])
    expect(runs[0]).toContain("lantern-logo.svg")
    expect(runs[0]).toContain("size 1024x1024")
    expect(runs[1]).toContain("lantern-loop.gif")
    expect(runs[1]).toContain("4 frames")
    expect(runs[1]).toContain("size 768x768")
    // The prompts leave the model lookup to the tool descriptions.
    for (const run of runs) expect(run).not.toContain("imagegen_models")
  })

  test("asks for the images in plain terms that name neither the tool nor the skill", async () => {
    const { c, env } = await prepared()

    await c.run(["cases", "v2"], env)

    const prompts = c
      .calls()
      .filter((line) => line.startsWith("run "))
      .map((line) => line.split("--model provider/model-under-test ")[1])
    expect(prompts).toHaveLength(4)
    for (const prompt of prompts) expect(prompt).not.toMatch(/imagegen|skill|image generation/i)
  })

  test("stops at the first failed case", async () => {
    const { c, env } = await prepared()

    const result = await c.run(["cases", "v2"], { ...env, FAKE_DOCKER_MODE: "fail", FAKE_DOCKER_EXIT: "7" })

    expect(result.code).toBe(7)
    expect(result.stderr).toContain("Case A failed")
    expect(c.calls().filter((line) => line.startsWith("run "))).toHaveLength(1)
  })

  // A zero exit does not prove the agent saved anything, so the case that makes a later edit's reference must leave it.
  test.each([
    ["full", "A", "lighthouse.png"],
    ["smoke", "G", "smoke-generate.png"],
  ])("%s stops when case %s exits 0 without saving %s", async (mode, first, reference) => {
    for (const fault of ["nooutput", "empty", "symlink", "directory"]) {
      const { c, env } = await prepared()

      const result = await c.run(["cases", "v2", mode], { ...env, FAKE_DOCKER_MODE: fault })

      const started = c
        .calls()
        .filter((line) => line.startsWith("run "))
        .map((line) => line.split(" ")[1].replace(/-\d+-\d+$/, ""))
      expect({ fault, code: result.code, started }).toEqual({ fault, code: 1, started: [`ocimg-v2-case-${first}`] })
      expect(result.stderr).toContain(`Case ${first} did not save ${reference}`)
    }
  })

  test("does not start case B when case A's container cannot be confirmed gone", async () => {
    for (const unreachable of UNREACHABLE) {
      const { c, env } = await prepared()

      // Case A's docker exits 0, so only the unconfirmed container can fail the command.
      const result = await c.run(["cases", "v2"], { ...env, ...unreachable })

      const name = c.calls()[0].split(" ")[1]
      expect({ unreachable, code: result.code }).toEqual({ unreachable, code: 1 })
      expect(c.calls().filter((line) => line.startsWith("run "))).toHaveLength(1)
      // The warning reaches the terminal although each case's stderr goes to a log file.
      expect(result.stderr).toContain(`Could not confirm that container id-${name} is gone`)
      expect(result.stderr).toContain("Case A failed")
    }
  })

  test("refuses to start over earlier work or logs before any container runs", async () => {
    const { c, sandbox, env } = await prepared()
    writeFileSync(path.join(sandbox, "v2/work/character.png"), "earlier attempt")
    const staleWork = await c.run(["cases", "v2"], env)
    expect(staleWork.code).toBe(2)
    expect(staleWork.stderr).toContain("not empty")

    rmSync(path.join(sandbox, "v2/work/character.png"))
    writeFileSync(path.join(sandbox, "logs/v2-case-A.out"), "earlier attempt")
    const staleLog = await c.run(["cases", "v2"], env)
    expect(staleLog.code).toBe(2)
    expect(staleLog.stderr).toContain("earlier attempt")

    expect(c.calls()).toEqual([])
    expect(readdirSync(path.join(sandbox, "v2/work"))).toEqual([])
  })

  test("needs an explicit model", async () => {
    const { c, sandbox } = await prepared()

    const result = await c.run(["cases", "v2"], { OC_SANDBOX: sandbox, OC_MODEL: "" })

    expect(result.code).not.toBe(0)
    expect(c.calls()).toEqual([])
  })
})

describe("opencode-container.sh host configuration", () => {
  const configOf = (sandbox: string, host: string) =>
    JSON.parse(readFileSync(path.join(sandbox, host, "config/opencode/opencode.json"), "utf-8"))

  const SAVED_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "svg"]

  test("the default permits the plugin's tools, its skill and reads of the formats it saves, and nothing else", async () => {
    const c = container()
    const sandbox = await c.ready()
    // On OpenCode 2 the default also permits execute, so the agent can reach the tools through Code Mode.
    expect(configOf(sandbox, "v2").permissions).toEqual([
      { action: "*", resource: "*", effect: "deny" },
      { action: "imagegen", resource: "*", effect: "allow" },
      { action: "imageedit", resource: "*", effect: "allow" },
      { action: "imagegen_models", resource: "*", effect: "allow" },
      { action: "execute", resource: "*", effect: "allow" },
      { action: "skill", resource: "oc-multi-imagegen", effect: "allow" },
      ...SAVED_EXTENSIONS.map((ext) => ({ action: "read", resource: `*.${ext}`, effect: "allow" })),
    ])
  })

  // Neither mode permits execute, so OpenCode 2 offers the image tools directly instead of through Code Mode.
  test("tool-only permits the plugin's tools and leaves the skill and execute denied, and ask permits nothing without a prompt", async () => {
    const c = container()
    const sandbox = await c.ready()

    for (const [mode, effect] of [
      ["tool-only", "allow"],
      ["ask", "ask"],
    ]) {
      expect((await c.run(["prepare", "v2", mode], { OC_SANDBOX: sandbox })).code).toBe(0)
      expect(configOf(sandbox, "v2").permissions).toEqual([
        { action: "*", resource: "*", effect: "deny" },
        { action: "imagegen", resource: "*", effect: effect },
        { action: "imageedit", resource: "*", effect: effect },
        { action: "imagegen_models", resource: "*", effect: effect },
      ])
    }
    expect((await c.run(["prepare", "v2", "everything"], { OC_SANDBOX: sandbox })).code).toBe(2)
  })

  test("skills uses a read-only package and lifecycle mounts it for editing", async () => {
    const c = container()
    const sandbox = await c.ready()
    expect((await c.run(["skills", "v2"], { OC_SANDBOX: sandbox })).code).toBe(0)
    expect((await c.run(["lifecycle", "v2"], { OC_SANDBOX: sandbox })).code).toBe(0)

    const runs = c.calls().filter((line) => line.startsWith("run "))
    expect(runs).toHaveLength(2)
    // The v2 check runs the probe, which starts a private server inside the container; the lifecycle check edits
    // the package it mounts. The probe's behavior is tested below.
    for (const [run, mode] of [
      [runs[0], "skills"],
      [runs[1], "lifecycle"],
    ]) {
      expect(run).toContain("OPENCODE_SERVER_PASSWORD=probe")
      expect(run).toContain(`${probe}:/probe.sh:ro`)
      expect(run).toEndWith(` /probe.sh ${mode}`)
    }
    expect(runs[0]).toContain(":/pluginpkg:ro")
    expect(runs[1]).toContain(":/pluginpkg ")
    expect(runs[1]).not.toContain(":/pluginpkg:ro")
  })

  test("prepare keeps the plugin entries plain and records the backend the container's environment selects", async () => {
    const c = container()
    const sandbox = await c.sandbox()
    mkdirSync(path.join(sandbox, "pkg/package"), { recursive: true })

    expect((await c.run(["prepare", "v2", "allow", "openai-api"], { OC_SANDBOX: sandbox })).code).toBe(0)
    expect(readFileSync(path.join(sandbox, "v2/backend"), "utf-8").trim()).toBe("openai-api")
    expect(configOf(sandbox, "v2").plugins).toEqual(["/pluginpkg"])
    expect((await c.run(["prepare", "v2", "allow", "codex"], { OC_SANDBOX: sandbox })).code).toBe(0)
    expect(readFileSync(path.join(sandbox, "v2/backend"), "utf-8").trim()).toBe("codex")
    expect((await c.run(["prepare", "v2", "allow", "dall-e"], { OC_SANDBOX: sandbox })).code).toBe(2)
  })

  test("containers get the recorded backend as OC_MULTI_IMAGEGEN_BACKEND and nothing else of the caller's environment", async () => {
    const c = container()
    const sandbox = await c.sandbox()
    mkdirSync(path.join(sandbox, "pkg/package"), { recursive: true })
    expect((await c.run(["prepare", "v2", "allow", "openai-api"], { OC_SANDBOX: sandbox })).code).toBe(0)
    const caller = {
      OC_SANDBOX: sandbox,
      OC_MODEL: "provider/model-under-test",
      OC_MULTI_IMAGEGEN_BACKEND: "caller-backend",
      OC_MULTI_IMAGEGEN_OPENAI_API_KEY: "sk-CALLER-KEY",
      OC_MULTI_IMAGEGEN_NANOGPT_API_KEY: "sk-CALLER-NANO",
      OPENCODE_AUTH_CONTENT: '{"openai":{"type":"api","key":"sk-CALLER-AUTH"}}',
      OPENAI_API_KEY: "sk-CALLER-OPENAI",
    }

    expect((await c.run(["skills", "v2"], caller)).code).toBe(0)
    expect((await c.run(["cases", "v2", "smoke"], caller)).code).toBe(0)
    expect((await c.run(["prepare", "v2"], caller)).code).toBe(0)
    expect((await c.run(["run", "v2", "plain", "--", "serve"], caller)).code).toBe(0)
    expect((await c.run(["prepare", "v2", "allow", "openai-api"], { OC_SANDBOX: sandbox })).code).toBe(0)
    expect((await c.run(["backend", "v2", "openai-api"], caller)).code).toBe(0)
    expect((await c.run(["backend", "v2", "codex"], caller)).code).toBe(0)
    const runs = c.calls().filter((line) => line.startsWith("run "))
    expect(runs).toHaveLength(6)
    const api = [...CONTAINER_ENV, "OC_MULTI_IMAGEGEN_BACKEND=openai-api"]
    const probeEnv = [...api, "OPENCODE_SERVER_PASSWORD=probe"]
    expect(runs.map(containerEnv)).toEqual([probeEnv, api, api, CODEX_ENV, probeEnv, probeEnv])
    for (const run of runs) expect(run).not.toMatch(/caller-backend|sk-CALLER/)
  })

  test("a backend file with unusable text is refused before a container starts", async () => {
    const c = container()
    const sandbox = await c.ready()
    writeFileSync(path.join(sandbox, "v2/backend"), "openai-api --privileged\n")

    const result = await c.run(["skills", "v2"], { OC_SANDBOX: sandbox })

    expect(result.code).toBe(2)
    expect(c.calls().filter((line) => line.startsWith("run "))).toEqual([])
  })

  test("backend runs the probe for the host and backend, and rejects a backend it does not know", async () => {
    const c = container()
    const sandbox = await c.ready()

    expect((await c.run(["backend", "v2", "openai-api"], { OC_SANDBOX: sandbox })).code).toBe(0)
    expect((await c.run(["backend", "v2", "codex"], { OC_SANDBOX: sandbox })).code).toBe(0)
    expect((await c.run(["backend", "v2", "dall-e"], { OC_SANDBOX: sandbox })).code).toBe(2)

    const runs = c.calls().filter((line) => line.startsWith("run "))
    expect(runs).toHaveLength(2)
    expect(runs[0]).toContain(`${backendProbe}:/probe.sh:ro`)
    expect(runs[0]).toEndWith(" /probe.sh v2 openai-api")
    expect(runs[1]).toContain("OPENCODE_SERVER_PASSWORD=probe")
    expect(runs[1]).toEndWith(" /probe.sh v2 codex")
  })

  test("skills, lifecycle and backend fail when the probe in the container fails", async () => {
    const c = container()
    const sandbox = await c.ready()
    for (const args of [
      ["skills", "v2"],
      ["lifecycle", "v2"],
      ["backend", "v2", "codex"],
    ]) {
      const result = await c.run(args, { OC_SANDBOX: sandbox, FAKE_DOCKER_MODE: "fail", FAKE_DOCKER_EXIT: "1" })
      expect({ args, code: result.code }).toEqual({ args, code: 1 })
    }
  })
})

// scripts/container-skill-probe.sh runs `opencode serve` and `wget` inside the OpenCode 2 container. Here both are
// fakes: `opencode` only stays alive and logs, and `wget` answers /api/skill from the state the probe edits (the
// package's SKILL.md and the config's plugin list) unless FAKE_SKILLS picks a failure.
//
// FAKE_ORDER fixes which side goes first. With client-first the server starts only after a request was refused, and
// later requests wait for the server; with server-first the first request waits for the server. A wait gives up after
// about three seconds, so a broken order fails instead of hanging.
const FAKE_AWAIT = `await_file() {
  i=0
  until [ -s "$1" ]; do
    i=$((i + 1))
    [ "$i" -le 300 ] || { echo "fake: gave up waiting for $1" >&2; exit 1; }
    /bin/sleep 0.01
  done
}`

const FAKE_OPENCODE = `#!/bin/sh
${FAKE_AWAIT}
[ "\${FAKE_ORDER:-}" != client-first ] || await_file "$PROBE_TMP/refused"
echo "fake opencode serve started"
echo $$ >"$PROBE_TMP/server.pid"
exec /bin/sleep 600
`

// A real server refuses connections until it listens and once it stops, so a probe that got a reply knows its server
// had started. The fake `wget` keeps that order: it refuses unless the fake server has written its pid and still runs,
// and records the refusal.
const FAKE_CONNECT = `${FAKE_AWAIT}
case \${FAKE_ORDER:-} in
  server-first) await_file "$PROBE_TMP/server.pid" ;;
  client-first) [ ! -s "$PROBE_TMP/refused" ] || await_file "$PROBE_TMP/server.pid" ;;
esac
pid=$(cat "$PROBE_TMP/server.pid" 2>/dev/null)
[ -n "$pid" ] && kill -0 "$pid" 2>/dev/null || {
  echo refused >>"$PROBE_TMP/refused"
  echo "wget: can't connect to remote host (127.0.0.1): Connection refused" >&2
  exit 1
}`

const FAKE_WGET = `#!/bin/sh
${FAKE_CONNECT}
for last; do :; done
own() {
  printf '{"id":"oc-multi-imagegen","name":"oc-multi-imagegen","path":"/pluginpkg/skills/oc-multi-imagegen/SKILL.md","content":"%s"}' "$1"
}
builtin() { printf '{"id":"opencode","name":"OpenCode","path":"/builtin/opencode.md","content":"%s"}' "$1"; }
case $last in
  */api/location) echo '{"directory":"/work"}'; exit 0 ;;
esac
content=$(tr '\\n' ' ' <"$PROBE_PKG/skills/oc-multi-imagegen/SKILL.md")
case \${FAKE_SKILLS:-live} in
  down) echo "wget: server returned error: HTTP/1.1 500 Internal Server Error" >&2; exit 1 ;;
  truncated) printf '{"location":{"directory":"/work"},"data":[{"id":"oc-multi-imag'; exit 0 ;;
  # An exit-0 reply cut off after a complete entry, once the plugin has left the config.
  cut-after-entry)
    if grep -q '"/pluginpkg"' "$PROBE_CONFIG"; then
      printf '{"location":{"directory":"/work"},"data":[%s,%s]}' "$(builtin 'guide')" "$(own "$content")"
    else
      printf '{"location":{"directory":"/work"},"data":[%s' "$(builtin 'guide')"
    fi
    exit 0 ;;
  html) echo '<html>502 Bad Gateway for oc-multi-imagegen LIFECYCLE-MARKER</html>'; exit 0 ;;
  duplicate) printf '{"location":{},"data":[%s,%s]}' "$(own "$content")" "$(own "$content")"; exit 0 ;;
  # Another skill carries the marker while this skill's entry never changes.
  foreign-marker) printf '{"location":{},"data":[%s,%s]}' "$(builtin 'LIFECYCLE-MARKER')" "$(own 'unchanged')"; exit 0 ;;
  # The plugin entry stays registered after the plugin leaves the config.
  stale) printf '{"location":{},"data":[%s,%s]}' "$(builtin 'guide')" "$(own "$content")"; exit 0 ;;
esac
if grep -q '"/pluginpkg"' "$PROBE_CONFIG"; then
  printf '{"location":{"directory":"/work"},"data":[%s,%s]}' "$(builtin 'guide')" "$(own "$content")"
else
  printf '{"location":{"directory":"/work"},"data":[%s]}' "$(builtin 'guide')"
fi
`

function skillProbe() {
  const root = temporaryDirectory()
  const bin = path.join(root, "bin")
  mkdirSync(bin)
  writeFileSync(path.join(bin, "opencode"), FAKE_OPENCODE, { mode: 0o755 })
  writeFileSync(path.join(bin, "wget"), FAKE_WGET, { mode: 0o755 })
  writeFileSync(path.join(bin, "sleep"), "#!/bin/sh\nexec /bin/sleep 0.01\n", { mode: 0o755 })
  const pkg = path.join(root, "pkg")
  mkdirSync(path.join(pkg, "skills/oc-multi-imagegen"), { recursive: true })
  writeFileSync(path.join(pkg, "skills/oc-multi-imagegen/SKILL.md"), "# Image generation\nGuidance.\n")
  writeFileSync(path.join(pkg, "server.js"), "export default {}\n")
  const config = path.join(root, "opencode.json")
  const tmp = privateDirectory(root, "tmp")
  const configText = `{\n  "plugins": ["/pluginpkg"],\n  "update": "disable"\n}\n`
  writeFileSync(config, configText)
  const env = { PATH: `${bin}:${LAUNCH_PATH}`, PROBE_PKG: pkg, PROBE_CONFIG: config, PROBE_TMP: tmp }
  return {
    pkg,
    config,
    configText,
    run: (mode: string, extra: Record<string, string> = {}) => exec(["sh", probe, mode], { ...env, ...extra }),
    skillText: () => readFileSync(path.join(pkg, "skills/oc-multi-imagegen/SKILL.md"), "utf-8"),
    serverStopped: () => !isRunning(Number(readFileSync(path.join(tmp, "server.pid"), "utf-8"))),
  }
}

describe("container-skill-probe.sh", () => {
  test("lifecycle reports each state it read from a successful reply, then stops its server", async () => {
    const p = skillProbe()

    const result = await p.run("lifecycle")

    expect(result.stdout).toBe("loaded: entries=1 marker=0\nupdated: entries=1 marker=1\nremoved: entries=0\n")
    expect(result.code).toBe(0)
    expect(p.skillText()).toContain("LIFECYCLE-MARKER")
    expect(readFileSync(p.config, "utf-8")).toBe(p.configText.replace('["/pluginpkg"]', "[]"))
    await until(p.serverStopped)
  })

  test("skills prints the list once the plugin's skill is in it", async () => {
    const p = skillProbe()

    const result = await p.run("skills")

    expect(result.code).toBe(0)
    expect(result.stdout).toStartWith('{"location":')
    expect(result.stdout.match(/\{"id":"oc-multi-imagegen"/g)).toHaveLength(1)
  })

  test("an unknown mode is a usage error", async () => {
    const result = await skillProbe().run("everything")

    expect(result.code).toBe(2)
    expect(result.stderr).toContain("usage")
  })

  // A failed request is not an empty list, and a state that never arrives is not a result: the probe exits 1,
  // reports only the states it did reach, and prints the last reply and the server's log.
  const failures: Array<{
    label: string
    mode: string
    skills: string
    noPlugin?: true
    reported: string
    seen: string
  }> = [
    {
      label: "a listing request that fails",
      mode: "skills",
      skills: "down",
      reported: "",
      seen: "request failed: wget: server returned error",
    },
    {
      label: "a truncated listing",
      mode: "skills",
      skills: "truncated",
      reported: "",
      seen: "reply is not a skill list",
    },
    {
      label: "a listing cut off after a complete entry, once the plugin has left the config",
      mode: "lifecycle",
      skills: "cut-after-entry",
      reported: "loaded: entries=1 marker=0\nupdated: entries=1 marker=1\n",
      seen: "reply is not a skill list",
    },
    {
      label: "an error page that names the skill",
      mode: "skills",
      skills: "html",
      reported: "",
      seen: "reply is not a skill list",
    },
    {
      label: "only built-in skills",
      mode: "skills",
      skills: "live",
      noPlugin: true,
      reported: "",
      seen: "saw entries=0 marker=0, wanted entries=1",
    },
    { label: "the skill listed twice", mode: "skills", skills: "duplicate", reported: "", seen: "saw entries=2" },
    {
      label: "a listing request that fails before the plugin loads",
      mode: "lifecycle",
      skills: "down",
      reported: "",
      seen: "request failed",
    },
    {
      label: "only built-in skills at the start",
      mode: "lifecycle",
      skills: "live",
      noPlugin: true,
      reported: "",
      seen: "saw entries=0 marker=0, wanted entries=1",
    },
    {
      label: "a marker that only another skill carries",
      mode: "lifecycle",
      skills: "foreign-marker",
      reported: "loaded: entries=1 marker=0\n",
      seen: "saw entries=1 marker=0, wanted entries=1 marker=1",
    },
    {
      label: "an entry that stays registered after the plugin leaves the config",
      mode: "lifecycle",
      skills: "stale",
      reported: "loaded: entries=1 marker=0\nupdated: entries=1 marker=1\n",
      seen: "saw entries=1 marker=1, wanted entries=0 marker=0",
    },
  ]
  // Each case runs the probe through its full 30-poll failure path in subprocesses before the assertions, which can
  // outlast Bun's default 5 s deadline under load and kill the test before it reaches them.
  test.each(failures)(
    "fails on $label, with the last reply and the server log",
    async (failure) => {
      const p = skillProbe()
      if (failure.noPlugin) writeFileSync(p.config, p.configText.replace('["/pluginpkg"]', "[]"))

      const result = await p.run(failure.mode, { FAKE_SKILLS: failure.skills })

      expect(result.code).toBe(1)
      expect(result.stdout).toBe(failure.reported)
      expect(result.stderr).toContain("Probe failed: timed out waiting for")
      expect(result.stderr).toContain(failure.seen)
      expect(result.stderr).toContain("Last reply")
      expect(result.stderr).toContain("fake opencode serve started")
      await until(p.serverStopped)
    },
    15_000,
  )
})

// scripts/container-backend-probe.sh runs `opencode serve` and `wget` inside a container.
// FAKE_REGISTERED enables the openai-images integration. Its methods and the probe's environment determine
// whether the fake host lists an environment connection. FAKE_PLUGIN and FAKE_PLUGIN_UNLOADED control readiness.
const FAKE_BACKEND_WGET = `#!/bin/sh
${FAKE_CONNECT}
for last; do :; done
registered() { [ -n "$FAKE_REGISTERED" ]; }
case $last in
  */api/plugin)
    builtin='{"id":"opencode.tool.input.repair","source":{"type":"builtin"},"features":{"server":true},"state":{"status":"active"}}'
    own='{"id":"oc-multi-imagegen","source":{"type":"local","path":"/pluginpkg"},"features":{"server":true}'
    case \${FAKE_PLUGIN:-active} in
      active) entries="$builtin,$own"',"state":{"status":"active"}}' ;;
      failed) entries="$builtin,$own"',"state":{"status":"failed","error":"Error: OC_MULTI_IMAGEGEN_BACKEND is empty"}}' ;;
      unidentified) entries="$builtin"',{"source":{"type":"local","path":"/pluginpkg"},"features":{},"state":{"status":"failed","error":"Cannot find module"}}' ;;
      missing) entries="$builtin" ;;
    esac
    echo '{"location":{"directory":"/work"},"data":['"$entries"']}' ;;
  */api/skill)
    if [ -n "$FAKE_PLUGIN_UNLOADED" ]; then echo '{"location":{},"data":[{"id":"opencode","name":"OpenCode"}]}'
    else echo '{"location":{},"data":[{"id":"opencode","name":"OpenCode"},{"id":"oc-multi-imagegen","name":"oc-multi-imagegen"}]}'; fi ;;
  */api/integration)
    [ -z "$FAKE_INVALID_INTEGRATIONS" ] || { echo '<html>Bad Gateway</html>'; exit 0; }
    connections='[]'
    case $FAKE_METHODS in *'"env"'*) [ -z "$OC_MULTI_IMAGEGEN_OPENAI_API_KEY" ] || connections='[{"type":"env","name":"OC_MULTI_IMAGEGEN_OPENAI_API_KEY"}]' ;; esac
    if registered; then echo '{"data":[{"id":"openai","name":"OpenAI","methods":[{"type":"key"}],"connections":[]},{"id":"openai-images","name":"OpenAI Images API","methods":'"$FAKE_METHODS"',"connections":'"$connections"'}]}'
    else echo '{"data":[{"id":"openai","name":"OpenAI","methods":[{"type":"key"}],"connections":[]}]}'; fi ;;
  *) echo "wget: unexpected $last" >&2; exit 1 ;;
esac
`

function backendProbeRunner() {
  const root = temporaryDirectory()
  const bin = path.join(root, "bin")
  mkdirSync(bin)
  writeFileSync(path.join(bin, "opencode"), FAKE_OPENCODE, { mode: 0o755 })
  writeFileSync(path.join(bin, "wget"), FAKE_BACKEND_WGET, { mode: 0o755 })
  // Polls are fast unless a test sets FAKE_SLEEP higher.
  writeFileSync(path.join(bin, "sleep"), '#!/bin/sh\nexec /bin/sleep "$FAKE_SLEEP"\n', { mode: 0o755 })
  const tmp = privateDirectory(root, "tmp")
  const environment = (extra: Record<string, string>) => ({
    FAKE_SLEEP: "0.01",
    FAKE_REGISTERED: "",
    FAKE_METHODS: '[{"type":"key"},{"type":"env","names":["OC_MULTI_IMAGEGEN_OPENAI_API_KEY"]}]',
    PATH: `${bin}:${LAUNCH_PATH}`,
    PROBE_TMP: tmp,
    ...extra,
  })
  const run = (args: string[], extra: Record<string, string> = {}) =>
    exec(["sh", backendProbe, ...args], environment(extra))
  return Object.assign(run, {
    start: (args: string[], extra: Record<string, string> = {}) =>
      spawn(["sh", backendProbe, ...args], environment(extra)),
    serverPid: path.join(tmp, "server.pid"),
    refused: path.join(tmp, "refused"),
    serverStopped: () => !isRunning(Number(readFileSync(path.join(tmp, "server.pid"), "utf-8"))),
  })
}

describe("container-backend-probe.sh", () => {
  test("OpenCode 2 with openai-api shows the key and env methods and the connection for the variable", async () => {
    const result = await backendProbeRunner()(["v2", "openai-api"], { FAKE_REGISTERED: "1" })

    expect(result.code).toBe(0)
    expect(result.stdout).toStartWith("plugin: active\n")
    expect(result.stdout).toContain(
      'integration: {"id":"openai-images","name":"OpenAI Images API","methods":[{"type":"key"},{"type":"env","names":["OC_MULTI_IMAGEGEN_OPENAI_API_KEY"]}]',
    )
    expect(result.stdout).toContain('connections: [{"type":"env","name":"OC_MULTI_IMAGEGEN_OPENAI_API_KEY"}]')
    // The placeholder that makes the host list the connection is not a credential and does not reach the output.
    expect(result.output).not.toContain("NONSECRET-PROBE-PLACEHOLDER")
  })

  test("codex shows no connection, whatever the caller's environment holds", async () => {
    const result = await backendProbeRunner()(["v2", "codex"], { OC_MULTI_IMAGEGEN_OPENAI_API_KEY: "sk-CALLER" })

    expect(result.code).toBe(0)
    expect(result.stdout).toContain("connections: none")
  })

  test("codex registers no integration", async () => {
    const result = await backendProbeRunner()(["v2", "codex"])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("integration: none")
  })

  test("a malformed response cannot prove an integration is absent", async () => {
    const result = await backendProbeRunner()(["v2", "codex"], { FAKE_INVALID_INTEGRATIONS: "1" })
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("integration list")
  })

  test.each([
    ["v2", "openai-api", {}, "integration is missing"],
    ["v2", "codex", { FAKE_REGISTERED: "1" }, "integration is registered but should not be"],
  ])("fails for %s with %s when %j", async (host, backend, extra, message) => {
    const result = await backendProbeRunner()([host, backend], extra)

    expect(result.code).toBe(1)
    expect(result.stderr).toContain(message)
    expect(result.stderr).toContain("Server log (last 30 lines):")
  })

  test.each([
    ["v2", "an empty list", "[]"],
    ["v2", "another type", '[{"type":"oauth"}]'],
    [
      "v2",
      "an extra method",
      '[{"type":"key"},{"type":"env","names":["OC_MULTI_IMAGEGEN_OPENAI_API_KEY"]},{"type":"oauth"}]',
    ],
    ["v2", "only the key method", '[{"type":"key"}]'],
    ["v2", "the env method for another variable", '[{"type":"key"},{"type":"env","names":["OPENAI_API_KEY"]}]'],
    [
      "v2",
      "an env method that also names the chat key",
      '[{"type":"key"},{"type":"env","names":["OC_MULTI_IMAGEGEN_OPENAI_API_KEY","OPENAI_API_KEY"]}]',
    ],
  ])("fails for %s when openai-images has %s as its methods", async (host, _name, methods) => {
    const result = await backendProbeRunner()([host, "openai-api"], { FAKE_REGISTERED: "1", FAKE_METHODS: methods })

    expect(result.code).toBe(1)
    expect(result.stderr).toContain("has the wrong shape")
    expect(result.stderr).toContain("Server log (last 30 lines):")
  })

  test("codex still fails when openai-images is registered with no methods", async () => {
    const result = await backendProbeRunner()(["v2", "codex"], { FAKE_REGISTERED: "1", FAKE_METHODS: "[]" })

    expect(result.code).toBe(1)
    expect(result.stderr).toContain("is registered but should not be")
  })

  // A plugin that never loads registers nothing, which a codex check would otherwise read as the expected absence.
  // On OpenCode 2 a skill with the plugin's id is not enough: the host must list the plugin itself as active.
  // Each case runs the probe through its full 60-poll failure path in subprocesses before the assertions, which can
  // outlast Bun's default 5 s deadline under load and kill the test before it reaches them.
  test.each([
    ["v2", "codex", { FAKE_PLUGIN: "missing" }, "the plugin's status", ""],
    ["v2", "openai-api", { FAKE_REGISTERED: "1", FAKE_PLUGIN: "missing" }, "the plugin's status", ""],
    ["v2", "codex", { FAKE_PLUGIN_UNLOADED: "1" }, "the plugin's skill", "plugin: active\n"],
  ])(
    "fails for %s with %s when the plugin never shows it loaded (%j)",
    async (host, backend, extra, awaited, out) => {
      const probe = backendProbeRunner()

      const result = await probe([host, backend], extra)

      expect(result.code).toBe(1)
      expect(result.stdout).toBe(out)
      expect(result.stderr).toContain(`Probe failed: timed out waiting for ${awaited}`)
      expect(result.stderr).toContain("Last poll: the reply did not show it")
      expect(result.stderr).toContain("Server log (last 30 lines):")
      await until(probe.serverStopped)
    },
    15_000,
  )

  // A failed setup is final for that plugin revision, so the probe reports the host's error instead of polling on.
  test.each([
    ["with its id", "failed", "OC_MULTI_IMAGEGEN_BACKEND is empty"],
    ["without an id, after an active entry", "unidentified", "Cannot find module"],
  ])("fails at once on v2 when the host lists the plugin as failed %s", async (_name, plugin, error) => {
    const probe = backendProbeRunner()

    const result = await probe(["v2", "codex"], { FAKE_PLUGIN: plugin })

    expect(result.code).toBe(1)
    expect(result.stdout).toBe("")
    expect(result.stderr).toContain("Probe failed: the plugin did not load:")
    expect(result.stderr).toContain(error)
    expect(result.stderr).not.toContain("timed out")
    await until(probe.serverStopped)
  })

  test.each([
    ["after a refused connection, when the probe asks before its server is up", "client-first", true],
    ["when its server is up before the first request", "server-first", false],
  ])("backend stops its server %s", async (_name, order, refused) => {
    const probe = backendProbeRunner()
    const result = await probe(["v2", "codex"], { FAKE_ORDER: order })
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("plugin: active")
    expect(existsSync(probe.refused)).toBe(refused)
    await until(probe.serverStopped)
  })

  test("a signal while the probe waits stops its server", async () => {
    const probe = backendProbeRunner()
    const proc = probe.start(["v2", "codex"], { FAKE_PLUGIN: "missing", FAKE_SLEEP: "1" })

    await until(() => existsSync(probe.serverPid))
    proc.kill("SIGTERM")

    expect(await proc.exited).toBe(143)
    await until(probe.serverStopped)
  }, 15_000)

  test("an unknown host or backend is a usage error", async () => {
    expect((await backendProbeRunner()(["v3", "codex"])).code).toBe(2)
    expect((await backendProbeRunner()(["v2", "dall-e"])).code).toBe(2)
    expect((await backendProbeRunner()(["v2", "tools"])).code).toBe(2)
  })
})
