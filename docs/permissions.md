# Permissions

[README](../README.md) · [Getting started](getting-started.md) · [Providers](backends.md)

Each permission request names an action and a resource. For this plugin, the action is the tool's name and the resource is the provider ID:

| Provider | Actions that request permission | Resource |
| --- | --- | --- |
| Codex | `imagegen`, `imageedit` | `codex` |
| OpenAI Images API | `imagegen`, `imageedit`, `imagegen_models` | `openai-api` |
| NanoGPT | `imagegen`, `imageedit` | `nano-gpt` |
| Gemini API | `imagegen`, `imageedit` | `gemini-api` |
| OpenCode | `imagegen`, `imageedit`, `imagegen_models` | `opencode` |

- The plugin asks before it reads credentials or references, or contacts the provider.
- A grant for one provider doesn't cover another.
- `imagegen` and `imageedit` are separate actions. Allow both for an agent that should create and edit images.
- `imagegen_models` is also separate. Allow it for an agent that should look up models before choosing one, which the tool descriptions ask agents to do.
- Image calls on the `opencode` provider need a second permission, [`generate_image`](#opencode-provider-and-generate_image).
- References given as URLs need [`webfetch`](#reference-urls).

## Rules

Rules go in the `permissions` list of the OpenCode configuration. The last matching rule wins, so put the broad rule first and the narrower ones after it.

This example limits image work to Codex. It allows generation, editing, the model lookup and the bundled skill, and denies everything else:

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

The `backend` option pins the plugin to Codex, so the tools offer no other provider to any agent on that server. It isn't a per-agent setting. Keep the pin with these rules. Without it, the plugin offers every provider, and the deny rule refuses the live lookups of the OpenAI Images API and `opencode` when their connections are available. `imagegen_models({ all: true })` then fails at the first refused lookup.

If the server environment already sets `OC_MULTI_IMAGEGEN_BACKEND`, set it to `codex` and leave `options` out. Setting both fails the plugin load (see [provider restrictions](backends.md#configuration)).

### Use other providers

1. Select the provider in the pin: `backend` for one, `backends` for several.
2. Copy only the actions the agent needs, with `resource` set to that provider ID. For example, `imagegen_models` on `openai-api` allows listing models without generating.
3. For `opencode` image calls, also grant the [model permission](#opencode-provider-and-generate_image).

The OpenAI Images API, NanoGPT and the Gemini API also need an image key; see [providers](backends.md).

A rule with `resource: "*"` allows the action on every provider the plugin offers. If one provider uses a subscription and another bills an API key, name the provider in each allow rule instead. For example, allow `imagegen` and `imageedit` on `codex`, and add `openai-api` rules only for agents that should spend that key's credit.

### Code Mode and direct tools

An agent that uses Code Mode needs `execute` allowed alongside the image actions. An agent whose rules deny `execute` gets the allowed image tools as direct tools instead.

[Tool paths](tool-reference.md#tool-paths) differ between the two, but the permission actions are always `imagegen`, `imageedit` and `imagegen_models`.

### Unattended Code Mode lookups

OpenCode checks an automation that runs a Code Mode program when the automation is created and before each run. It checks `execute` and each tool action the program uses on the resource `*` (OpenCode 2.6.6, `packages/core/src/automation/code.ts`). A rule scoped to `codex` doesn't match that check. Creating the automation through the OpenCode API then fails with HTTP 403:

| Rules | Error |
| --- | --- |
| The Codex rules above, which deny `execute` | `Permission denied: execute` |
| `execute` allowed on `*`, `imagegen_models` allowed only on `codex` | `Permission denied: imagegen_models`, when the program calls `imagegen_models` |

For a Codex-only automation that only looks up models, allow both actions on `*`:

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

Use this wildcard only while the plugin is pinned to Codex, whose lookup answers from local information. Without the pin, the same rule also allows the live lookups of the OpenAI Images API and `opencode`. A lookup needs no `imagegen` or `imageedit` grant, so keep any image-generation rules scoped to `codex`.

## OpenCode provider and generate_image

On the `opencode` provider, `imagegen` and `imageedit` ask for two permissions, in this order:

1. The plugin's own action, `imagegen` or `imageedit`, on the resource `opencode`.
2. OpenCode's `generate_image` action, on the exact model the call names: `providerID/modelID`, or `providerID/modelID#variant` when the call names a variant.

Both must be allowed. A denial of either stops the call before any reference is read or a generation starts. `imagegen_models` asks only for its own permission on `opencode`.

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

The other four providers don't ask for `generate_image`. Nano Banana 3 needs it only through `opencode`, as `google/gemini-nano-banana-3`, and not through `gemini-api`.

OpenCode's built-in `generate_image` tool uses the same action, so these rules also govern that tool for the same models.

### Model patterns

A `generate_image` rule matches the whole model reference:

| In a rule | Matches |
| --- | --- |
| `*` | Any characters, including `/` and `#` |
| `?` | Exactly one character |
| Backslash | Treated as a slash |

Use `"resource": "*"` to allow every model, or a pattern such as `openrouter/*` for one provider.

Patterns work only in rules. `imagegen` and `imageedit` refuse a `model` that contains `*`, `?` or a backslash before they request any permission, so every request names an exact model.

### Saved approvals

When OpenCode asks and you choose **Allow always**, it saves an allow rule for the project. The tool that asks decides what the rule covers:

| Request | Saved rule covers |
| --- | --- |
| The plugin's `imagegen`, `imageedit` or `imagegen_models` | That action on the one provider ID |
| The plugin's `generate_image` request | That exact model and variant |
| OpenCode's built-in `generate_image` tool | `generate_image` on every model |

An approval saved from the built-in tool therefore also satisfies the plugin's `generate_image` check for every model.

A saved approval never overrides a configured `deny` rule. To keep a model unavailable whatever is approved later, deny `generate_image` on both its reference and its variants, after any broader allow rule. For example, deny `google/gemini-nano-banana-3` and `google/gemini-nano-banana-3#*`. A rule for the reference alone doesn't cover the variants.

## Skills and model information

The bundled `oc-multi-imagegen` skill is guidance. An agent can generate images with the skill denied, and allowing only the skill doesn't allow generation. The plugin itself never asks for a `skill` permission.

What `imagegen_models` asks for depends on the call:

| Call | Permission | What it reads |
| --- | --- | --- |
| `{}` with several providers permitted | None | Connection status of every permitted provider, and local model information |
| `provider` set to `codex`, `nano-gpt` or `gemini-api` | None | Local information only |
| `provider: "openai-api"` | `imagegen_models` on `openai-api` | The image key, then one `GET /v1/models` request to OpenAI |
| `provider: "opencode"` | `imagegen_models` on `opencode` | OpenCode's catalog of image models |
| `{ all: true }` | One request for each live lookup it reaches | Everything above |

- No lookup generates an image, or reads or writes files.
- With exactly one provider permitted, `{}` runs that provider's own lookup, with the permission shown for it.
- For `{ all: true }`, a denial or cancellation stops the whole call without a partial result. When you need one provider, pass `provider` instead.
- The connection overview checks whether a key variable is present. It doesn't read credential values or OpenCode's model catalog.
- Connection status and local model information are visible to any agent that has the tool. To hide a provider completely, use `disabledProviders` or another [provider restriction](backends.md#configuration).

## Reference URLs

An `images` entry or a `mask` given as an HTTPS URL needs OpenCode's `webfetch` permission, the same one its webfetch tool uses. The image permission doesn't cover it. The plugin asks for `webfetch` on each URL, including every redirect target, before fetching it.

The request names the URL as the resource. A saved approval covers the URL's origin and the paths below it (`https://example.com` and `https://example.com/*`). For an origin that contains `*`, nothing is saved, because the rule could match other hosts.

A denied URL stops the call before that URL or any later one is fetched.

## File access

The image permission covers the whole operation, including writing the output and reading local references. The plugin asks for no separate file permission: `out`, `images` and `mask` accept absolute paths outside the project as well as relative paths.

An agent that inspects a result also needs a `read` rule. Scope it to the generated files you intend, and include the file types the provider can return:

| Provider | Files to allow |
| --- | --- |
| Codex, NanoGPT, OpenCode | PNG, JPEG (`.jpg` and `.jpeg`), WebP |
| OpenAI Images API | PNG, JPEG, WebP, GIF, SVG |
| Gemini API | PNG, JPEG, SVG, and `.search.html` for grounded calls |

A Gemini API SVG call also returns a PNG preview. The `.search.html` file holds Google Search Suggestions, which the agent must read to show them to the user.

File names can change: the extension follows the returned format, additional images get `-1`, `-2` and so on, and existing files are kept by adding a `-vN` suffix. Use the returned `out` and `outputs` paths for reads and later edits.

The plugin asks for no separate billing approval. Grant image permissions only to agents and subagents that should use that provider's quota.
