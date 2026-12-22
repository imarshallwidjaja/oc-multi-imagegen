# Permissions

[README](../README.md) · [Getting started](getting-started.md) · [Providers](backends.md)

Image calls, and the model lookups of the OpenAI Images API and the `opencode` provider, request permission before reading credentials or references or contacting the provider. The permission action is the invoked tool's name; the resource is the provider ID.

| Provider | Actions that request permission | Resource |
| --- | --- | --- |
| Codex | `imagegen`, `imageedit` | `codex` |
| OpenAI Images API | `imagegen`, `imageedit`, `imagegen_models` | `openai-api` |
| NanoGPT | `imagegen`, `imageedit` | `nano-gpt` |
| Gemini API | `imagegen`, `imageedit` | `gemini-api` |
| OpenCode | `imagegen`, `imageedit`, `imagegen_models` | `opencode` |

The `opencode` provider's `imagegen` and `imageedit` also need OpenCode's `generate_image` permission; see [OpenCode provider and generate_image](#opencode-provider-and-generate_image).

A grant saved for one provider doesn't grant another. On every provider, `imageedit` is a separate action from `imagegen`: allow both for an agent that should create and edit images. The `imagegen_models` of the OpenAI Images API and the `opencode` provider is a separate action too; allow it for an agent that should look up the available models before choosing one, which the tool descriptions ask agents to do.

## Rules

Rules go in the `permissions` list of the OpenCode configuration. The last matching rule wins, so put the broad rule first and the narrower ones after it.

This example limits image work to Codex. The plugin option `backend: "codex"` pins the plugin load to Codex, so the shared tools offer no other provider to any agent on that server. The pin is not a per-agent setting. The rules allow image generation, editing and the local model lookup on `codex`, plus the bundled skill:

```jsonc
{
  "plugins": [{ "package": "oc-multi-imagegen", "options": { "backend": "codex" } }],
  "permissions": [
    { "action": "*", "resource": "*", "effect": "deny" },
    { "action": "imagegen", "resource": "codex", "effect": "allow" },
    { "action": "imageedit", "resource": "codex", "effect": "allow" },
    { "action": "imagegen_models", "resource": "codex", "effect": "allow" },
    { "action": "skill", "resource": "oc-multi-imagegen", "effect": "allow" }
  ]
}
```

Keep the pin with these rules. Without it the plugin offers every provider, and the deny rule refuses the live lookups of the OpenAI Images API and `opencode` when their connections are available. `imagegen_models({ all: true })` then fails at the first refused lookup. If the server environment already sets `OC_MULTI_IMAGEGEN_BACKEND`, set it to `codex` and leave `options` out: setting both fails the plugin load (see [provider restrictions](backends.md#configuration)).

To use another provider, select it in the pin (`backend` for one provider, `backends` for several) and copy only the actions the agent needs, with `resource` set to that provider ID. For example, add `imagegen_models` on `openai-api` to allow listing without generation. The OpenAI Images API, NanoGPT and the Gemini API also need an image key; see [providers](backends.md). For `opencode` image calls also grant [model permission](#opencode-provider-and-generate_image).

The plugin registers all three tools in the `image` namespace (see [tool paths](tool-reference.md#tool-paths)). The permission actions stay the bare tool names (`imagegen`, `imageedit`, `imagegen_models`) on the provider resource.

When one load runs several providers, a rule with `resource: "*"` allows the action on every loaded provider. If you mix a provider that uses a subscription or free access with one that bills an API key, name the resource in each allow rule instead. For example, allow `imagegen` and `imageedit` with `"resource": "codex"`, and add rules with `"resource": "openai-api"` only for agents that should spend that key's credit.

An agent that uses Code Mode needs `execute` allowed alongside the image actions. An agent whose rules deny `execute` gets the allowed image tools as direct tools instead.

### Unattended Code Mode lookups

An OpenCode automation that runs a Code Mode program checks `execute` and each tool action the program uses on the resource `*`, when the automation is created and before each run (OpenCode 2.6.6, `packages/core/src/automation/code.ts`). A rule scoped to `codex` doesn't match that check. With the Codex rules above, which deny `execute`, creating such an automation through the OpenCode API fails with HTTP 403 `Permission denied: execute`. With `execute` allowed on `*` and `imagegen_models` still allowed only on `codex`, creating an automation that calls `imagegen_models` fails with HTTP 403 `Permission denied: imagegen_models`.

To create and run a Codex-only automation that only looks up models through the OpenCode API, allow `execute` and `imagegen_models` on `*`:

```jsonc
{
  "plugins": [{ "package": "oc-multi-imagegen", "options": { "backend": "codex" } }],
  "permissions": [
    { "action": "*", "resource": "*", "effect": "deny" },
    { "action": "execute", "resource": "*", "effect": "allow" },
    { "action": "imagegen_models", "resource": "*", "effect": "allow" }
  ]
}
```

Use the wildcard only while the plugin is pinned to Codex. The pin leaves Codex as the only provider, and the Codex lookup answers from local information, so the wildcard allows no live lookup. Without the pin, the same rule also allows the live lookups of the OpenAI Images API and `opencode`. A lookup needs no `imagegen` or `imageedit` grant, so keep any image-generation rules scoped to `codex`.

## OpenCode provider and generate_image

On the `opencode` provider, `imagegen` and `imageedit` ask for two permissions, in this order, before any reference is read or a generation starts:

1. The plugin's own action, `imagegen` or `imageedit`, on the resource `opencode`.
2. OpenCode's `generate_image` action, on the exact model reference the call names: `providerID/modelID`, or `providerID/modelID#variant` when the call names a variant. This is the permission OpenCode's built-in `generate_image` tool uses.

Both must be allowed. A denial of either stops the call before references are read. `imagegen_models` asks only for its own `imagegen_models` permission on `opencode`; it doesn't ask for `generate_image`. The Codex, OpenAI Images API, NanoGPT and Gemini API providers don't ask for `generate_image`. The `opencode` route to Nano Banana 3 (`google/gemini-nano-banana-3`) does, because it runs through OpenCode's image generation.

This example lets an agent create and edit images with one model and its `hd` variant:

```jsonc
{
  "permissions": [
    { "action": "*", "resource": "*", "effect": "deny" },
    { "action": "imagegen", "resource": "opencode", "effect": "allow" },
    { "action": "imageedit", "resource": "opencode", "effect": "allow" },
    { "action": "imagegen_models", "resource": "opencode", "effect": "allow" },
    { "action": "generate_image", "resource": "openrouter/black-forest-labs/flux-2-pro", "effect": "allow" },
    { "action": "generate_image", "resource": "openrouter/black-forest-labs/flux-2-pro#hd", "effect": "allow" }
  ]
}
```

A `generate_image` rule matches the whole model reference. In a rule, `*` matches any characters, including `/` and `#`, `?` matches exactly one character, and backslashes are normalized to slashes. Patterns work only in rules. `imagegen` and `imageedit` refuse a requested `model` that contains `*`, `?` or a backslash during argument validation, before any permission is requested, so the reference they ask about is always exact. Use `"resource": "*"` to allow every model, or a pattern such as `openrouter/*` for one provider. A `generate_image` rule also governs OpenCode's built-in `generate_image` tool for the same models.

### Saved approvals

When OpenCode asks and you choose **Allow always**, it saves an allow rule for the project with the pattern the requesting tool proposes:

- The plugin's `imagegen`, `imageedit` and `imagegen_models` requests propose the provider ID, such as `opencode`.
- The plugin's `generate_image` request proposes the exact model reference, so the saved rule covers that model and variant only.
- OpenCode's built-in `generate_image` tool proposes `*`. Choosing **Allow always** there saves `generate_image` for every model, which also satisfies the plugin's `generate_image` check for every model.

A saved approval never overrides a configured `deny` rule. To keep a model unavailable whatever is approved later, deny its `generate_image` reference in your configuration.

## Skills and model information

The bundled `oc-multi-imagegen` skill is guidance, not an execution dependency. With image tools allowed and the skill denied, the agent can still generate using the tool descriptions. Allowing only the skill doesn't allow generation. The plugin never asks for a separate `skill` permission.

With several providers permitted, `imagegen_models({})` checks connection metadata and environment override presence without a provider permission request. It reveals the connection status of every permitted plugin provider. Use [provider restrictions](backends.md#configuration) to exclude a provider from discovery and calls. This overview never reads credential values or the host model catalog.

With `provider: "codex"`, `"nano-gpt"` or `"gemini-api"`, `imagegen_models` answers locally without host access or a permission request. With a single configured provider, omitting `provider` performs that provider's lookup, including the permission checks below.

`{ all: true }` checks metadata and requests each applicable live permission separately, so it needs a grant for every live lookup it reaches. A denial or cancellation stops the whole call without a partial result. When you need only one provider, call its lookup with `provider` instead. Local entries and connection metadata are visible whenever the tool is available. Use `disabledProviders` to hide a plugin provider entirely.

On the OpenAI Images API, `imagegen_models` asks for its permission, then reads the image key and sends one `GET /v1/models` request to OpenAI. It reads and writes no files and generates nothing.

On the `opencode` provider, `imagegen_models` asks for its permission, then reads OpenCode's catalog of image models. It reads and writes no files and generates nothing.

## Reference URLs

An `images` entry or a `mask` given as an HTTPS URL is downloaded under the host's `webfetch` permission, the one OpenCode's own webfetch tool uses. The image permission alone doesn't cover it. Each URL, including every redirect target, asks for `webfetch` on that URL before it is fetched, so allow `webfetch` for an agent that passes reference URLs.

The request names the URL as the resource. A saved grant covers the URL's origin and the paths below it (`https://example.com` and `https://example.com/*`). An origin that contains `*` saves nothing, so such a grant can't turn into a wildcard rule for other hosts.

A denied URL stops the call before that URL or any later one is fetched.

## File access

The image permission covers the whole operation, including its output and reference paths. The plugin doesn't ask for separate file-access permissions: `out`, `images` and `mask` accept absolute paths outside the project as well as relative paths.

An agent that inspects the result also needs a suitable `read` rule. Scope it to the generated files you intend, allowing PNG, JPEG (`.jpg` and `.jpeg`) and WebP paths when those formats can be returned, GIF paths when the OpenAI Images API can return them, and SVG paths when the OpenAI Images API or the Gemini API can return them. A Gemini API SVG call also saves a PNG preview, and a grounded Gemini API call can save Search Suggestions as a `.search.html` file beside the image, which the agent needs to read to show them to the user. The output extension can change to match the provider's bytes, and a provider can return several images saved with `-1`, `-2` suffixes, so use the returned `out` and `outputs` paths for reads and subsequent edits. A billed API call asks for no additional billing approval beyond the image permission, so keep image-tool access consistent with the quota you want an agent or subagent to use.
