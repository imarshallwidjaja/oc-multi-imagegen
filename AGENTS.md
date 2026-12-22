# Agent instructions

## Progressive discovery

- Read `AGENTS.md` from the repository root inward to the files in scope. A closer file refines its parent; name any override explicitly.
- Before changing plugin behavior, read `src/AGENTS.md`. Before changing unit tests, read `tests/unit/AGENTS.md`.
- Keep verified, decision-changing rules at their narrowest true scope. Add nested instructions to existing directories only when they have distinct local rules; keep command inventories in their executable configuration.

## Working here

- Use `bun run test` for routine mocked tests. The live e2e suite is disabled unless `OC_E2E_LIVE=1`; `bun run test:e2e` sets it. Run live tests only when generation and account-quota use are in scope, and run the whole file: later stages reuse earlier outputs and must not call OpenCode when a prerequisite failed.
- Target OpenCode 2.6.6. Edit `src/`; `dist/index.js` is generated. Production image keys come from saved integrations or the OpenCode server’s namespaced environment variables, never plugin options. Build with `bun run build` and reload the process that loaded the plugin. The e2e and container harnesses build staged copies.
- Use the npm package for normal installation and a local checkout for development; follow `docs/getting-started.md` for setup and `docs/development.md` for development checks. `package.json` and `.github/workflows/ci.yml` own the executable commands.
- For a qualitative run with real agents on OpenCode 2.6.6, follow `docs/container-testing.md`. It uses account quota and a separate sandbox sign-in: run it only when asked, and never mount or print the host's OpenCode credential store. Use a new `init` sandbox per attempt and run cases one after another, never in parallel or in the background. Enter image API keys only at the sandbox’s interactive login prompt. Never copy or mount host credentials, export them, or make the plugin read a dotenv file. The backend comes from `OC_MULTI_IMAGEGEN_BACKEND` in the OpenCode server’s environment or from `backend` or `backends` plugin options; setting both fails the load.
- Ignored `.tmp/` material may include an upstream checkout. Treat it as reference data; this checkout's source and configuration govern tool names and workflows.
