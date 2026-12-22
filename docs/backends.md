# Providers

[README](../README.md) · [Getting started](getting-started.md) · [Tool reference](tool-reference.md)

Use a plugin `provider` ID from the table. For `opencode`, the separate `model` argument includes the host's `providerID`. For example, a model listed as `openrouter/example` takes `provider: "opencode"` and `model: "openrouter/example"`.

| Provider ID | Service | Credential | Image tools | Model discovery |
| --- | --- | --- | --- | --- |
| `codex` | ChatGPT Codex image service | OpenCode's ChatGPT sign-in for `openai` | `imagegen`, `imageedit` | `imagegen_models`, local defaults and limits |
| `openai-api` | Official OpenAI Images API | `OC_MULTI_IMAGEGEN_OPENAI_API_KEY`, otherwise saved `openai-images` key | `imagegen`, `imageedit` | `imagegen_models`, a live list of the key's models |
| `nano-gpt` | NanoGPT normalized image API | `OC_MULTI_IMAGEGEN_NANOGPT_API_KEY`, otherwise saved `nano-gpt-images` key | `imagegen`, `imageedit` | `imagegen_models`, the plugin's curated model table |
| `gemini-api` | Google Gemini API, Nano Banana 3 | `OC_MULTI_IMAGEGEN_GEMINI_API_KEY`, otherwise saved `gemini-images` key | `imagegen`, `imageedit` | `imagegen_models`, local model, controls and limits |
| `opencode` | Image models of OpenCode's connected providers | The model's own provider connection in OpenCode | `imagegen`, `imageedit` | `imagegen_models`, the host's enabled image models |

By default `imagegen_models({})` reads current OpenCode connection metadata for the permitted providers. It checks for the presence of each dedicated environment override first. It never resolves secrets, contacts providers or reads OpenCode's model catalog. A new lookup reflects sign-ins and disconnections. No credentials are needed to load the plugin.

- A saved key or environment override is unverified. A missing or incompatible connection needs the sign-in in the table. `needs_auth` means OpenCode requires authentication again.
- Codex OAuth is provisional. Only a permitted image call can check the exact sign-in method.
- The metadata overview always reports `opencode` as unchecked when the host image APIs exist, even after a live lookup. A missing host API makes this provider unavailable.

