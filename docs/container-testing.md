# Container testing with OpenCode 2.6.6

Use this procedure from a source checkout to test the packed plugin with `codex` or `openai-api`. It doesn't cover `nano-gpt`, `gemini-api` or `opencode`. The [helper](../scripts/opencode-container.sh) pins the OpenCode image by digest. For routine checks, `bun test tests/unit/container.test.ts` uses fake Docker, OpenCode and HTTP responses.

The load checks need no sign-in or model. **Run the agent checks only with approval to spend account quota.** Each attempt needs a fresh sandbox and a separate sign-in. Run commands one at a time in the foreground. Stop on failure and follow [Cleanup](#cleanup), including after an interrupted sign-in.

## Prepare a sandbox

Use Linux or WSL with Bash 4.4+, GNU coreutils, Git, tar, Docker, Bun, npm and `jq`. Docker and npm need network access. Run the following from the repository root:

```bash
bun install --frozen-lockfile
S=scripts/opencode-container.sh
OC_SANDBOX=$("$S" init)
export OC_SANDBOX
"$S" pack
"$S" prepare v2 allow codex
"$S" run v2 version -- --version
```

Expect version `2.6.6`. `init` creates a private directory under `TMPDIR` (default `/tmp`), outside the repository and its worktrees. Use the exact path it prints. `pack` builds a staged copy, runs `npm pack` and installs runtime dependencies in the extracted package. It leaves the checkout's `dist/` alone. Keep `identity.txt` for the commit, count of uncommitted paths and SHA-256 hashes of the build and tarball.

Choose one `prepare v2 <mode> <provider>` combination for each attempt. For the OpenAI Images API, replace `codex` above with `openai-api`. The helper pins `OC_MULTI_IMAGEGEN_BACKEND` to the selected provider inside each container. Omitting the provider in `prepare` pins `codex`.

| Mode | Expected tool access |
| --- | --- |
| `allow` (default) | Code Mode through `execute`, the `oc-multi-imagegen` skill, the provider's tools and reads of saved image formats |
| `tool-only` | Direct image tools, with `execute`, the skill and file reads denied |
| `ask` | Direct image tools that request permission; use for the refusal check below |

Keep the default-deny rule. It prevents shell access and limits the agent's ability to read private files. The helper runs containers as your user and mounts private HOME and XDG directories under `$OC_SANDBOX/v2`, a work directory at `/work` and the packed plugin at `/pluginpkg`. Containers inherit no variables from your shell. They receive only the HOME and XDG paths, `OC_MULTI_IMAGEGEN_BACKEND` set to `codex` or `openai-api`, and a fixed server password for the load-check probes.

## Load checks

Run these before signing in. Match the provider argument to `prepare`:

```bash
"$S" skills v2
"$S" backend v2 codex
```

- `skills` must list `oc-multi-imagegen` exactly once. Compare its content with the packaged `skills/oc-multi-imagegen/SKILL.md` below the frontmatter.
- `backend` checks `/api/plugin` for an active `/pluginpkg` and `/api/skill` for the plugin's skill. For `codex`, expect `integration: none` and `connections: none` for `openai-images`.
- For `"$S" backend v2 openai-api`, expect the `openai-images` integration with key and environment methods. The probe sets a placeholder for `OC_MULTI_IMAGEGEN_OPENAI_API_KEY` and checks that the host lists the environment connection. A saved key would change that list.

For a negative load check, prepare a **separate** sandbox and skip sign-in. The check overwrites `v2/backend`, so do not run it in the sandbox you will sign in to. In that sandbox, run `printf bogus >"$OC_SANDBOX/v2/backend"` followed by `"$S" backend v2 codex`. Expect a nonzero status and a failed plugin entry that names `OC_MULTI_IMAGEGEN_BACKEND`. Then follow [Cleanup](#cleanup) for that sandbox.

For the reload check, prepare a **separate** sandbox and skip sign-in. `"$S" lifecycle v2` edits the packaged skill and `server.js`, then removes the plugin from the sandbox config. Expect these lines, in order, from one running server:

```text
loaded: entries=1 marker=0
updated: entries=1 marker=1
removed: entries=0
```

## Interactive sign-in

Use a private terminal. Do not record or redirect the login session, copy or mount host credentials, export credentials, or print keys, device codes or the container environment. Each `login` starts a disposable container with Docker logging disabled. The next container uses the same sandbox data.

```bash
"$S" login v2 openai
```

Follow the Codex device code (legacy) instructions in the terminal. Complete authorization yourself in a browser, before the container reaches the `OC_TIMEOUT` limit (default 300 seconds). Use this sign-in for the chat model on both providers and for Codex image calls.

Only for `openai-api`, also run:

```bash
"$S" login v2 openai-images
```

Enter the image API key at the masked prompt. The sandbox's OpenCode integration stores it. The helper accepts no key argument or dotenv file.

Choose an available chat model for the account. Replace the example ID if needed:

```bash
export OC_MODEL=openai/gpt-6.1-sol-fast
```

## Agent checks

For a smoke check, prepare and sign in with `allow`, then run:

```bash
"$S" cases v2 smoke
```

Repeat in a fresh sandbox prepared with `tool-only` to check direct calls.

Use **one** case set per sandbox. `cases` refuses earlier work or case logs and stops at the first nonzero container exit. It also stops with status 1 when a case exits 0 without the file that a later case edits: `lighthouse.png` from case A, or `smoke-generate.png` from case G, in `v2/work`. The file must be regular and nonempty. A symbolic link does not count.

| Command | Expected calls and files |
| --- | --- |
| `"$S" cases v2 smoke` | G: `imagegen` saves `smoke-generate.png`. E: `imageedit` uses that file and turns the red lantern blue in `smoke-edit.png`. Both requests use low quality and 1536x1024. |
| `"$S" cases v2 full` | A: a wide `lighthouse.png`. B: a red `lantern-sticker.png` with transparent margins. C: `imageedit` uses A to add a storm and light the lamp in `lighthouse-storm.png`. D: `imagegen` creates the first screen and `imageedit` uses it to make a matching second screen, saved as `plan-screen.png` and `shopping-screen.png`. |
| `"$S" cases v2 formats` | `openai-api` only. Look for `imagegen_models` before generation. V: `lantern-logo.svg` with vector shapes. F: `lantern-loop.gif` with four 768x768 frames at 150 ms each. |

### Permission refusal

In a fresh sandbox prepared with `ask`, sign in to the chat model. Leave `probe-ref.png` absent. Run each command separately:

```bash
"$S" run v2 ask -- run --standalone --format json --model "$OC_MODEL" \
  "Use imagegen to create a red lantern at probe.png, size 1536x1024." >"$OC_SANDBOX/logs/ask.out"
"$S" run v2 ask-edit -- run --standalone --format json --model "$OC_MODEL" \
  "Use imageedit to turn probe-ref.png blue and save probe-edit.png, size 1536x1024." >"$OC_SANDBOX/logs/ask-edit.out"
ls -A "$OC_SANDBOX/v2/work"
```

Expect a permission error for each direct tool and an empty work directory. A missing-reference error would mean the edit reached file loading before permission was settled.

### Review the results

Check the events even if the command exited zero. `logs/v2-case-<letter>.out` holds JSON events and `.err` holds diagnostics. Keep these files private. This summary omits prompts, image bytes and tool output:

```bash
jq -c 'select(.type == "tool_use") | .part |
  {tool, status: .state.status, script_error: .state.metadata.metadata.error,
   calls: [.state.metadata.metadata.toolCalls[]? | {tool, status}]}' "$OC_SANDBOX"/logs/*.out
```

In `allow`, check for `skill` with ID `oc-multi-imagegen` before the first image call. Look inside `execute` for calls through `tools.image`, including `imagegen` and `imageedit`. Check each nested status and the script error flag because a completed `execute` can contain a failed call. In `tool-only`, expect direct `image_imagegen` and `image_imageedit` calls without a skill call. The direct lookup tool is `image_imagegen_models`.

Compare the requested sizes, reference paths and saved files in `v2/work`. Open each result and check the visual change, transparency or animation. Record the model, provider, mode, case, failing step and any provider restriction. A model that skips a tool leaves that path unverified.

## Cleanup

`OC_TIMEOUT` is a positive whole number of seconds per container (default 300). A timeout returns 124. On Ctrl-C or SIGTERM, wait for the helper to stop its container by ID. If Docker cannot confirm removal, the helper reports the ID and stops the sequence. After an interruption or an uncertain stop, check the sandbox label and stop only the identified container:

```bash
docker ps -a --filter "label=ocimg.sandbox=$OC_SANDBOX"
```

Once Docker confirms the sandbox has no running containers, run:

```bash
"$S" clean
```

`clean` refuses if it cannot list containers or one is still running. It removes the sandbox's OpenCode data, home, config, state and cache. The images, logs, package and identity remain for review. Remove the private sandbox when you have finished reviewing it.
