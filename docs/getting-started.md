# Getting started

[README](../README.md) · [Providers](backends.md) · [Permissions](permissions.md)

Connect the image provider you want to use. The example below uses Codex with your ChatGPT sign-in in OpenCode. You don't need a separate OpenAI Images API key for it.

## Install from npm

Version 4 supports OpenCode **2.6.6** (npm package `@opencode/cli`). It is an OpenCode 2 plugin only. On OpenCode 1, pin `oc-multi-imagegen@3.0.0`, the last release with OpenCode 1 support; [upgrading to 4.0.0](#upgrading-to-400) lists what changed.

Add `oc-multi-imagegen` to `plugins` in your OpenCode configuration, keeping any existing plugins:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["oc-multi-imagegen"]
}
```

OpenCode downloads the package and its dependencies from npm and loads it when it reloads the configuration. [Compatibility and recorded coverage](backends.md#compatibility-and-recorded-coverage) describes what has been checked.

### Pin a version

Use `oc-multi-imagegen@4.0.0` instead of the bare package name to select that exact release. Exact versions stay pinned. A bare package name stays on the version OpenCode first installed until you update it, for example with `opencode plugin update oc-multi-imagegen`.

## Sign in for Codex

Use OpenCode's ChatGPT sign-in for the `openai` provider, and choose **Codex browser (legacy)** or **Codex device code (legacy)**. The **Sign in with ChatGPT** token-sharing connection and an OpenAI API key don't work with this image endpoint. [Provider authentication](backends.md#codex) explains how the plugin resolves the connection.

With the default setup, ask your agent to check `imagegen_models({})` for current connections. OAuth appears as provisional because OpenCode reports the sign-in method ID only when the plugin resolves the credential after permission. To limit the plugin to Codex, set `"options": { "backend": "codex" }` on its [plugin entry](backends.md#plugin-options).

## Make your first image

Ask the agent:

> Use Codex to create a wide, hand-painted illustration of a woodland post office at sunset and save it as `images/post-office.png`.

The agent can load the bundled `oc-multi-imagegen` skill, call `imagegen`, inspect the saved image and pass it to `imageedit` as a reference for another image. Both tools have the same role on every provider. They save native PNG, JPEG or WebP bytes, GIF and SVG from either tool on the OpenAI Images API provider, or SVG on the Gemini API provider, and adjust the extension to match. Use the returned `out` path for reads and subsequent edits. When a provider returns more than one image, the result also lists every saved file in `outputs` (see [output files](tool-reference.md#output-files)). An SVG result can't be a reference image; a GIF result can be one only on a provider that accepts GIF references, such as `opencode`. The tools also work when the skill isn't available or permitted.

For an edit, name the existing file from the result's `out` and the change; the agent sends both to `imageedit`. If the result above is `images/post-office.png`:

> Use `images/post-office.png` as a reference. Change the scene to a rainy evening and save it as `images/post-office-rain.png`.

OpenCode may ask you to allow the image operation. For restricted agents or prompt-free operation, configure [permissions](permissions.md). Prompts and reference images go to the selected provider, and generation uses that account's image access and quota.

## Other providers

The plugin discovers connections on demand. For the OpenAI Images API, NanoGPT or the Gemini API, save a dedicated key in OpenCode:

```sh
opencode auth login openai-images
opencode auth login nano-gpt-images
opencode auth login gemini-images
```

`gemini-images` holds the Gemini API key for the `gemini-api` provider (Nano Banana 3), which requires paid-tier Gemini API access. For `opencode`, use the image models of OpenCode's connected providers; with a `google` connection, OpenCode 2.6.6's catalog lists Nano Banana 3 as `google/gemini-nano-banana-3`, with fewer controls than `gemini-api`. See the [provider guide](backends.md).

All five providers are eligible by default. To restrict the choices:

- **Plugin options** select one provider or several, and apply when OpenCode reloads the plugin:

  ```jsonc
  {
    "plugins": [{ "package": "oc-multi-imagegen", "options": { "backends": ["openai-api", "opencode"] } }]
  }
  ```

- **`OC_MULTI_IMAGEGEN_BACKEND`** in the environment of the OpenCode **server process** selects one provider, and a change needs a server restart. OpenCode's shared background service doesn't inherit the shell you run `opencode` from, so a variable exported there doesn't reach the plugin. [Server environment](backends.md#server-environment) shows where to set it.

Setting `backend` or `backends` together with the variable fails the plugin load. You can combine `disabledProviders` with either restriction to exclude plugin providers. See [plugin options](backends.md#plugin-options).

Save API keys in OpenCode, as the [provider guide](backends.md) describes for each provider. The plugin also reads a key from the server environment, and never from plugin options. The `opencode` provider also needs OpenCode's `generate_image` permission for each model it uses; see [permissions](permissions.md#opencode-provider-and-generate_image).

For the server environment, systemd, credential precedence or a sign-in error, start with [configuration and authentication](backends.md#configuration).

## Upgrading to 4.0.0

Version 4.0.0 is a breaking release. Check each item that applies to your setup.

**Host support**

- OpenCode 1 is no longer supported: the package no longer provides an OpenCode 1 plugin entry or registers its sign-in methods and skill path. Stay on `oc-multi-imagegen@3.0.0` with OpenCode 1. On OpenCode 2, list the plugin under `plugins`, not `plugin`.
- Version 4 targets OpenCode 2.6.6. If you run an earlier OpenCode 2 release, upgrade OpenCode, or stay on 3.0.0, which supports OpenCode 2 from 2.3.2.

**Credentials**

- The plugin no longer reads `auth.json` or `OPENCODE_AUTH_CONTENT`. Codex uses the active `openai` connection in OpenCode, and image API keys come from the namespaced environment variable or a key saved in OpenCode, in that order. See [key precedence](backends.md#key-precedence).
- Save image keys with `opencode auth login openai-images` or `opencode auth login nano-gpt-images`, or connect the matching integration. The OpenCode 1 form `--provider <id>` no longer applies.
- Codex accepts only the legacy ChatGPT sign-in methods, **Codex browser (legacy)** and **Codex device code (legacy)**. If your `openai` connection uses **Sign in with ChatGPT**, sign in again with one of the legacy methods; see [sign in for Codex](#sign-in-for-codex).
- OpenCode 2.6.6 runs the plugin in a shared background service that doesn't inherit your shell's environment. If you exported `OC_MULTI_IMAGEGEN_BACKEND` or an image key in your shell, move the provider choice to plugin options or the service environment, and save the key in OpenCode. See [server environment](backends.md#server-environment).

**Permissions**

- Write rules in the OpenCode 2 `permissions` list, which [permissions](permissions.md#rules) describes.
- The `opencode` provider's `imagegen` and `imageedit` now also need OpenCode's `generate_image` permission on the exact model reference, in addition to the plugin's own rule. `imagegen_models` needs only the plugin's rule. See [OpenCode provider and generate_image](permissions.md#opencode-provider-and-generate_image).

**Results**

- When a provider returns several images, the plugin saves every valid one instead of refusing the response or keeping only one. The first saved image gets the requested path; the others get `-1`, `-2` and so on before the extension, numbered by successful saves. When more than one image is saved, the structured output adds `outputs`, a list of every saved file, including the first. `out`, `versioned`, the metadata and the preview describe the first image. Callers that expect exactly one file should read `outputs` when it is present. See [several returned images](tool-reference.md#several-returned-images).
- If any returned image can't be saved, the call fails after trying the rest. The error lists the paths already saved, which are kept, and the error for each failed image by its position. The plugin doesn't retry.
- On every provider, the result message can list a bounded set of the settings and warnings the provider reports. Warnings that look unsafe to show are omitted. See [provider-reported settings and warnings](tool-reference.md#provider-reported-settings-and-warnings).

**Provider changes**

- The default now permits every provider. Review wildcard grants before upgrading. To retain Codex alone, set `"backend": "codex"` in the plugin options. To exclude specific providers from discovery and calls, use `disabledProviders` in [plugin options](backends.md#plugin-options).
- `imagegen_models({ provider: "codex" })` now shows defaults and limits locally. Codex has no authoritative model list. Its OAuth status remains provisional until a permitted image call checks the sign-in method.
- In Code Mode, read `providers` and `next` from the [model discovery result](tool-reference.md#model-discovery). Use `{ all: true }` alone to include live lists with permission.
- Replace provider-specific tool paths with the [shared tool paths](tool-reference.md#tool-paths). Pass `provider` on image calls unless configuration permits exactly one provider. With several providers, `imagegen_models({})` checks connections and `imagegen_models({ provider: "openai-api" })` requests the OpenAI model list.
- The `opencode` provider accepts up to 16 references, each at most 20 MiB, up from eight.
- The OpenAI Images API tools take two optional controls: `complexity` (`low`, `medium` or `high`) for `gpt-image-2.6-sunburst` and `gpt-image-2.6-flare`, and `output_compression` (0 to 100) for JPEG and WebP output. See [Codex and OpenAI arguments](tool-reference.md#codex-and-openai-arguments).
- NanoGPT's `imagegen_models` can combine an exact `model` with `operation` to describe one operation. Model limits are unchanged.

If you made Codex or OpenAI reference edits with `imagegen` before 3.0.0, also see [moving reference edits to imageedit](tool-reference.md#moving-reference-edits-to-imageedit).

## Local development

Use a checkout when you want to modify the plugin. With Bun installed:

```sh
git clone https://github.com/imarshallwidjaja/oc-multi-imagegen.git
cd oc-multi-imagegen
bun install --frozen-lockfile
bun run build
```

Replace the npm entry in `plugins` with the checkout's absolute path or file URL, such as `"file:///absolute/path/to/oc-multi-imagegen"`. After changing source, rebuild and restart the OpenCode server that loaded the plugin so it loads the new build. [Development](development.md) lists the checks and packaging details.
