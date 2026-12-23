# Getting started

[README](../README.md) · [Providers](backends.md) · [Permissions](permissions.md)

Install the plugin, connect one image provider and ask your agent for an image. The steps below use Codex, which works with your ChatGPT sign-in in OpenCode and needs no separate API key. If you already use version 3, start with [upgrading to 4.0.0](#upgrading-to-400).

## Install from npm

Version 4 is built for OpenCode **2.6.6** (npm package `@opencode/cli`) and has also been run on 2.6.7. On OpenCode 1, pin `oc-multi-imagegen@3.0.0`, the last release that supports it.

Add `oc-multi-imagegen` to `plugins` in your OpenCode configuration, keeping any existing plugins:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["oc-multi-imagegen"]
}
```

OpenCode downloads the package and its dependencies from npm, and loads the plugin when it reloads the configuration. [Compatibility and recorded coverage](backends.md#compatibility-and-recorded-coverage) describes what has been checked.

### Pin a version

To select an exact release, write `oc-multi-imagegen@4.0.0` instead of the bare package name. An exact version stays pinned. A bare package name stays on the version OpenCode first installed until you update it, for example with `opencode plugin update oc-multi-imagegen`.

## Sign in for Codex

Sign in to OpenCode's `openai` provider with **Codex browser (legacy)** or **Codex device code (legacy)**. The **Sign in with ChatGPT** token-sharing connection and an OpenAI API key don't work with the Codex image endpoint. [Codex authentication](backends.md#codex) explains how the plugin uses the connection.

To check the sign-in, ask your agent which image providers are connected. It calls `imagegen_models({})`, which generates nothing. Codex shows as provisional even when the sign-in is correct, because the plugin can check the sign-in method only during a permitted image call.

## Make your first image

Ask the agent:

> Use Codex to create a wide, hand-painted illustration of a woodland post office at sunset and save it as `images/post-office.png`.

OpenCode may ask you to allow the image operation. The agent then calls `imagegen`, waits for the file and reports where it was saved. Prompts and reference images go to the provider you name, and generation uses that account's image access and quota.

The saved path can differ from the one you asked for. The plugin changes the extension to match the format it receives, and adds a suffix such as `-v2` when the file already exists.

To change the image, name the saved file and describe the edit. If the first image was saved as `images/post-office.png`:

> Use `images/post-office.png` as a reference. Change the scene to a rainy evening and save it as `images/post-office-rain.png`.

The agent sends both to `imageedit`. PNG, JPEG and WebP results can be used as references this way. An SVG can't be a reference, and a GIF can be one only on a provider that accepts GIF references, such as `opencode`. [Output files](tool-reference.md#output-files) covers formats, names and calls that return several images.

The plugin also includes an `oc-multi-imagegen` skill with prompting guidance. The tools work without it. To restrict an agent or avoid permission prompts, see [permissions](permissions.md).

## Other providers

The OpenAI Images API, NanoGPT and the Gemini API each use a dedicated image key. Save the ones you need in OpenCode:

```sh
opencode auth login openai-images
opencode auth login nano-gpt-images
opencode auth login gemini-images
```

- `gemini-images` is the key for the `gemini-api` provider (Nano Banana 3), which needs paid-tier Gemini API access.
- The `opencode` provider uses the image models of the providers already connected in OpenCode. It also needs OpenCode's [`generate_image` permission](permissions.md#opencode-provider-and-generate_image) for each model.
- With a `google` connection, OpenCode 2.6.6 lists Nano Banana 3 as `google/gemini-nano-banana-3`. That route has fewer controls than `gemini-api`.

The plugin can also read a key from the server environment. It never reads one from plugin options. The [provider guide](backends.md) covers each provider's key, precedence and sign-in errors.

### Restrict the providers

All five providers are permitted by default: `codex`, `openai-api`, `nano-gpt`, `gemini-api` and `opencode`. To permit only some of them, set plugin options:

```jsonc
{
  "plugins": [{ "package": "oc-multi-imagegen", "options": { "backends": ["openai-api", "opencode"] } }]
}
```

| Setting | Effect | Applies |
| --- | --- | --- |
| `backend` option | Permits one provider | When OpenCode reloads the plugin |
| `backends` option | Permits the listed providers | When OpenCode reloads the plugin |
| `disabledProviders` option | Excludes the listed providers, alone or combined with another setting | When OpenCode reloads the plugin |
| `OC_MULTI_IMAGEGEN_BACKEND` variable | Permits one provider | After a server restart |

Use only one of `backend`, `backends` and the variable. Combining them fails the plugin load.

Set the variable in the environment of the OpenCode **server process**. A background service that is already running doesn't see variables you export later, so don't rely on your shell to set it. [Server environment](backends.md#server-environment) shows where to set it.

## Upgrading to 4.0.0

These notes compare 4.0.0 with 3.0.0. Work through the breaking changes that apply to you, then see [what is new](#new-in-400).

Before you install 4.0.0, review image permission rules with `"resource": "*"`. Unless you restrict the providers, those rules will cover all five, including paid ones. To keep Codex alone, set `"backend": "codex"` in the [plugin options](backends.md#plugin-options) first.

Then change a pinned entry to `oc-multi-imagegen@4.0.0`. With a bare package name, run `opencode plugin update oc-multi-imagegen`.

### Breaking changes for every setup

| Change | What to do |
| --- | --- |
| OpenCode 1 is no longer supported. | Stay on `oc-multi-imagegen@3.0.0`, or [move to OpenCode 2](#moving-from-opencode-1). |
| Version 4 is built for OpenCode 2.6.6 and has also been run on 2.6.7. Version 3.0.0 supported OpenCode 2 from 2.3.2. | Upgrade OpenCode, for example with `opencode upgrade 2.6.7`, or stay on 3.0.0. |
| With no provider configured, all five providers are permitted. Version 3 used only Codex. | Restrict the providers or review wildcard permission rules before you upgrade, as described above. |
| Image calls must name a `provider` unless configuration permits exactly one. | Pass `provider`, for example `"provider": "codex"`. |
| Several providers now share one set of [tool paths](tool-reference.md#tool-paths). | Replace a path such as `tools.image.openai_api.imagegen` with `tools.image.imagegen`, and a direct tool such as `image_openai_api_imagegen` with `image_imagegen`. Pass `provider` in the call. |
| In Code Mode, `imagegen_models` returns an object instead of text. | Read `providers` and `next` from the [model discovery result](tool-reference.md#model-discovery). |
| With several providers permitted, `imagegen_models({})` reports connections instead of one provider's models. | Pass `provider` to look up one provider, such as `imagegen_models({ provider: "openai-api" })`. |

### Breaking changes for the opencode provider

- `imagegen` and `imageedit` also need OpenCode's `generate_image` permission on the exact model reference. `imagegen_models` needs only the plugin's own rule. Add the rules shown under [OpenCode provider and generate_image](permissions.md#opencode-provider-and-generate_image).
- A `model` that contains `*`, `?` or a backslash is refused. Pass the exact reference that `imagegen_models` lists.

### Changed results

- **Several images:** when a provider returns more than one image, the plugin saves every valid one. The first gets the requested path and the others get `-1`, `-2` and so on before the extension. The structured output then adds `outputs`, which lists every saved image. If your code expects one file, read `outputs` when it is present. See [several returned images](tool-reference.md#several-returned-images).
- **Partial failures:** if any returned image can't be saved, the call fails after trying the rest. Images already saved are kept, and the error lists their paths. The plugin doesn't retry.
- **SVG refusals:** the SVG check now also refuses an at-rule in a `style` attribute and any element inside a `<style>` element.
- **Result text:** except on `gemini-api`, the message can include [settings and warnings the provider reports](tool-reference.md#provider-reported-settings-and-warnings). For every SVG, it says that background transparency isn't verified. For PNG alpha, `opaque` is now worded `fully opaque (maximum alpha)`.

### Moving from OpenCode 1

1. List the plugin under `plugins`, not `plugin`.
2. Sign in again for Codex with one of the [legacy ChatGPT methods](#sign-in-for-codex). The plugin no longer reads `auth.json` or `OPENCODE_AUTH_CONTENT`.
3. Save image keys with `opencode auth login openai-images` or `opencode auth login nano-gpt-images`. The OpenCode 1 form `--provider <id>` no longer applies. An image key variable in the server environment still [takes precedence](backends.md#key-precedence).
4. Move provider selection to [plugin options](#restrict-the-providers), or set `OC_MULTI_IMAGEGEN_BACKEND` on the server. OpenCode 2 runs the plugin in a shared background service, which keeps the environment it started with.
5. Rewrite permission rules as an OpenCode 2 [`permissions` list](permissions.md#rules).

If you made Codex or OpenAI reference edits with `imagegen` before 3.0.0, also see [moving reference edits to imageedit](tool-reference.md#moving-reference-edits-to-imageedit).

### New in 4.0.0

**Gemini API**

- The `gemini-api` provider runs Nano Banana 3 with sizes up to 8K, transparent backgrounds, black-and-white inpainting masks, upscaling, layered SVG, a thinking level and optional Google Search grounding.
- Save its key with `opencode auth login gemini-images`, or set `OC_MULTI_IMAGEGEN_GEMINI_API_KEY` in the server environment. See [Gemini API](backends.md#gemini-api).

**OpenAI Images API**

- `imageedit` can return GIF and SVG, guided by still PNG, JPEG or WebP references. In 3.0.0 only `imagegen` could.
- `complexity` (`low`, `medium` or `high`) works with `gpt-image-2.6-sunburst` and `gpt-image-2.6-flare`. `output_compression` (0 to 100) works with JPEG and WebP output.
- GIF output accepts `size: "auto"`.
- For SVG output, `svg_reasoning_effort` sets the author model's effort, and `imagegen_models` recommends an [SVG author](tool-reference.md#svg-author) from the key's model list.

**Provider and model discovery**

- `imagegen_models({})` shows which providers are connected. `imagegen_models({ all: true })` adds the live model lists, each with its own permission.
- Codex now has a local lookup of its defaults and limits.
- A NanoGPT lookup can combine an exact `model` with `operation`, and `query` also searches tool names and control values.
- `disabledProviders` excludes providers from discovery and calls.

**Saved files**

- The SVG check, which refuses scripts and external resources, now allows two forms from every provider: embedded PNG, JPEG or WebP data in `<image>` elements, and Google Fonts `css2` imports at the start of a style sheet. The result says when a file contains either one. A browser that opens an SVG with those imports fetches the fonts from Google. See [SVG checks](tool-reference.md#svg-checks).
- WebP transparency is measured from the pixels, as for PNG. Version 3 read only a flag in the header. The warning about a missing transparent background now covers WebP too. Animated or damaged files, and files of 4096x4096 pixels or more, still get only the header flag. See [transparent backgrounds](tool-reference.md#transparent-backgrounds).

**OpenCode provider**

- `imageedit` accepts up to 16 references, up from eight. Each can be at most 20 MiB, as before.

## Local development

Use a checkout when you want to modify the plugin. With Bun installed:

```sh
git clone https://github.com/imarshallwidjaja/oc-multi-imagegen.git
cd oc-multi-imagegen
bun install --frozen-lockfile
bun run build
```

Replace the npm entry in `plugins` with the checkout's absolute path or file URL, such as `"file:///absolute/path/to/oc-multi-imagegen"`. After changing source, rebuild and restart the OpenCode server that loaded the plugin. [Development](development.md) lists the checks and packaging details.
