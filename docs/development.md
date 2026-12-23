# Development

[README](../README.md) · [Getting started](getting-started.md) · [Providers](backends.md)

## Build and check

Install dependencies with `bun install --frozen-lockfile`. The repository's normal checks are:

```sh
bun run test
bun run typecheck
bun run check
bun run build
npm pack --dry-run
```

- `bun run test` runs the mocked unit suite only. Use it for routine work.
- `bun run check` runs Biome without rewriting files.
- `bun run build` produces `dist/index.js`. Rebuild and restart the loading OpenCode server after source changes.

Bare `bun test` also discovers the live e2e file. That file registers one skipped entry and does nothing else unless `OC_E2E_LIVE` equals `1`, which `bun run test:e2e` sets (see [live checks](#live-checks)). Bare `bun test` can also take that value from your shell or from a `.env` it loads.

The executable commands live in `package.json` and `.github/workflows/ci.yml`. The CI workflow runs frozen dependency installation, then the same checks, on pull requests and on pushes to `main`.

## Package contents

The package includes the generated entry point, `server.js`, the authored skill, README, topical guides, example images, license and package metadata. The container-testing runbook and `scripts/` remain source-checkout material. Local `.tmp/`, `.hive/`, credentials and development dependencies aren't published.

### Staged package

`scripts/stage-package.ts` builds and packs a copy of the checkout in a temporary directory, so the checkout's `dist/` is never rebuilt, deleted or packed.

- It copies `package.json`, `tsconfig.json`, `src/` and the entries of the manifest's `files` list other than `dist`.
- It copies files as Git sees them: tracked and untracked files that are not ignored, with uncommitted changes.
- It refuses a symbolic link among them before copying anything, so a link cannot bring an ignored file into the package.
- It then runs the package's own `build` script on the copy and packs the result.

### Package test

The package test in `tests/unit/index.test.ts` stages the package and installs the tarball into a consumer project. It copies the runtime dependency closure from the checkout's `node_modules`, so it needs no network. It then loads the package in a separate Node process and checks that:

- The installed `dist/index.js` and `server.js` are the staged bytes.
- The package name, `oc-multi-imagegen/server` and the `main` file load the same module, and its OpenCode 2 `setup` entry runs.
- `@opencode/plugin` doesn't resolve from the installed package's main module, whether from the package's own `node_modules` or a directory above it. The test then places a synthetic SDK inside the installed package to show that this check reports it.
- Local links and anchors resolve in the installed README and in every guide reached from it.

The test does not install dependencies from the registry or start OpenCode. The container runbook covers both: its `pack` uses the same staging, then installs the runtime dependencies with `npm install --omit=dev`.

## Host adapters

The default export is an OpenCode 2 plugin: OpenCode calls its `setup()`. OpenCode checks the root `server.js` entry before the package's `main`; both entries reach the same build. The source imports `@opencode/plugin` 2.6.6 for types only, so the SDK is not a runtime dependency. The package has no OpenCode 1 entry and no reader for OpenCode 1's `auth.json` or `OPENCODE_AUTH_CONTENT`.

### Source modules

| Module | Responsibility |
| --- | --- |
| `backend.ts` | Applies the [provider restrictions](backends.md#configuration) at load. |
| `v2.ts` | Registers the three tools in the `image` namespace and supplies host access. |
| `shared.ts` | Builds a flat input schema from the permitted providers' fields. |
| `imagegen.ts` | Owns the flows that image tools and model lookups share. |
| `models.ts` | Defines the Code Mode result schema and adds the plugin provider selector to each tool example and argument schema. |
| `codex.ts`, `openai-api.ts`, `nano-gpt.ts`, `gemini-api.ts`, `opencode.ts` | Own each provider's schemas, controls and requests. |
| `svg.ts` | Parses an SVG strictly with `saxes` and applies the [SVG checks](tool-reference.md#svg-checks). |

Execution validates the selector and passes every remaining argument to the chosen provider's strict parser. Test both the schema the host sees and direct `execute` calls.

### Image flow

An image call runs these steps in order:

1. Parse the arguments.
2. Ask for the tool's permission.
3. Resolve the session directory, then the credential.
4. On the `opencode` provider, check the model in the host's catalog and ask for `generate_image` on the model reference.
5. For a tool that takes references, read local files, or HTTPS URLs after a `webfetch` permission for each hop. Then read an optional mask: an alpha mask for the OpenAI Images API, or a binary black-and-white mask for the Gemini API.
6. Generate, then check for cancellation.
7. Save every returned image as native bytes with a matching extension, in the [formats the tool declares](tool-reference.md#output-files). `file-type` detects the binary formats, and `image-size` reads header dimensions without full pixel decoding.
8. When a call asks for `preview`, return the first saved image's bytes if it is a PNG, JPEG or WebP of at most 3.5 MiB, and the adapter attaches them to the response. Otherwise the message says why there is no preview.

`gemini-api.ts` passes Bun's fetch `timeout` option of 15 minutes. OpenCode 2.6.6 runs plugins on Bun, whose fetch otherwise fails after 300 seconds without data, and Nano Banana 3 sends nothing until the image is done. The host's cancellation signal still stops the request.

### Model lookups

With several providers, `imagegen_models({})` checks connection metadata and includes local entries. `{ all: true }` also checks eligible live catalogs.

- Codex, NanoGPT and Gemini API lookups use local information.
- OpenAI and OpenCode lookups use the shared lookup flow. It parses arguments, asks permission and resolves the credential without a session directory, then returns structured data for Code Mode and text for direct calls.

Derive model details from the same fields and limits the image tools enforce.

## Bundled skill

There is one authored skill at `skills/oc-multi-imagegen/SKILL.md`. It teaches image technique; tool arguments and provider limits remain in the tool descriptions, their argument descriptions and model information.

The plugin registers the skill through OpenCode's skill transform and leaves an existing skill with the same ID alone. It copies no file into a user directory. Missing or malformed packaged skill content fails plugin load. The tools work without loading the skill, and the plugin doesn't request skill permission.

## Live checks

`bun run test:e2e` spends account quota. It runs `tests/e2e/imagegen.test.ts` with `OC_E2E_LIVE=1`, the file's opt-in. It starts the OpenCode 2 `opencode` on your `PATH` as a private standalone server, separate from any shared background service, with your OpenCode ChatGPT sign-in. The agent calls the Codex provider's image tools as direct tools, and the calls are real authenticated image requests. When `OC_E2E_LIVE` is not `1`, the file stages nothing, creates no directory and starts no OpenCode process.

The file is one journey, so run it whole:

| Stage | Expected result | Needs |
| --- | --- | --- |
| A | Saves `character.png` | Nothing |
| B | Asks for the same path and gets the versioned `character-v2.png` | A |
| C | Combines both with an edit. Passes only if the event output shows a completed `imageedit` call with both earlier images as references. | A and B |
| D | A transparent sticker | Nothing |

Each stage checks its prerequisites first. When A did not pass, B and C fail with "not run" before they start OpenCode, and D still runs.

- **Agent model:** export `OPENCODE_MODEL` in the invoking shell, or leave it unset for the host default. The test process disables automatic `.env` loading.
- **Package under test:** before the first stage, the run stages the package (see [staged package](#staged-package)), installs the tarball with its runtime dependencies under one temporary directory, and points a temporary OpenCode config at that copy.
- **Environment:** OpenCode gets a filtered copy of your environment with `OC_MULTI_IMAGEGEN_BACKEND` set to `codex`. The test file lists the variables it keeps and removes.
- **Timeout:** a run that passes 10 minutes gets SIGTERM and, 10 seconds later, SIGKILL. The test reports that as a timeout, and any other exit status or signal as itself.
- **Evidence:** the run prints the work directory, the config directory and `EVIDENCE_DIR`, which keeps each stage's JSON event output. It leaves all three for review.

For real-agent runs in containers, use the [container-testing runbook](https://github.com/imarshallwidjaja/oc-multi-imagegen/blob/main/docs/container-testing.md) from a source checkout. It is a manual procedure outside CI, and it describes its own hosts, providers and credential handling.

[Compatibility and recorded coverage](backends.md#compatibility-and-recorded-coverage) lists past live runs. Mocked coverage, a build or a successful example doesn't establish live parity across every host, model and provider.

### NanoGPT direct-tool matrix

`scripts/nanogpt-live.ts` calls the checkout's NanoGPT provider through its real shared `tool.run` flow with a minimal host. It doesn't start or restart an OpenCode server. Run it from a source checkout, and give each invocation a new absolute directory.

#### Preflight

Before a paid attempt, run the preflight:

```sh
bun --no-env-file run scripts/nanogpt-live.ts --preflight /absolute/new-preflight-directory
```

The preflight reads no credential and sends nothing over the network. It runs the first two cases of the matrix, Qwen generation and Qwen editing, through the same flow and collectors as a live run:

- The generation gets a synthetic response that holds the subject fixture, so the request, response and output collectors all run and `1-generate.png` is saved.
- The edit's transport fails on purpose once its request and both references are recorded. The run stops there, as a live run stops at its first failure.

It exits 1, and its last line is `1-edit: failed after request-recorded (controlled-transport-failure); evidence: <report path>`. Confirm that:

- `report.json` shows `1-generate` at `output-saved`.
- `report.json` shows `1-edit` at `request-recorded` with two references whose hashes match `subject.png` and `pattern.png` in that order.
- Both fixtures are in the directory.

`tests/unit/nanogpt-live.test.ts` runs the same preflight and checks that report. It also checks the missing-credential refusal. Each test uses a temporary directory.

#### Live matrix

This command spends NanoGPT account credit:

```sh
bun --no-env-file run scripts/nanogpt-live.ts --live /absolute/new-evidence-directory
```

The runner reads the key only from `OC_MULTI_IMAGEGEN_NANOGPT_API_KEY` in its own environment, after the permission step, and fails if the variable is missing. It reads no saved credential. `--no-env-file` stops Bun from loading a `.env` file into that environment, so export the variable in the invoking shell.

The matrix runs ten serial requests:

| Model | Generation | Two-reference edit |
| --- | --- | --- |
| Qwen Image 3 Pro | `1k`, `aspect_ratio: auto` | `1k` |
| Seedream's base ID | `1k` | `1k` |
| WAN 2.7 Image Pro | `4k`, then `auto` as the last case | `2k` |
| Muse | `1:1` | `1:1` |
| Seedream's `/edit` ID | None | `1k` |

The run stops on the first failure without retrying. Preserve the failed report separately before any input correction.

#### Report

Each case in `report.json` records `lastCompleted`, the last boundary the runner observed: `started`, `permission-granted`, `credential-resolved`, `request-recorded`, `response-recorded` or `output-saved`.

A failed case also records `failure`:

- `missing-credential`
- `controlled-transport-failure`
- `unexpected-request`, a preflight request other than the image request
- `error`. The provider or runtime message is not recorded, because it can hold signed URLs or payloads.

`report.json` retains the Git identity, safe prompts and controls, ordered reference byte counts and hashes, HTTP status, response shape, and each output's actual path, MIME type, dimensions and hash. Keys, authorization headers, signed URLs and full base64 payloads are omitted. Inputs are stored once.

Open every output and compare the subject identity from Image 1, the pattern from Image 2 and the requested change. Saved headers alone do not establish reference retention. Keep visual findings alongside the report. The runner and local evidence are excluded from the npm package.

## Release to npm

The [publish workflow](https://github.com/imarshallwidjaja/oc-multi-imagegen/blob/main/.github/workflows/publish.yml) runs when a `v*` tag is pushed. It fails if the tag doesn't equal `v` followed by the version in `package.json`. It then runs the normal checks, and publishes only after they pass. It doesn't create a GitHub release.

The workflow publishes through npm Trusted Publishing, with GitHub's OIDC identity rather than an npm publishing secret. A manual **Run workflow** execution runs verification only and never publishes, even when run against a tag.

### Trusted publisher setup

Configure the npm package's **Settings > Trusted Publisher > GitHub Actions** with these values:

- User `imarshallwidjaja`
- Repository `oc-multi-imagegen`
- Workflow filename `publish.yml`, which must match exactly
- No environment name
- **Allow npm publish** enabled

npm generates provenance automatically for this public workflow and package. A new configuration expires unless a publish succeeds within two days of creating it, so create it when a release is ready. npm's [trusted publishing guide](https://docs.npmjs.com/trusted-publishers) has the current rules.

### Publish a tagged version

npm versions are immutable: the same name and version can't be republished. Each release needs a new version and a matching tag.

1. Update the version in `package.json` and in version-pinning examples.
2. Run the [checks](#build-and-check) and commit the changes.
3. Merge the release into `main`, push it and wait for its CI run to pass. The workflow doesn't check that a tag is on `main`, so do this before you tag:

   ```sh
   git switch main
   git push origin main
   ```

4. Tag the commit that `origin/main` points to, and push the tag. Pushing the tag starts the publish. For v4.0.0:

   ```sh
   git fetch origin
   git tag v4.0.0 origin/main
   git push origin v4.0.0
   ```

5. Check the **Publish to npm** run in GitHub Actions.
6. Verify the registry version, and install it by name in a fresh directory.

### Manual publishing

This route publishes from your machine with your npm account. After it, pushing the matching tag can't publish the same version again.

1. Run the normal checks, including the build. `npm pack` doesn't build, so it packs whatever `dist/` holds.
2. Confirm your npm account, then pack:

   ```sh
   npm whoami
   npm pack
   ```

3. Inspect the file list, and test the generated tarball in a separate directory with only production dependencies. Import both `oc-multi-imagegen` and `oc-multi-imagegen/server`, and check that the plugin and its bundled skill load without `@opencode/plugin` installed.
4. Publish the exact tarball you verified, using its actual filename:

   ```sh
   npm publish ./oc-multi-imagegen-4.0.0.tgz --access public --browser=false
   ```

   Browser-based authentication or 2FA approval may still be required. `--browser=false` prints the URL rather than opening a browser on the publishing machine.

5. Verify the registry version, and install it by name in a fresh directory.
6. Keep the source changes on GitHub consistent with the published package.