Use `imagegen_models({ all: true })` for the [cross-provider model index](tool-reference.md#model-discovery). Local entries stay visible even without a connection.

For provider-specific information, pass `provider` to `imagegen_models`. When only one provider is configured, the tool always returns that provider's information, even with `{}`. On `openai-api` this makes an authenticated request.

`imagegen` and `imageedit` require `provider` unless configuration permits only one ID. The plugin never selects a provider by model, connection count or billing assumptions. It never switches providers after an error.

Each call requests one image. The plugin saves every valid image it receives; see [output files](tool-reference.md#output-files).

## Configuration

All five IDs are permitted by default. To limit access, use either of these restrictions:

- **`OC_MULTI_IMAGEGEN_BACKEND`** in the environment of the OpenCode server process; see [server environment](#server-environment). It selects one provider. Changing it takes a server restart.
- **Plugin options**, which select one provider or several; see [plugin options](#plugin-options).

Use one of the two. Setting the variable and selecting providers in plugin options fails the plugin load, so neither is silently ignored and a project's configuration can't override a provider pinned in the server environment.

The plugin reads four environment variables:

| Variable | Behavior |
| --- | --- |
| `OC_MULTI_IMAGEGEN_BACKEND` | Read once at plugin load. Empty or unknown values fail the load without registering image tools, and the error doesn't repeat the value. |
| `OC_MULTI_IMAGEGEN_OPENAI_API_KEY` | Image key for `openai-api` only, resolved on each call. |
| `OC_MULTI_IMAGEGEN_NANOGPT_API_KEY` | Image key for `nano-gpt` only, resolved on each call. |
| `OC_MULTI_IMAGEGEN_GEMINI_API_KEY` | Image key for `gemini-api` only, resolved on each call. |

API keys always come from these variables or from keys saved in OpenCode, never from plugin options. The plugin reads no `.env` or other configuration file.

### Server environment

The plugin reads these variables from the OpenCode server process. In OpenCode 2.6.6 that is normally the shared background service. The service is a separate process and doesn't inherit the shell you run `opencode` from, even when that command starts it, so a variable exported in your shell doesn't reach the plugin. Use one of these instead:

- Select providers with [plugin options](#plugin-options) and save API keys in OpenCode, as described under [save a key in OpenCode](#save-a-key-in-opencode), [NanoGPT](#nanogpt) and [Gemini API](#gemini-api). This needs no environment variable.
- Set the provider variable on the service with `opencode service set env OC_MULTI_IMAGEGEN_BACKEND openai-api`, then run `opencode service start`. Setting service configuration stops the service, and its next start applies the change.
- Run a private server with `opencode --standalone`. It starts from your shell and uses that shell's environment.
- For a server you run under systemd, set the provider variable in the unit, as in the [systemd example](#systemd-example).

Save API keys in OpenCode rather than in the service environment or a unit file.

### Plugin options

Write the plugin entry as an object with `options`. Select one provider with `backend`:

```jsonc
{
  "plugins": [{ "package": "oc-multi-imagegen", "options": { "backend": "openai-api" } }]
}
```

Or select several, in order, with `backends`:

```jsonc
{
  "plugins": [{ "package": "oc-multi-imagegen", "options": { "backends": ["openai-api", "opencode"] } }]
}
```

To exclude providers, use `disabledProviders` on its own or alongside either restriction, including the environment variable:

```jsonc
{
  "plugins": [{ "package": "oc-multi-imagegen", "options": { "disabledProviders": ["nano-gpt", "opencode"] } }]
}
```

Exclusions apply to the plugin's provider IDs only. Disabling `openai-api` removes the dedicated Images API route. It leaves OpenCode's own providers and models unchanged, including any models available through `opencode`. Use [model permissions](permissions.md#opencode-provider-and-generate_image) to restrict those.

`backend` and `backends` are mutually exclusive. Both lists (`backends` and `disabledProviders`) accept only distinct IDs from `codex`, `openai-api`, `nano-gpt`, `gemini-api` and `opencode`. An empty `disabledProviders` excludes nothing. Empty `backends`, unknown options or IDs, duplicate list entries and exclusions that leave no providers fail the load. Errors identify the option key or position without echoing arbitrary values.

OpenCode reads the options again whenever it reloads the plugin, so an edit to `opencode.jsonc` applies without restarting the server. The [tool paths](tool-reference.md#tool-paths) stay the same.

### systemd example

When you run the OpenCode server yourself as a systemd service named `opencode.service`, select the OpenAI Images API in the unit:

```ini
[Service]
Environment=OC_MULTI_IMAGEGEN_BACKEND=openai-api
```

Save the key in OpenCode with `opencode auth login openai-images`, run as the system user that runs the service. Run `systemctl daemon-reload` and `systemctl restart opencode.service` after changing the unit. For a user unit, use `systemctl --user daemon-reload` and `systemctl --user restart opencode.service`.

For NanoGPT, set `nano-gpt` and save the key with `opencode auth login nano-gpt-images`. For the Gemini API, set `gemini-api` and save the key with `opencode auth login gemini-images`.

## Codex

Codex uses OpenCode's ChatGPT sign-in. Access depends on your account and the availability and limits of the ChatGPT Codex image service; an OpenAI API key doesn't authenticate it.

The plugin checks the active `openai` connection on each Codex image call. It accepts only the legacy methods, **Codex browser (legacy)** and **Codex device code (legacy)**, with the connection's account ID when present. It rejects the **Sign in with ChatGPT** token-sharing method, API keys, missing connections and unrecognized methods. Host credential lookup or refresh errors propagate unchanged.

The plugin doesn't read `OPENCODE_AUTH_CONTENT` or `auth.json`, and doesn't refresh OAuth tokens. Neither image API key variable affects Codex.

`imagegen` posts to the Codex generations endpoint and `imageedit` to its edits endpoint, with up to five references. The default request names `gpt-image-2` with `quality: auto`. Model and quality overrides are sent as requested, and the result marks them unverified, even when the response reports some settings (see [provider-reported settings and warnings](tool-reference.md#provider-reported-settings-and-warnings)). In a direct-request study on one ChatGPT Pro account on 2026-10-20, requests accepted nonexistent model names and didn't reliably honor requested quality tiers. Treat these controls as **requested, not verified**; a call using either override reports that distinction. See [sizes and output](tool-reference.md#sizes) for the similar distinction between requested and returned dimensions.

`imagegen_models({ provider: "codex" })` summarizes the defaults, size presets and reference limit locally. Codex provides no authoritative model list.

## OpenAI Images API

This provider uses a key separate from the `openai` chat provider. The plugin sends it only to OpenAI: to `/v1/images/generations` for `imagegen`, to `/v1/images/edits` for `imageedit`, and to `/v1/models` when an agent calls `imagegen_models`. Loading the plugin doesn't check the key or make a network request.

Both image tools default to model `gpt-image-2.6-sunburst`, quality `auto` and output format `png`. Both also take an optional `complexity` for `gpt-image-2.6-sunburst` and `gpt-image-2.6-flare`, and an optional `output_compression` for JPEG and WebP output; see [Codex and OpenAI arguments](tool-reference.md#codex-and-openai-arguments). Any `model` or `quality` string is passed through; the API decides whether the model exists, the key can use it and the settings are supported. Image calls bill the key's account. HTTP errors include the status and response body, with the key removed.

Both tools can also return JPEG, WebP, an animated GIF or a static SVG. `imageedit` takes the same still PNG, JPEG or WebP references for every output format. [OpenAI output formats](tool-reference.md#openai-output-formats) describes the controls and what the plugin checks before saving.

### Model discovery

`imagegen_models({ provider: "openai-api" })` lists the image models visible to the key. The tool descriptions ask agents to call it before choosing a model. Each call asks for the `imagegen_models` permission on the `openai-api` resource, resolves the key the same way as the image tools, and sends one `GET /v1/models` request. Nothing is fetched when the plugin loads, nothing is cached between calls, and a failed request is reported once without a retry or a fallback list. The call generates no image.

- Without filters it lists every `gpt-image-*` and `chatgpt-image-*` ID, newest first, and marks the default. When the default isn't listed for the key, it says so.
- `query` searches every listed ID, image models or not, with words that must all appear.
- `model` checks one exact ID.
- Every answer, including the `{ all: true }` index, also reports `svgAuthor`, the SVG author to pass as `svg_model`. See [SVG author](tool-reference.md#svg-author).

Direct text for this provider shows up to 200 entries and counts any additional matches. Code Mode returns all matches in `providers[0].models`. A response that isn't a JSON object with a `data` list of models, each with a usable `id`, fails without quoting the body.

Listing models needs the `api.model.read` scope: a restricted key needs the List models `Read` permission, and its owner needs a project role that grants it ([OpenAI RBAC guide](https://developers.openai.com/api/docs/guides/rbac)). Without it the API answers 403 "You have insufficient permissions for this operation. Missing scopes: api.model.read. ..." and `imagegen_models` reports that error. A key without the scope can still generate images, as one did in the 2026-11-05 run; without a model list, name the model in the request or let the image tools send the default.

`GET /v1/models` reports only each model's ID, creation date, owner and shutdown date. A listed model is not evidence that it supports SVG or GIF output, a size or another feature, and the list is not an allowlist: both image tools still send any model ID unchanged, and the API decides.

### Key precedence

1. If `OC_MULTI_IMAGEGEN_OPENAI_API_KEY` is **present**, it is the credential. A present empty value or a value unsuitable for an HTTP header fails the call without consulting a saved key, before any reference image is read or request is sent. A saved key unsuitable for an HTTP header fails the same way. A rejected key is reported once, without trying another credential.
2. Otherwise, the plugin uses the `openai-images` key saved in OpenCode.

It never reads `OPENAI_API_KEY`, which might be a chat key, or loads a dotenv file.

### Save a key in OpenCode

Run `opencode auth login openai-images`, or connect the **OpenAI Images API** integration. The plugin registers that integration with key and environment methods; it adds no chat provider or model.

When the variable is present, the plugin asks the host to resolve that environment connection directly, even if the host lists a saved key first. Otherwise it resolves the active saved connection. The plugin only checks whether the variable is present and lets the host read its value. It never reads `auth.json`, `OPENCODE_AUTH_CONTENT` or a dotenv file. Missing or non-key credentials produce a message naming the variable or sign-in command. Chat credentials are never used as an image key.

## NanoGPT

Select `nano-gpt` and save a key with `opencode auth login nano-gpt-images` or the **NanoGPT API** integration. The plugin also reads `OC_MULTI_IMAGEGEN_NANOGPT_API_KEY` from the [server environment](#server-environment).

Environment-over-saved precedence, failure behavior and resolution work as for the OpenAI image key. The plugin doesn't read the other providers' keys, `NANOGPT_API_KEY` or dotenv files. It sends the key only to `https://api.nano-gpt.com/api/v1/images`. Result downloads carry no key.

### Generation and editing models

Every image call names an exact supported model ID. `imagegen` creates from text; `imageedit` requires references. On this provider `imagegen_models` answers from the plugin's own table: use it to find the right model and its input schema without a key, file access or network request.

| Family | `imagegen` model | `imageedit` model | Optional controls | Edit references |
| --- | --- | --- | --- | --- |
| GPT Image 2.5 Flare | `openai/gpt-image-2.5/flare/text-to-image` | `openai/gpt-image-2.5/flare/edit` | `resolution`, `aspect_ratio`, `quality`, `background` | Up to 16 |
| Nano Banana Pro | `nano-banana-pro` | `nano-banana-pro-edit` | `resolution`, `aspect_ratio` | Up to 10 |
| FLUX.3 Image | `black-forest-labs/flux-3/text-to-image` | `black-forest-labs/flux-3/edit` | `resolution`, `aspect_ratio` | Up to 10 |
| Seedream 5.0 Pro | `bytedance/seedream-v5.0-pro` | `bytedance/seedream-v5.0-pro` or `bytedance/seedream-v5.0-pro/edit` | `resolution`, including ratios such as `16:9` | Up to 10, each at most 10 MiB |
| Qwen Image 2.1 | `qwen-image-2.1/text-to-image` | `qwen-image-2.1/edit` | `resolution`, `aspect_ratio`, `seed` | Up to 10 |
| Qwen Image 3 Pro | `qwen-image-3-pro` | `qwen-image-3-pro` | `resolution` (`1k`, `2k`), `aspect_ratio` (including `auto`) | Up to 3, each at most 10 MiB |
| WAN 2.7 Image Pro | `wan2.7-image-pro` | `wan2.7-image-pro` | `resolution`; generation includes `4k`, editing excludes it | Up to 9 |
| Muse Image | `meta/muse-image/text-to-image` | `meta/muse-image/text-to-image` | `resolution` carries the aspect ratio | Up to 10 |

The last three families and Seedream's base ID use the same exact ID with both tools. The tool and reference list select the operation; IDs are sent verbatim. Seedream's explicit `/edit` ID remains an additional edit route, not a generation route or a rewritten alias. The catalogue contains 17 operation entries for 13 distinct IDs. An exact-ID lookup describes every matching operation and returns separate argument schemas keyed by `imagegen` and `imageedit` when both apply. Add `operation` to an exact-ID lookup to describe only that operation.

Qwen Image 3 Pro limits a trimmed prompt to 800 Unicode code points. Its provider documents reference dimensions of 384 to 2048 pixels per side; the plugin does not enforce those pixel sizes. Seedream, WAN and Muse have no established prompt-length limit in this table. WAN's model page states 4K generation and 2K editing, so the plugin conservatively excludes `4k` from editing despite the endpoint's combined value list. WAN and Muse have no separate `aspect_ratio`, seed or output-format control. Muse's page describes WebP as its default; native output handling saves the returned format.

Controls left out of a call aren't sent, so NanoGPT applies its defaults. An unsupported control, value, model, operation or unknown argument is rejected before a provider request. No generic passthrough or runtime catalogue fetch is provided; new NanoGPT models need an update to the plugin's table.

Agents are guided to respect the operator's model choice, otherwise pick a supported model and give a short reason. Missing inputs or conflicts with a requested model, capability, cost or requirement need the operator's decision. Errors never silently change a model. Authentication, balance and rate-limit failures aren't retried; an agent should only correct an input when the error identifies a demonstrable mistake.

The curated table follows NanoGPT documentation and public metadata, which are incomplete and inconsistent between sources. A missing control means this plugin doesn't send it, rather than proving the provider lacks it. [Response handling and limits](tool-reference.md#nanogpt-responses-and-errors) explain the supported result shapes.

### NanoGPT live workflow coverage

The observations in this section are historical. They were recorded with earlier releases of the plugin, before version 4.0.0, and haven't been repeated on OpenCode 2.6.6.

On 2026-11-02, standalone OpenCode 1.19.0 with chat model `openai/gpt-6-astra` ran one three-call chain per family below: a scene, a rainy reference edit and a character extraction using the preceding returned path. All 12 calls completed without retries; the scene generations and rainy edits worked. Each extraction prompt requested transparency without a `background` argument, which these four families do not expose.

| Family | Controls used | Observed native outputs | Extraction outcome |
| --- | --- | --- | --- |
| Nano Banana Pro | `resolution: 1k`, `aspect_ratio: 16:9` for scenes, `1:1` for extraction | PNG 1376x768, then PNG 1024x1024 | Opaque painted checkerboard. |
| FLUX.3 Image | `resolution: 1k`, `aspect_ratio: 16:9` for scenes, `1:1` for extraction | PNG 1360x768, then PNG 1024x1024 | RGBA with every pixel opaque and a painted checkerboard. |
| Seedream 5.0 Pro | `resolution: 16:9` for scenes, `1:1` for extraction | JPEG 2730x1536, then JPEG 2048x2048 | Opaque near-white background. Requested `.png` paths became `.jpg` and the returned paths chained successfully. |
| Qwen Image 2.1 | `resolution: 1k`, `aspect_ratio: 16:9` for scenes, `1:1` for extraction | PNG 1376x768, then PNG 1024x1024 | Real alpha: 334,292 transparent, 493,113 partial and 221,171 opaque pixels. The requested envelope appeared on the office door in the scenes and was absent from the extraction. |

An earlier, separately run GPT Image 2.5 Flare three-call chain produced a transparent PNG cut-out, confirmed by inspection of the retained file. That chain was not rerun on the candidate used for the four chains above. Flare is the only supported family exposing `background`; Qwen's result came from the prompt alone, not a background control.

These are single-chain observations, not guarantees of transparency or reliability. They do not cover every parameter, resolution or native output format, or establish OpenCode 2 live parity. Actual image and chat charges were not measured. Inspect alpha and the visual result: a PNG, RGBA channel or checkerboard appearance alone does not prove transparency.

#### Same-ID generation and editing sample

Also on 2026-11-02, the direct-tool runner at `scripts/nanogpt-live.ts` exercised code commit `ba3223105b4737d89b0649f1e5aa42dc055a59a4` in a separate Bun process. It used the real provider's shared `tool.run` flow and existing credential resolver after its permission hook. All ten serial image requests returned HTTP 200 and one image, with no retries. Two deterministic 512x512 PNGs supplied the edits: a teal circular subject with white eyes, purple rectangular mouth and red torso, followed by a blue-and-yellow checker pattern. Those specific attributes were absent from the edit prompt, which assigned subject identity to Image 1 and the umbrella pattern to Image 2.

| Exact ID | Generation controls and output | Edit controls and output | Visual observation |
| --- | --- | --- | --- |
| `qwen-image-3-pro` | `resolution: 1k`, `aspect_ratio: auto`; PNG 1024x1024 | `resolution: 1k`; PNG 1024x1024 | Copper robot, watering can and three sunflowers in the generation. Edit kept the reference face, colors and red torso, added a blue-and-yellow checker umbrella and rainy garden. |
| `bytedance/seedream-v5.0-pro` | `resolution: 1k`; JPEG 1024x1024 | `resolution: 1k`; JPEG 864x1152 | Generation followed the robot/garden prompt. Edit kept the distinctive subject and pattern, added limbs and a rainy garden; composition changed to portrait. |
| `wan2.7-image-pro` | `resolution: 4k`; PNG 4096x4096 | `resolution: 2k`; PNG 2048x2048 | Generation followed the robot/garden prompt. Edit kept the reference face, colors and red torso under the checker umbrella in rain. All three WAN results arrived as download URLs; signed URLs were omitted from evidence. |
| `meta/muse-image/text-to-image` | `resolution: 1:1`; WebP 1600x1600 | `resolution: 1:1`; WebP 1600x1600 | Generation followed the robot/garden prompt. Edit kept the distinctive face and colors, interpreted the red torso as a coat, and applied the checker pattern to the umbrella in a rainy garden. |
| `bytedance/seedream-v5.0-pro/edit` | Edit-only route | `resolution: 1k`; JPEG 1024x1024 | Kept the reference face, colors and red torso, added legs, checker umbrella and rainy garden. The exact `/edit` ID was transmitted. |

An additional `wan2.7-image-pro` generation with `resolution: auto` returned PNG 2048x2048 and a readable robot/garden illustration. It included a crescent moon despite the sunrise prompt. The explicit probe establishes acceptance of `auto` for this sample, not a fixed output size or complete prompt adherence. All ten outputs were opened for visual inspection. Edits regenerated the scene and added details; none establishes pixel-identical preservation.

Local evidence is retained at `/tmp/opencode/nanogpt-both-live-20261102/live/report.json`, with output files, input PNGs, safe request summaries and hashes, plus `visual-review.md` in its parent directory. A separate `preflight/report.json` retains the deliberately failed synthetic transport run. The live run used the source module directly, not either running host adapter or the generated bundle. Mocked provider tests check the exact request body for each of these IDs, and mocked tests of both adapters cover the shared request flow with other NanoGPT models; this sample does not establish live host parity. Actual charges were not measured. No output format was forced on these routes, and JPEG/WebP bytes were saved with matching extensions.

## Gemini API

The `gemini-api` provider sends image calls to Google's Gemini API with the model `gemini-nano-banana-3` (Nano Banana 3). It is the provider for controls that other routes to this model lack: transparent or opaque backgrounds, PNG or JPEG output, binary inpainting masks, upscaling to 2K, 4K or 8K, layered SVG output, thinking level and Google Search grounding.

Nano Banana 3 requires paid-tier Gemini API access. Image generation can incur charges on the key's account, including for thinking tokens and, on grounded calls, for Google Search requests. When saving a result fails, the error warns that Google may already have billed the generation.

### Gemini API key

Select `gemini-api` and save a key with `opencode auth login gemini-images` or the **Google Gemini API** integration. The plugin also reads `OC_MULTI_IMAGEGEN_GEMINI_API_KEY` from the [server environment](#server-environment).

Environment-over-saved precedence, failure behavior and resolution work as for the [OpenAI image key](#key-precedence). The plugin never reads `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, OpenCode's `google` connection or dotenv files. It sends the key only to `https://generativelanguage.googleapis.com`, in the `x-goog-api-key` header and never in the URL, and removes it from error text.

### Using the OpenCode google connection instead

When OpenCode already has a `google` connection, the [`opencode` provider](#opencode-connected-models) can reach the same model with that connection and no separate image key. Use `provider: "opencode"` with `model: "google/gemini-nano-banana-3"`, or add a variant for the thinking level: `#minimal`, `#medium` or `#high`. This route is inferred from OpenCode 2.6.6's catalog, which lists `google/gemini-nano-banana-3` as an image model with those variants; this guide records no live call through it.

The `opencode` route passes the prompt, references, `aspect`, `resolution` and the variant. It has no background, output format, mask, upscale or SVG layering control. Use `gemini-api` when a call needs one of those. Paid-tier access is required on both routes.

### Gemini API requests

Each call sends one `generateContent` request to `v1beta/models/gemini-nano-banana-3`. The request is never retried, and stopping the call cancels it. Nano Banana 3 sends nothing until the image is finished, which took 58 seconds for an 8K PNG in a direct API request, so the plugin waits up to 15 minutes without response data before it fails the request.

The request asks for images only. It sends only the controls a call sets, so the API applies its defaults to the rest. Both tools control size and shape, background, output format, thinking level and Google Search grounding; `imageedit` adds 1 to 14 references, a black-and-white inpainting mask and upscaling. [Gemini API inputs](tool-reference.md#gemini-api-inputs) lists each argument with its values and defaults, and the combinations the plugin refuses before a request.

`imagegen_models({ provider: "gemini-api" })` answers locally, without a key, permission request or network request. The lookup describes the model, its controls, limits and defaults, and the [excluded capabilities](#gemini-api-exclusions).

### Gemini API size limits

The plugin limits the largest edits, because the API returns every image in one JSON response: an 8K PNG measured 116 MB, or 155 MB as base64. These are plugin limits, not API limits:

- `imagegen` accepts `resolution: "8K"`, which returns one image.
- `imageedit` accepts `resolution: "8K"` only with `task: "upscale"` and exactly one reference.
- `task: "upscale"` to `4K` takes at most four references.
- Other raster edits without a mask accept up to `4K`.

Masked edits accept only `1K` or `2K`, because a masked edit keeps the size of its base image. SVG output accepts the request tiers `1K` or `2K` only.

The API adds its own limits. An 8K upscale needs a reference at the 2K tier or larger, so upscale smaller images to 2K first. A masked edit needs an opaque base image between 512x512 and the 2K budget, and a mask with at least one white pixel. The API rejects these requests with an error before generating.

### Gemini API SVG output

With `output_format: "svg"`, the API returns the SVG and a flattened PNG preview, and the plugin saves each one that passes its checks; see [several returned images](tool-reference.md#several-returned-images) for partial failures. From a text prompt, layered SVGs may embed PNG, JPEG or WebP layers and import Google Fonts `css2` style sheets; a browser that opens such a file directly fetches the fonts from Google. The saved SVG gets the shared [SVG checks](tool-reference.md#output-files).

### Gemini API Search grounding

With `grounding: "web"` or `"web_and_image"`, the model can search Google before it draws, which helps with current or factual subjects. Grounding is off unless a call sets it. A grounded call can bill Google Search requests on top of the image; Google's pricing page lists the rate. Image search can't search for people.

When Google returns Search Suggestions, the plugin saves them unmodified as an HTML file beside the first saved image, such as `poster.search.html` beside `poster.png`. The result message names that file and tells the agent to show the suggestions to the user together with the image, unmodified, as the Gemini API Terms require. Showing them is up to the agent and the application that displays its output; the plugin only saves the file and passes on the instruction. [Gemini API Search grounding](tool-reference.md#gemini-api-search-grounding) describes the request, the saved file and the result message.

### Gemini API exclusions

The plugin leaves out these Gemini API capabilities:

| Capability | Reason |
| --- | --- |
| Multi-turn editing, thought signatures and the Interactions API | Each call is one stateless request. Pass the previous result to `imageedit` to continue. |
| Batch API | Batch jobs finish asynchronously. The image tools wait for and save the result in the same call. |
| Several candidates per request | The API rejects `candidateCount` above 1 for this model with "Multiple candidates is not enabled". |
| Video input | References are still PNG, JPEG or WebP images. |
| Thought text and other text output | The plugin skips thought and text parts. Search Suggestions come from grounding metadata and are saved separately. |
| `512` size | The API rejects it for this model. |
| Other Gemini image models | `model` accepts only `gemini-nano-banana-3`. |

### Gemini API live coverage

On 2026-12-22, a smoke run called the `gemini-api` tools through the plugin's shared `tool.run` flow with a real key. Each case ran once:

| Case | Observed result |
| --- | --- |
| Transparent PNG generation | PNG 1024x1024, 73% of pixels transparent. |
| `output_format` unset, `out` ending in `.png` | The API returned JPEG; the plugin saved it with the extension adjusted to `.jpg`. |
| Masked edit | The area outside the mask stayed nearly unchanged: a sampled mean absolute RGB channel difference (0-255) of 0.11 outside the mask and 21.2 inside it. |
| Upscale of two references to `2K` | Two images, 2688x1512 and 2048x2048, saved in reference order. |
| SVG from a reference image | A pure vector SVG (`fox.svg`) and its PNG preview (`fox-1.png`). |
| Layer decomposition | Five PNG layers. |
| Invalid key | `Gemini API request failed (HTTP 400 INVALID_ARGUMENT): API key not valid...`, ending with `Do not retry; the operator needs to check the Gemini API key.` |

One run per case shows that the path works; it does not establish how often a prompt succeeds. Observations this guide describes as direct API requests come from requests sent to the API without the plugin.

## OpenCode connected models

The `opencode` provider generates through the image models of the providers connected in OpenCode, using the host's `ctx.experimental.generate.image` and listing models with `ctx.model.list({ types: ["image"] })`. If either API is missing, default discovery still works. Explicitly selecting `opencode` through `backend`, `backends` or the server variable requires both APIs at load. OpenCode signs each request with the model's provider connection, and the prompt and references go to that provider. [Using the OpenCode google connection instead](#using-the-opencode-google-connection-instead) shows this route for Nano Banana 3.

- **`imagegen_models`** asks for the `imagegen_models` permission on the `opencode` resource, then lists the enabled image models as `providerID/modelID` with their display name, their variants and `edit: yes` or `edit: no` for whether the model accepts input images. In Code Mode the same fact is in each model's `operations`: a model that accepts input images has `operations` that includes `"edit"`. `query` filters by words that must all appear in the reference or name, ignoring case; `model` checks one exact `providerID/modelID`. Nothing is cached.
- **`imagegen`** and **`imageedit`** require `model` as `providerID/modelID` or `providerID/modelID#variant`. The provider ID ends at the first `/`, so a model ID can hold further slashes, as in `openrouter/black-forest-labs/flux-2-pro#hd`. Before generating, the plugin checks the host's catalog: the model must be an enabled image model, a named variant must exist, and an `imageedit` model must accept input images.

The image tools need two permissions, both granted before any reference is read:

1. The plugin's own `imagegen` or `imageedit` permission on the `opencode` resource.
2. OpenCode's `generate_image` permission on the exact model reference the call names, including `#variant` when set.

A denial of either stops the call. `imagegen_models` needs only its own permission. [OpenCode provider and generate_image](permissions.md#opencode-provider-and-generate_image) shows the rules.

The result reports the saved file's measured pixel dimensions. It can also list a bounded set of the settings and warnings that the provider reports through the host, as described under [provider-reported settings and warnings](tool-reference.md#provider-reported-settings-and-warnings); the plugin can't confirm that the provider applied those settings. [OpenCode inputs](tool-reference.md#opencode-inputs) lists the arguments and the reference limit of 16 images, each at most 20 MiB. [OpenCode aspect and resolution](tool-reference.md#opencode-aspect-and-resolution) covers sizing.

OpenCode's own image generation applies the host's retry policy for one-shot requests, which retries eligible provider errors. This is the one exception to the plugin's no-retry rule: the host manages those retries, and the plugin itself sends one request. Cancellation is forwarded to the host as `{ signal }`. The plugin also checks for cancellation after the catalog lookup and before saving, so a cancelled call starts no generation after the lookup. Cancellation during saving stops before the next file; files already saved are kept and the error lists them.

OpenCode 2.6.6 also offers a built-in, experimental `generate_image` tool. The `opencode` provider uses the same `generate_image` permission but waits for and saves results differently; [built-in image generation](tool-reference.md#built-in-image-generation) compares them.

## Compatibility and recorded coverage

Version 4.0.0 supports OpenCode 2.6.6 only. It is built against the type definitions of `@opencode/plugin` 2.6.6 and checked with mocked unit tests against a fake host. This guide records no live run of version 4.0.0. The `gemini-api` provider is likewise checked with mocked unit tests only. Its request and response shapes, timings, sizes and refusals come from direct Gemini API requests recorded on 2026-12-22 UTC, which didn't run the plugin. For OpenCode 1 and earlier OpenCode 2 releases, use `oc-multi-imagegen@3.0.0`.

Path resolution and the server-side file system are unchanged from 3.0.0. Relative paths follow the calling session's directory, and the plugin reads references from and writes results to the file system of the OpenCode server process. This guide makes no claim about remote or hosted OpenCode servers.

### Recorded runs of earlier releases

The runs below tested releases before 4.0.0 on OpenCode 1 and earlier OpenCode 2 versions. They are historical and don't establish the behavior of version 4.0.0 or of OpenCode 2.6.6.

| Host | 3.x support floor | Recorded coverage |
| --- | --- | --- |
| OpenCode 1 | 1.18.29 | 1.19.3: real-agent Codex, OpenAI API and NanoGPT runs. Floor: plugin/skill load and OpenAI API sign-in registration only. |
| OpenCode 2 | 2.3.2 | 2.0.32: real-agent Codex, OpenAI API and NanoGPT runs, with the image tools registered as direct tools. No live run used 2.3.2 or Code Mode registration. |

No recorded live run covered the `opencode` provider, the `image` Code Mode namespace, plugin options, several providers in one load, HTTPS reference URLs, the OpenAI `mask` or inline `preview`.

The Codex container runs covered skill loading and image generation before provider selection existed. OpenAI API runs covered generation and a reference edit on each host, including environment-key precedence and, in an earlier run, saved keys. One recorded run, on OpenCode 1.19.3 and 2.0.32, exercised `imageedit` on Codex and the OpenAI Images API: the agent generated with `imagegen` and edited that result with `imageedit`, and every call completed. The earlier recorded reference edits on those providers predate `imageedit`: each was an `imagegen` call with `images`. The [container runbook](https://github.com/imarshallwidjaja/oc-multi-imagegen/blob/main/docs/container-testing.md) holds the current procedure.

The README artwork is a separate live Codex example chain, not a container compatibility run. For the OpenAI Images API's `imagegen_models`, its `gpt-image-2.6-sunburst` default and its GIF and SVG output, container runs on OpenCode 1.19.3 and 2.0.32 on 2026-11-05 observed the following. With plugin source at commit `39869d3`, PNG generation and a reference edit with the default model completed, a four-frame GIF completed at 768x768 and was rejected at 1024x1024, and SVG without `svg_model` was rejected because the account requires an author. With plugin source at commit `36d2f01`, SVG with the operator-chosen author `svg_model: "gpt-6.1-sol"` completed on both hosts and saved a static SVG of paths, rects and a circle with a 1024x1024 viewBox. On those runs `imagegen_models` returned 403 because the key lacked `api.model.read`. A later run with plugin source at commit `026e0e5` covered generation with `imagegen` and a reference edit with `imageedit`; in it every `imagegen_models` call completed and listed 11 of the key's 96 model IDs with `gpt-image-2.6-sunburst` as the default.

On 2026-11-08 UTC, a scoped real-agent verification of source `657763cc` exercised OpenCode 1.19.3 and 2.0.32 with the Codex, OpenAI Images API and NanoGPT providers. Each host completed Codex PNG generation and editing, OpenAI PNG generation and editing plus JPEG, WebP, four-frame GIF and SVG generation, and NanoGPT `bytedance/seedream-v5.0-pro` generation and editing with `resolution: 1k`. OpenAI model lookups completed on both hosts and listed the SVG author `gpt-6.1-sol` used in those calls. Codex and OpenAI image calls requested default models and low quality; the applied models and quality were not verified.

## Account access and data

Prompts and reference images go to the active provider. Calls may consume ChatGPT quota or API credit. The plugin doesn't probe key scope or model availability on its own; on the OpenAI Images API an agent can list the key's models with `imagegen_models`. Credentials are resolved per call after permission and are never written, activated or refreshed by the plugin.

This is an unofficial integration, not an OpenAI, Google or OpenCode product. The MIT license covers the software, not provider access or service terms.
