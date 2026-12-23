# oc-multi-imagegen

[![npm version](https://img.shields.io/npm/v/oc-multi-imagegen)](https://www.npmjs.com/package/oc-multi-imagegen)

Generate and edit images without leaving OpenCode. Describe what you need, give your agent a reference when you have one, and get an image saved in your project.

Use your ChatGPT sign-in through Codex, an API key for the OpenAI Images API, NanoGPT or the Gemini API, or the image models of providers already connected in OpenCode. The plugin includes a skill that guides agents through prompting, reference images and checking the result.

Version 4 is built for OpenCode **2.6.6** (`@opencode/cli`) and has also been run on 2.6.7. On OpenCode 1, use `oc-multi-imagegen@3.0.0`.

**[Examples](#from-a-prompt-to-a-finished-asset) · [Get started](#get-started) · [Providers](#choose-a-provider) · [Documentation](#documentation)**

## What you can make

- **Illustrations from a prompt:** scene art, website imagery, textures and visual concepts.
- **Variations from references:** change the weather, restyle an image or combine several images in one request. References can be local files or HTTPS URLs. The OpenAI Images API and the Gemini API also take an inpainting mask.
- **Transparent assets:** request a character or object cut-out for an avatar, sticker or illustrated icon. Results depend on the model, so check the transparency of the saved file.
- **Vector logos and short animations:** with an OpenAI Images API key, create a static SVG logo or icon, or a short looping GIF, from a prompt or still reference images. A Gemini API key gives you layered SVG artwork.
- **Layers, cut-outs and upscaling:** with a Gemini API key, Nano Banana 3 can split an image into background and object layers, cut out each object, or upscale an image to 2K, 4K or 8K.

Every result is saved as a local file with the provider's original bytes and a matching extension. The plugin never overwrites an existing file. Your agent gets the saved path, so it can inspect the image, use it in your project or pass a PNG, JPEG or WebP to the next edit. [Output files](docs/tool-reference.md#output-files) lists the formats each provider returns.

## From a prompt to a finished asset

These original, Ghibli-inspired illustrations were generated through the Codex provider with an earlier release. Each step builds on the image before it. The prompts below show how to ask your agent; the [full prompts and settings](docs/examples.md) are available too.

### 1. Describe a scene

> Create a hand-painted woodland post office inside an enormous old tree, with a mossy roof, a stone bridge and warm afternoon light. A little fox postmaster in a teal raincoat carries a letter. Give it the quiet wonder of a Ghibli-inspired animation background. Save it as `forest-post-office.png`.

![A fox postmaster on a stone bridge outside a tree-house post office, overlooking a sunlit mountain lake.](docs/images/forest-post-office.webp)

You don't need to name a tool or write a JSON request. Your agent turns the description into an `imagegen` call and saves the result.

### 2. Give it a reference and a new direction

> Use `forest-post-office.png` as a reference. Keep the post office, bridge and fox, but make it a rainy blue-hour scene with glowing amber windows and reflections on the wet stone. Save it as `forest-post-office-rain.png`.

![The same woodland post office and fox at rainy blue hour, with amber windows and wet reflections.](docs/images/forest-post-office-rain.webp)

Your agent sends the reference and the change to `imageedit`. Name what to keep and what to change. An edit generates a new image, so areas you don't mention can change too.

### 3. Pull out a reusable character

> Use `forest-post-office-rain.png` as a reference. Turn the fox postmaster into a standalone illustrated icon. Keep the teal coat, mail satchel, bell and envelope. Show the whole character on a transparent background, without the scenery or a drop shadow. Save it as `fox-postmaster-icon.png`.

<img src="docs/images/fox-postmaster-icon.png" width="320" alt="The fox postmaster as an isolated, transparent character illustration, wearing a teal coat and carrying a letter and mail satchel.">

For this Codex example, the agent supplied the reference and set `background: "transparent"`. The PNG has real transparency, checked on light and dark backgrounds. Much of the character is also partially transparent.

## Get started

1. Add the npm package to `plugins` in your OpenCode configuration:

   ```jsonc
   {
     "$schema": "https://opencode.ai/config.json",
     "plugins": ["oc-multi-imagegen"]
   }
   ```

2. Connect a provider in OpenCode. For Codex, sign in to `openai` with **Codex browser (legacy)** or **Codex device code (legacy)**. For a provider that uses an image key, save the key, for example with `opencode auth login openai-images`.

3. Ask your agent for an image and name the provider:

   > Use Codex to create a wide, hand-painted illustration of a woodland post office at sunset and save it as `images/post-office.png`.

Generation can spend account quota or API credit. Review [permissions](docs/permissions.md) before you give agents access to several providers. The [setup guide](docs/getting-started.md) covers sign-in, version pinning and [upgrading from 3.x](docs/getting-started.md#upgrading-to-400).

## Choose a provider

| Provider ID | What you need | What it offers | Model choice |
| --- | --- | --- | --- |
| `codex` | Your ChatGPT sign-in in OpenCode | Seven size presets and transparent backgrounds | One default model. Model and quality overrides are sent but can't be verified |
| `openai-api` | An OpenAI Images API key | Pixel sizes, transparent backgrounds, SVG and GIF output, an inpainting mask for edits, and complexity and compression controls | Live list of the key's image models |
| `nano-gpt` | A NanoGPT API key | Several model families, each with its own controls | Curated list in the plugin |
| `gemini-api` | A Gemini API key on the paid tier | Sizes up to 8K, transparent backgrounds, an inpainting mask for edits, upscaling, layered SVG, thinking level and Google Search grounding | Nano Banana 3 only |
| `opencode` | A provider with image models connected in OpenCode | Aspect ratio and resolution | Live list of OpenCode's enabled image models |

All five are permitted by default, and your agent names one in each call. The plugin never switches to another provider after an error.

Ask your agent which providers are connected, or to compare their models. Neither request generates an image. Listing live models needs [permission](docs/permissions.md#skills-and-model-information).

To limit the choice, set the `backend`, `backends` or `disabledProviders` plugin option. The [provider guide](docs/backends.md) covers these options, keys and models, and records [which NanoGPT workflows have been run](docs/backends.md#nanogpt-live-workflow-coverage).

OpenCode 2.6.6 also has a built-in, experimental `generate_image` tool, which runs in the background and can overwrite the file at its save path. This plugin's tools wait for the result and keep existing files. [Built-in image generation](docs/tool-reference.md#built-in-image-generation) compares the two.

## Documentation

| Guide | What you'll find |
| --- | --- |
| [Getting started](docs/getting-started.md) | Installation, sign-in, configuration and the 4.0.0 upgrade guide |
| [Examples](docs/examples.md) | Full prompts, reference chain and settings behind the images above |
| [Providers](docs/backends.md) | Setup for each provider, plugin options, credentials and model selection |
| [Tool reference](docs/tool-reference.md) | Arguments, tool paths, sizes, references and URLs, masks, transparency, previews and output behavior |
| [Permissions](docs/permissions.md) | Rules for agent access by provider and model, reference URLs and file access |
| [Development](docs/development.md) | Build, test, packaging and compatibility details |
| [Container testing](https://github.com/imarshallwidjaja/oc-multi-imagegen/blob/main/docs/container-testing.md) | Source-checkout runbook for live tests with real agents |

## License

[MIT](LICENSE). The original copyright and permission notice are retained.
