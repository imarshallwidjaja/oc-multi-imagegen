# Permissions

[README](../README.md) · [Getting started](getting-started.md) · [Backends](backends.md)

Image calls, and the model lookups of the OpenAI Images API and the `opencode` backend, request permission before reading credentials or references or contacting the provider. The permission action is the invoked tool's name; the resource is the backend ID.

| Backend | Actions that request permission | Resource |
| --- | --- | --- |
| Codex | `imagegen`, `imageedit` | `codex` |
| OpenAI Images API | `imagegen`, `imageedit`, `imagegen_models` | `openai-api` |
| NanoGPT | `imagegen`, `imageedit` | `nano-gpt` |
| OpenCode | `imagegen`, `imageedit`, `imagegen_models` | `opencode` |

The `opencode` backend's `imagegen` and `imageedit` also need OpenCode's `generate_image` permission; see [OpenCode backend and generate_image](#opencode-backend-and-generate_image).

A grant saved for one backend doesn't grant another. On every backend, `imageedit` is a separate action from `imagegen`: allow both for an agent that should create and edit images. The `imagegen_models` of the OpenAI Images API and the `opencode` backend is a separate action too; allow it for an agent that should look up the available models before choosing one, which the tool descriptions ask agents to do.

## Rules

Rules go in the `permissions` list of the OpenCode configuration. The last matching rule wins, so put the broad rule first and the narrower ones after it. This deny-by-default example allows image generation and editing on the Codex, OpenAI Images API and NanoGPT backends, and the bundled skill:

```jsonc
{
  "permissions": [
    { "action": "*", "resource": "*", "effect": "deny" },
    { "action": "imagegen", "resource": "*", "effect": "allow" },
    { "action": "imageedit", "resource": "*", "effect": "allow" },
    { "action": "skill", "resource": "oc-multi-imagegen", "effect": "allow" }
  ]
}
```

These rules don't enable generation on the `opencode` backend. Its `imagegen` and `imageedit` calls also need OpenCode's `generate_image` permission, which the first rule denies, so they fail at that check. For that backend, use the second example, under [OpenCode backend and generate_image](#opencode-backend-and-generate_image).

For the OpenAI Images API, NanoGPT or the `opencode` backend, append an allow rule for `imagegen_models`. NanoGPT's local `imagegen_models` doesn't request permission itself, but an allow rule makes it available to a restricted agent. To restrict an image action to one backend, set its `resource` to that backend ID, such as `openai-api` or `nano-gpt`.

The plugin registers its tools for Code Mode in the `image` namespace: `tools.image.imagegen` with one backend, or `tools.image.<backend>.imagegen` with several (see [tool paths](tool-reference.md#tool-paths)). The permission actions stay the bare tool names (`imagegen`, `imageedit`, `imagegen_models`) on the backend resource, whatever the path, so the rules above apply unchanged.

When one load runs several backends, a rule with `resource: "*"` allows the action on every loaded backend. If you mix a backend that uses a subscription or free access with one that bills an API key, name the resource in each allow rule instead. For example, allow `imagegen` and `imageedit` with `"resource": "codex"`, and add rules with `"resource": "openai-api"` only for agents that should spend that key's credit.

An agent that uses Code Mode needs `execute` allowed alongside the image actions. An agent whose rules deny `execute` gets the allowed image tools as direct tools instead.

## OpenCode backend and generate_image

On the `opencode` backend, `imagegen` and `imageedit` ask for two permissions, in this order, before any reference is read or a generation starts:

1. The plugin's own action, `imagegen` or `imageedit`, on the resource `opencode`.
2. OpenCode's `generate_image` action, on the exact model reference the call names: `providerID/modelID`, or `providerID/modelID#variant` when the call names a variant. This is the permission OpenCode's built-in `generate_image` tool uses.

Both must be allowed. A denial of either stops the call before references are read. `imagegen_models` asks only for its own `imagegen_models` permission on `opencode`; it doesn't ask for `generate_image`. The Codex, OpenAI Images API and NanoGPT backends don't ask for `generate_image`.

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

- The plugin's `imagegen`, `imageedit` and `imagegen_models` requests propose the backend ID, such as `opencode`.
- The plugin's `generate_image` request proposes the exact model reference, so the saved rule covers that model and variant only.
- OpenCode's built-in `generate_image` tool proposes `*`. Choosing **Allow always** there saves `generate_image` for every model, which also satisfies the plugin's `generate_image` check for every model.

A saved approval never overrides a configured `deny` rule. To keep a model unavailable whatever is approved later, deny its `generate_image` reference in your configuration.

## Skills and model information

The bundled `oc-multi-imagegen` skill is guidance, not an execution dependency. With image tools allowed and the skill denied, the agent can still generate using the tool descriptions. Allowing only the skill doesn't allow generation. The plugin never asks for a separate `skill` permission.

On NanoGPT, `imagegen_models` answers from the plugin's curated table. It reads no credential, reference file or provider API, and incurs no generation charge. Allow the tool explicitly for a restricted agent.

On the OpenAI Images API, `imagegen_models` asks for its permission, then reads the image key and sends one `GET /v1/models` request to OpenAI. It reads and writes no files and generates nothing.

On the `opencode` backend, `imagegen_models` asks for its permission, then reads OpenCode's catalog of image models. It reads and writes no files and generates nothing.

## Reference URLs

An `images` entry or OpenAI `mask` given as an HTTPS URL is downloaded under the host's `webfetch` permission, the one OpenCode's own webfetch tool uses. The image permission alone doesn't cover it. Each URL, including every redirect target, asks for `webfetch` on that URL before it is fetched, so allow `webfetch` for an agent that passes reference URLs.

The request names the URL as the resource. A saved grant covers the URL's origin and the paths below it (`https://example.com` and `https://example.com/*`). An origin that contains `*` saves nothing, so such a grant can't turn into a wildcard rule for other hosts.

A denied URL stops the call before that URL or any later one is fetched.

## File access

The image permission covers the whole operation, including its output and reference paths. The plugin doesn't ask for separate file-access permissions: `out`, `images` and OpenAI's `mask` accept absolute paths outside the project as well as relative paths.

An agent that inspects the result also needs a suitable `read` rule. Scope it to the generated files you intend, allowing PNG, JPEG (`.jpg` and `.jpeg`) and WebP paths when those formats can be returned, and GIF and SVG paths when the OpenAI Images API's `imagegen` can return them. The output extension can change to match the provider's bytes, and a provider can return several images saved with `-1`, `-2` suffixes, so use the returned `out` and `outputs` paths for reads and subsequent edits. A billed API call asks for no additional billing approval beyond the image permission, so keep image-tool access consistent with the quota you want an agent or subagent to use.
