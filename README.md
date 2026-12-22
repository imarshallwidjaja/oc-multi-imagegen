# oc-multi-imagegen

[![npm version](https://img.shields.io/npm/v/oc-multi-imagegen)](https://www.npmjs.com/package/oc-multi-imagegen)

Generate and edit images without leaving OpenCode. Describe what you need, give your agent a reference when you have one, and get an image saved in your project.

Use your OpenCode ChatGPT sign-in for Codex, connect an OpenAI Images API, NanoGPT or Gemini API key, or use the image models of providers already connected in OpenCode. Version 4 targets OpenCode **2.6.6** (`@opencode/cli`) and includes a skill that guides agents through prompting, reference images and checking the result. On OpenCode 1, stay on `oc-multi-imagegen@3.0.0`.

**[Examples](#from-a-prompt-to-a-finished-asset) · [Get started](#get-started) · [Providers](#choose-a-provider) · [Documentation](#documentation)**

## What you can make

- **Illustrations from a prompt:** scene art, website imagery, textures and visual concepts.
- **Variations from references:** change the weather, restyle an image or combine several images in one request. References can be local files or HTTPS URLs, and the OpenAI Images API and the Gemini API also take an inpainting mask.
- **Transparent assets:** request a character or object cut-out for an avatar, sticker or illustrated icon. Results depend on the model; inspect the returned alpha.
- **Vector logos and short animations:** with an OpenAI Images API key, ask for a static SVG logo or icon, or a short looping GIF, from a text prompt or guided by still reference images. With a Gemini API key, turn a reference image into layered SVG artwork.
- **Layers, cut-outs and upscaling:** with a Gemini API key, Nano Banana 3 can split an image into background and object layers, cut out each object, or upscale an image to 2K, 4K or 8K.
- **Images your agent can keep working with:** each result is a local file with the provider's original bytes and a matching extension: PNG, JPEG or WebP, GIF and SVG from the OpenAI Images API, or SVG from the Gemini API. The call waits until the file is saved and never overwrites an existing file. Use the returned path to inspect the file or use it in your project. A PNG, JPEG or WebP result can also be the reference image for another call. An SVG result cannot, and a GIF result can only on a provider that accepts GIF references (see [output files](docs/tool-reference.md#output-files)). An agent can also ask for an inline preview of the saved image.

## From a prompt to a finished asset

These original, Ghibli-inspired illustrations were generated through the Codex provider with an earlier release. Each step builds on the image before it. The prompts below show how to ask your agent; the [full prompts and settings](docs/examples.md) are available too.

### 1. Describe a scene

> Create a hand-painted woodland post office inside an enormous old tree, with a mossy roof, a stone bridge and warm afternoon light. A little fox postmaster in a teal raincoat carries a letter. Give it the quiet wonder of a Ghibli-inspired animation background. Save it as `forest-post-office.png`.

![A fox postmaster on a stone bridge outside a tree-house post office, overlooking a sunlit mountain lake.](docs/images/forest-post-office.webp)

You don't need to name a tool or write a JSON request. Your agent turns the description into an `imagegen` call and saves the result.

### 2. Give it a reference and a new direction

> Use `forest-post-office.png` as a reference. Keep the post office, bridge and fox, but make it a rainy blue-hour scene with glowing amber windows and reflections on the wet stone. Save it as `forest-post-office-rain.png`.

![The same woodland post office and fox at rainy blue hour, with amber windows and wet reflections.](docs/images/forest-post-office-rain.webp)

Your agent sends the reference and the change to `imageedit`. Name what to keep and what to change; edits generate a new image, so they aren't pixel-exact patches.

### 3. Pull out a reusable character

> Use `forest-post-office-rain.png` as a reference. Turn the fox postmaster into a standalone illustrated icon. Keep the teal coat, mail satchel, bell and envelope. Show the whole character on a transparent background, without the scenery or a drop shadow. Save it as `fox-postmaster-icon.png`.

<img src="docs/images/fox-postmaster-icon.png" width="320" alt="The fox postmaster as an isolated, transparent character illustration, wearing a teal coat and carrying a letter and mail satchel.">

For this Codex example, the agent supplied the reference and set `background: "transparent"`. This PNG has real transparency, checked on light and dark backgrounds. Fine edges and the character itself can have soft alpha; use a vector tool when you need an editable vector icon.

## Get started

Add the npm package to `plugins` in your OpenCode configuration:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["oc-multi-imagegen"]
}
```

Connect a provider in OpenCode. For example, to use Codex, sign in with **Codex browser (legacy)** or **Codex device code (legacy)**. The [setup guide](docs/getting-started.md) covers authentication, version pinning, local development and [upgrading from 3.x](docs/getting-started.md#upgrading-to-400).

Ask your agent which image providers are available, then name the provider you want to use. Generation can spend account quota or API credit. Review [permissions](docs/permissions.md) before granting access across providers.

## Choose a provider

With the default configuration, `imagegen_models({})` checks current connections and shows local models. Ask your agent to compare models across providers with `imagegen_models({ all: true })`. This includes live catalogs with permission and generates nothing.

Your agent can [look up one model](docs/tool-reference.md#model-discovery) for its controls, limits and example arguments. Use the same `provider` ID with `imagegen` to create an image or `imageedit` to change or combine references.

| Provider ID | Use it with | Controls | Model discovery |
| --- | --- | --- | --- |
| `codex` | Your OpenCode ChatGPT sign-in | Seven size presets | Local defaults and limits. Model and quality overrides are unverified |
| `openai-api` | A dedicated OpenAI Images API key | Native pixel sizes, SVG or GIF output from both tools, an inpainting mask for `imageedit`, and `complexity` and `output_compression` on both | Lists the key's models live |
| `nano-gpt` | A dedicated NanoGPT API key | A curated choice of models, each with its own controls | Describes the curated models locally |
| `gemini-api` | A dedicated Gemini API key on the paid tier | Nano Banana 3 with size tiers up to 8K, transparent backgrounds, a black-and-white inpainting mask, upscaling, layered SVG, thinking level and Google Search grounding | Describes the model locally |
| `opencode` | An image model from a provider connected in OpenCode | Aspect ratio and resolution | Lists OpenCode's enabled image models |

All five providers are eligible by default. Use `disabledProviders` to exclude any of them, or restrict the plugin to one with `backend` or `OC_MULTI_IMAGEGEN_BACKEND`. [Provider configuration](docs/backends.md) covers multiple-provider restrictions, authentication and [recorded NanoGPT workflow coverage](docs/backends.md#nanogpt-live-workflow-coverage).

OpenCode 2.6.6 also has a built-in, experimental `generate_image` tool. It runs in the background and can overwrite the file at its save path. This plugin's tools wait for the result, report every saved path and never overwrite. [Built-in image generation](docs/tool-reference.md#built-in-image-generation) compares the two.

## Documentation

| Guide | What you'll find |
| --- | --- |
| [Getting started](docs/getting-started.md) | Installation, ChatGPT sign-in, configuration and the 4.0.0 upgrade guide |
| [Examples](docs/examples.md) | Full prompts, reference chain and settings behind the images above |
| [Providers](docs/backends.md) | Codex, OpenAI, NanoGPT, Gemini API and OpenCode setup, plugin options, credentials and model selection |
| [Tool reference](docs/tool-reference.md) | Arguments, tool paths, sizes, references and URLs, masks, transparency, previews and output behavior |
| [Permissions](docs/permissions.md) | Agent access, rules by provider, `generate_image` rules for the OpenCode provider, reference URLs and file access |
| [Development](docs/development.md) | Build, test, packaging and compatibility details |
| [Container testing](https://github.com/imarshallwidjaja/oc-multi-imagegen/blob/main/docs/container-testing.md) | Source-checkout runbook for live tests with real agents |

## License

[MIT](LICENSE). The original copyright and permission notice are retained.
