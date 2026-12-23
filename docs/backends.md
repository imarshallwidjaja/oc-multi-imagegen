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

For provider-specific information, pass `provider` to `imagegen_models`. When only one provider is configured, the tool always returns that provider's information, even with `{}`. On `openai-api` this makes an authenticated request, and on `opencode` it reads the host's model catalog. Both ask for permission first.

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

The plugin reads these variables from the OpenCode server process. In OpenCode 2.6.6 that is normally the shared background service. The service keeps the environment of the shell that started it, plus any variables saved with `opencode service set env`. This has two effects:

- A variable you export later doesn't reach a service that is already running.
- A variable that is exported when the service starts does reach the plugin. An exported image key then takes precedence over the saved key, and `OC_MULTI_IMAGEGEN_BACKEND` fails the plugin load if the options also set `backend` or `backends`.

To configure the plugin reliably, use one of these:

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

The plugin load fails, with an error that identifies the option key or position without echoing arbitrary values, in these cases:

- Both `backend` and `backends` are set.
- An option key or provider ID is unknown. The IDs are `codex`, `openai-api`, `nano-gpt`, `gemini-api` and `opencode`.
- `backends` is empty. An empty `disabledProviders` is accepted and excludes nothing.
- A list names the same ID twice.
- The exclusions leave no providers.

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

Codex uses OpenCode's ChatGPT sign-in. Access depends on your account and the availability and limits of the ChatGPT Codex image service. An OpenAI API key doesn't authenticate it.

The plugin checks the active `openai` connection on each Codex image call:

- It accepts only the legacy methods, **Codex browser (legacy)** and **Codex device code (legacy)**, with the connection's account ID when present.
- It rejects the **Sign in with ChatGPT** token-sharing method, API keys, missing connections and unrecognized methods.
- Host credential lookup or refresh errors propagate unchanged.

The plugin doesn't read `OPENCODE_AUTH_CONTENT` or `auth.json`, and doesn't refresh OAuth tokens. The image API key variables don't affect Codex.

`imagegen` posts to the Codex generations endpoint and `imageedit` to its edits endpoint, with up to five references. The default request names `gpt-image-2` with `quality: auto`.

Treat `model` and `quality` as **requested, not verified**. The plugin sends overrides unchanged, and the result marks them unverified, even when the response reports some settings (see [provider-reported settings and warnings](tool-reference.md#provider-reported-settings-and-warnings)). In a direct-request study on one ChatGPT Pro account on 2026-10-20, requests accepted nonexistent model names and didn't reliably honor requested quality tiers. The returned dimensions can also differ from the requested [size](tool-reference.md#codex-presets).

`imagegen_models({ provider: "codex" })` summarizes the defaults, size presets and reference limit locally. Codex provides no authoritative model list.

## OpenAI Images API

This provider uses a key separate from the `openai` chat provider. The plugin sends it only to OpenAI: to `/v1/images/generations` for `imagegen`, to `/v1/images/edits` for `imageedit`, and to `/v1/models` when an agent calls `imagegen_models`. Loading the plugin doesn't check the key or make a network request.

Both image tools default to model `gpt-image-2.6-sunburst`, quality `auto` and output format `png`. The plugin passes any nonempty `model` or `quality` string through unchanged. The API decides whether the model exists, the key can use it and the settings are supported. [Codex and OpenAI arguments](tool-reference.md#codex-and-openai-arguments) lists every control.

Both tools can also return JPEG, WebP, an animated GIF or a static SVG; see [OpenAI output formats](tool-reference.md#openai-output-formats).

Image calls bill the key's account. HTTP errors include the status and up to 500 characters of the response body, with the key removed.

### Model discovery

`imagegen_models({ provider: "openai-api" })` lists the image models visible to the key. The tool descriptions ask agents to call it before choosing a model. Each call asks for the `imagegen_models` permission on the `openai-api` resource, resolves the key the same way as the image tools, and sends one `GET /v1/models` request. Nothing is fetched when the plugin loads, nothing is cached between calls, and a failed request is reported once without a retry or a fallback list. The call generates no image.

- Without filters it lists every `gpt-image-*` and `chatgpt-image-*` ID, newest first, and marks the default. When the default isn't listed for the key, it says so.
- `query` searches every listed ID, image models or not, with words that must all appear.
- `model` checks one exact ID.
- Every answer, including the `{ all: true }` index, also reports `svgAuthor`, the SVG author to pass as `svg_model`. See [SVG author](tool-reference.md#svg-author).

Direct text for this provider shows up to 200 entries and counts any additional matches. Code Mode returns all matches in `providers[0].models`. A response that isn't a JSON object with a `data` list of models, each with a usable `id`, fails without quoting the body.

Listing models needs the `api.model.read` scope: a restricted key needs the List models `Read` permission, and its owner needs a project role that grants it ([OpenAI RBAC guide](https://developers.openai.com/api/docs/guides/rbac)). Without it the API answers 403 "You have insufficient permissions for this operation. Missing scopes: api.model.read. ..." and `imagegen_models` reports that error. A key without the scope can still generate images, as one did in a run on 2026-11-05. Without a model list, name the model in the request or let the image tools send the default.

`GET /v1/models` reports only each model's ID, creation date, owner and shutdown date. A listed model is not evidence that it supports SVG or GIF output, a size or another feature. The list is not an allowlist either: both image tools still send any model ID unchanged, and the API decides.

### Key precedence

1. If `OC_MULTI_IMAGEGEN_OPENAI_API_KEY` is **present**, it is the credential. A present but empty value fails the call without consulting a saved key.
2. Otherwise, the plugin uses the `openai-images` key saved in OpenCode.

A key from either source that is unsuitable for an HTTP header fails the call before any reference image is read or request is sent. The saved key isn't tried in place of a bad variable. A rejected key is reported once, without trying another credential.

The plugin never reads `OPENAI_API_KEY`, which might be a chat key, or loads a dotenv file.

### Save a key in OpenCode

Run `opencode auth login openai-images`, or connect the **OpenAI Images API** integration. The plugin registers that integration with key and environment methods; it adds no chat provider or model.

When the variable is present, the plugin asks the host to resolve that environment connection directly, even if the host lists a saved key first. Otherwise it resolves the active saved connection. The plugin only checks whether the variable is present and lets the host read its value. It never reads `auth.json` or `OPENCODE_AUTH_CONTENT`. Missing or non-key credentials produce a message naming the variable or the integration that needs a key. Chat credentials are never used as an image key.

## NanoGPT

Select `nano-gpt` and save a key with `opencode auth login nano-gpt-images` or the **NanoGPT API** integration. The plugin also reads `OC_MULTI_IMAGEGEN_NANOGPT_API_KEY` from the [server environment](#server-environment).

Environment-over-saved precedence, failure behavior and resolution work as for the [OpenAI image key](#key-precedence). The plugin doesn't read the other providers' keys, `NANOGPT_API_KEY` or dotenv files. It sends the key only to `https://api.nano-gpt.com/api/v1/images`. Result downloads carry no key.

### Generation and editing models

Every image call names an exact supported model ID. On this provider `imagegen_models` answers from the plugin's own table, without a key, file access or a network request. Use it to find the right model and its input schema.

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

Qwen Image 3 Pro, WAN, Muse and Seedream's base ID use the same exact ID with both tools. The tool selects the operation, and IDs are sent verbatim. Seedream's `/edit` ID is an additional route for `imageedit` only. The catalog contains 17 operation entries for 13 distinct IDs. An exact-ID lookup describes every matching operation; add `operation` to describe only one.

Some families have further limits:

- **Prompt length:** the plugin accepts at most 32,000 Unicode code points on GPT Image 2.5 Flare and 800 on Qwen Image 3 Pro, counted after trimming. The plugin's table sets no prompt limit for the other families.
- **WAN editing:** the plugin excludes `4k`. WAN's model page states 4K generation and 2K editing, although the endpoint's combined value list includes `4k`.
- **Qwen Image 3 Pro references:** the provider documents 384 to 2048 pixels per side. The plugin doesn't check pixel sizes.
- **FLUX.3 Image references:** the provider documents at least 256 pixels per side and at most 16 megapixels, with downscaling above four megapixels. The plugin doesn't check pixel sizes.
- **Muse output:** the model page describes WebP as its default. The plugin saves the returned format.

Controls left out of a call aren't sent, so NanoGPT applies its defaults. The plugin rejects an unsupported control, value, model, operation or unknown argument before a provider request. It has no generic passthrough and fetches no catalog at run time, so new NanoGPT models need an update to the plugin's table.

The tool descriptions ask agents to respect the operator's model choice, and otherwise to pick a supported model and give a short reason. Missing inputs or conflicts with a requested model, capability, cost or requirement need the operator's decision. Errors never silently change a model. Authentication, balance and rate-limit failures aren't retried; an agent should only correct an input when the error identifies a demonstrable mistake.

The table follows NanoGPT documentation and public metadata, which are incomplete and inconsistent between sources. A missing control means that this plugin doesn't send it; the provider may still offer it. [NanoGPT responses and errors](tool-reference.md#nanogpt-responses-and-errors) explains the supported result shapes.

### NanoGPT live workflow coverage

All dated results in this section are from 2026-11-02, with plugin code from before 4.0.0. They haven't been repeated with version 4.0.0 or on OpenCode 2.6.6. Each case ran once, so a result shows what one call returned and doesn't establish how reliable the model is. The runs don't cover every parameter, resolution or output format. Actual image and chat charges were not measured.

#### Scene, edit and cut-out chains

An agent on standalone OpenCode 1.19.0 ran one chain of three calls per family: a scene, a rainy edit of that scene, and a character cut-out from the edit. All 12 calls completed without retries, and the scenes and rainy edits worked. The cut-out prompts asked for transparency in words, because these four families have no `background` argument.

| Family | Controls used | Returned files | Cut-out result |
| --- | --- | --- | --- |
| Nano Banana Pro | `resolution: 1k`, `aspect_ratio: 16:9` for scenes, `1:1` for the cut-out | PNG 1376x768, then PNG 1024x1024 | Opaque, with a painted checkerboard. |
| FLUX.3 Image | `resolution: 1k`, `aspect_ratio: 16:9` for scenes, `1:1` for the cut-out | PNG 1360x768, then PNG 1024x1024 | RGBA with every pixel opaque, and a painted checkerboard. |
| Seedream 5.0 Pro | `resolution: 16:9` for scenes, `1:1` for the cut-out | JPEG 2730x1536, then JPEG 2048x2048 | Opaque near-white background. Requested `.png` paths became `.jpg`, and the returned paths chained successfully. |
| Qwen Image 2.1 | `resolution: 1k`, `aspect_ratio: 16:9` for scenes, `1:1` for the cut-out | PNG 1376x768, then PNG 1024x1024 | Real alpha: 334,292 transparent, 493,113 partial and 221,171 opaque pixels. An envelope that the prompt asked for was missing from the cut-out. |

In an earlier, separate chain, GPT Image 2.5 Flare produced a transparent PNG cut-out. It is the only supported family with a `background` control.

A PNG file, an RGBA channel or a visible checkerboard doesn't prove transparency. Inspect the alpha and the image.

#### Same-ID generation and editing sample

These ten requests called the provider code directly, without an OpenCode host. Each returned HTTP 200 and one image, with no retries. The edits combined two 512x512 PNG references: Image 1, a teal circular subject with white eyes, a purple mouth and a red torso, and Image 2, a blue-and-yellow checker pattern for an umbrella. The edit prompt didn't describe those attributes, so they show whether an edit used the references.

| Exact ID | Generation controls and output | Edit controls and output | Visual observation |
| --- | --- | --- | --- |
| `qwen-image-3-pro` | `resolution: 1k`, `aspect_ratio: auto`; PNG 1024x1024 | `resolution: 1k`; PNG 1024x1024 | The generation followed the prompt. The edit kept the face, colors and red torso, and added the checker umbrella and a rainy garden. |
| `bytedance/seedream-v5.0-pro` | `resolution: 1k`; JPEG 1024x1024 | `resolution: 1k`; JPEG 864x1152 | The generation followed the prompt. The edit kept the subject and pattern, added limbs and a rainy garden, and changed to portrait. |
| `wan2.7-image-pro` | `resolution: 4k`; PNG 4096x4096 | `resolution: 2k`; PNG 2048x2048 | The generation followed the prompt. The edit kept the face, colors and red torso under the checker umbrella in rain. |
| `wan2.7-image-pro` | `resolution: auto`; PNG 2048x2048 | Not run | A readable illustration, with a crescent moon despite the sunrise prompt. |
| `meta/muse-image/text-to-image` | `resolution: 1:1`; WebP 1600x1600 | `resolution: 1:1`; WebP 1600x1600 | The generation followed the prompt. The edit kept the face and colors, turned the red torso into a coat, and applied the pattern to the umbrella in a rainy garden. |
| `bytedance/seedream-v5.0-pro/edit` | Edit-only route | `resolution: 1k`; JPEG 1024x1024 | Kept the face, colors and red torso, and added legs, the checker umbrella and a rainy garden. |

All three WAN results arrived as download URLs. JPEG and WebP results were saved with matching extensions. Every edit regenerated the scene and added details, so none shows pixel-identical preservation.

## Gemini API

The `gemini-api` provider sends image calls to Google's Gemini API with the model `gemini-nano-banana-3` (Nano Banana 3). It is the provider for controls that other routes to this model lack: transparent or opaque backgrounds, PNG or JPEG output, binary inpainting masks, upscaling to 2K, 4K or 8K, layered SVG output, thinking level and Google Search grounding.

Nano Banana 3 requires paid-tier Gemini API access. Image generation can incur charges on the key's account, including for thinking tokens and, on grounded calls, for Google Search requests. When saving a result fails, the error warns that Google may already have billed the generation.

### Gemini API key

Select `gemini-api` and save a key with `opencode auth login gemini-images` or the **Google Gemini API** integration. The plugin also reads `OC_MULTI_IMAGEGEN_GEMINI_API_KEY` from the [server environment](#server-environment).

Environment-over-saved precedence, failure behavior and resolution work as for the [OpenAI image key](#key-precedence). The plugin never reads `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, OpenCode's `google` connection or dotenv files. It sends the key only to `https://generativelanguage.googleapis.com`, in the `x-goog-api-key` header and never in the URL, and removes it from error text.

### Using the OpenCode google connection instead

When OpenCode already has a `google` connection, the [`opencode` provider](#opencode-connected-models) can reach the same model with that connection and no separate image key. Use `provider: "opencode"` with `model: "google/gemini-nano-banana-3"`, or add a variant for the thinking level: `#minimal`, `#medium` or `#high`. This route is inferred from OpenCode 2.6.6's catalog, which lists the model with those variants. This guide records no live call through it.

The `opencode` route passes the prompt, references, `aspect`, `resolution` and the variant. It has no background, output format, mask, upscale or SVG layering control. Use `gemini-api` when a call needs one of those. Paid-tier access is required on both routes.

### Gemini API requests

Each call sends one `generateContent` request to `v1beta/models/gemini-nano-banana-3`. The request is never retried, and stopping the call cancels it. Nano Banana 3 sends nothing until the image is finished, which took 58 seconds for an 8K PNG in a direct API request, so the plugin waits up to 15 minutes without response data before it fails the request.

The request asks for images only. It sends only the controls a call sets, so the API applies its defaults to the rest. [Gemini API inputs](tool-reference.md#gemini-api-inputs) lists each argument with its values and defaults. The plugin also refuses some [combinations](tool-reference.md#gemini-api-refused-combinations) before a request and caps large edits; see [Gemini API size limits](tool-reference.md#gemini-api-size-limits).

`imagegen_models({ provider: "gemini-api" })` answers locally, without a key, permission request or network request. It describes the model, its controls, limits and defaults, and the [excluded capabilities](#gemini-api-exclusions).

### Gemini API SVG output

SVG output returns a layered SVG and a flattened PNG preview, and the plugin saves each one that passes its checks. An SVG made from a text prompt may embed raster layers and import Google Fonts. A browser that opens such a file directly fetches the fonts from Google. [Gemini API SVG layering](tool-reference.md#gemini-api-svg-layering) covers the files, partial failures and how to get a pure vector SVG.

### Gemini API Search grounding

With `grounding: "web"` or `"web_and_image"`, the model can search Google before it draws, which helps with current or factual subjects. Grounding is off unless a call sets it. A grounded call can bill Google Search requests on top of the image; Google's pricing page lists the rate.

The Gemini API Terms require returned Search Suggestions to be shown to the user together with the image, unmodified. The plugin saves them as an HTML file beside the image and tells the agent to show them. Showing them is up to the agent and the application that displays its output. The [tool reference](tool-reference.md#gemini-api-search-grounding) describes the request, the saved file and the result message.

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

The runs below used real keys before the 4.0.0 release. Each case ran between one and three times, which shows that the path works and doesn't establish how often a prompt succeeds.

**Through OpenCode.** On 2026-12-22 UTC, the provider was used through a running OpenCode 2.6.7 server with a saved key:

- Transparent PNG generation
- Generation at `aspect_ratio: "8:1"`
- Generation with web grounding
- A masked edit
- Layer decomposition
- An upscale to `2K`
- SVG layering from a text prompt

Two of those cases were compared in detail:

| Case | Observed result |
| --- | --- |
| Masked edit, compared with the OpenAI Images API on the same image | Pixels outside the mask that changed by more than 10/255: 0% with Gemini and 1.56% with OpenAI, one run each. OpenAI used low `quality` and `complexity`. |
| Layer decomposition | Without a request to keep size and position, one object came back enlarged and moved. That was one run. With that request, the layers lined up in both of two further runs. |

**Without an OpenCode server.** On 2026-12-22, a smoke run called the plugin's `gemini-api` tools directly. Each case ran once:

| Case | Observed result |
| --- | --- |
| Transparent PNG generation | PNG 1024x1024, 73% of pixels transparent. |
| `output_format` unset, `out` ending in `.png` | The API returned JPEG; the plugin saved it with the extension adjusted to `.jpg`. |
| Masked edit | The sampled mean absolute RGB channel difference (0-255) was 0.11 outside the mask and 21.2 inside it. |
| Upscale of two references to `2K` | Two images, 2688x1512 and 2048x2048, saved in reference order. |
| SVG from a reference image | A pure vector SVG (`fox.svg`) and its PNG preview (`fox-1.png`). |
| Layer decomposition | Five PNG layers. |
| Invalid key | `Gemini API request failed (HTTP 400 INVALID_ARGUMENT): API key not valid...`, ending with `Do not retry; the operator needs to check the Gemini API key.` |

**Without the plugin.** Observations that this documentation describes as direct API requests come from requests sent to the API on 2026-12-22 UTC.

## OpenCode connected models

The `opencode` provider generates through the image models of the providers connected in OpenCode, using the host's `ctx.experimental.generate.image` and listing models with `ctx.model.list({ types: ["image"] })`. OpenCode signs each request with the model's provider connection, and the prompt and references go to that provider. [Using the OpenCode google connection instead](#using-the-opencode-google-connection-instead) shows this route for Nano Banana 3.

If either host API is missing, default discovery still works. Explicitly selecting `opencode` through `backend`, `backends` or the server variable requires both APIs at load.

- **`imagegen_models`** asks for the `imagegen_models` permission on the `opencode` resource, then lists the enabled image models as `providerID/modelID` with their display name, their variants and `edit: yes` or `edit: no` for whether the model accepts input images. In Code Mode the same fact is in each model's `operations`: a model that accepts input images has `operations` that includes `"edit"`. `query` filters by words that must all appear in the reference or name, ignoring case; `model` checks one exact `providerID/modelID`. Nothing is cached.
- **`imagegen`** and **`imageedit`** require `model` as `providerID/modelID` or `providerID/modelID#variant`. The provider ID ends at the first `/`, so a model ID can hold further slashes, as in `openrouter/black-forest-labs/flux-2-pro#hd`. Before generating, the plugin checks the host's catalog: the model must be an enabled image model, a named variant must exist, and an `imageedit` model must accept input images.

The image tools need two permissions, both granted before any reference is read:

1. The plugin's own `imagegen` or `imageedit` permission on the `opencode` resource.
2. OpenCode's `generate_image` permission on the exact model reference the call names, including `#variant` when set.

A denial of either stops the call. `imagegen_models` needs only its own permission. [OpenCode provider and generate_image](permissions.md#opencode-provider-and-generate_image) shows the rules.

The result reports the saved file's measured pixel dimensions. It can also list some settings and warnings that the provider reports through the host; see [provider-reported settings and warnings](tool-reference.md#provider-reported-settings-and-warnings). The plugin can't confirm that the provider applied those settings. [OpenCode inputs](tool-reference.md#opencode-inputs) lists the arguments, and [reference images](tool-reference.md#reference-images) the file limits.

OpenCode's own image generation applies the host's retry policy for one-shot requests, which retries eligible provider errors. This is the one exception to the plugin's no-retry rule: the host manages those retries, and the plugin itself sends one request.

The plugin forwards cancellation to the host as `{ signal }`. It also checks for cancellation after the catalog lookup and before saving, so a call cancelled during the lookup starts no generation. Cancellation during saving stops before the next file; files already saved are kept and the error lists them.

OpenCode 2.6.6 also offers a built-in, experimental `generate_image` tool. The `opencode` provider uses the same `generate_image` permission but waits for and saves results differently; [built-in image generation](tool-reference.md#built-in-image-generation) compares them.

## Compatibility and recorded coverage

Version 4.0.0 is built for OpenCode 2.6.6 and has been run live on 2.6.7. Other versions haven't been checked. Version 3.0.0 supports OpenCode 1 from 1.18.29 and OpenCode 2 from 2.3.2.

Version 4.0.0 is built against the type definitions of `@opencode/plugin` 2.6.6 and checked with mocked unit tests against a fake host. Version 4 code was used live with two providers, through an OpenCode 2.6.7 server on 2026-12-22 UTC:

- **`gemini-api`:** the cases under [Gemini API live coverage](#gemini-api-live-coverage).
- **`openai-api`:** a six-frame 512x512 GIF from a reference image, a transparent WebP with `output_compression: 60` (two runs) and one masked edit, all at low quality.

This guide records no live run of version 4.0.0 with `codex`, `nano-gpt` or `opencode`.

Path resolution and the server-side file system are unchanged from 3.0.0. Relative paths follow the calling session's directory, and the plugin reads references from and writes results to the file system of the OpenCode server process. This guide makes no claim about remote or hosted OpenCode servers.

### Recorded runs of earlier releases

These live runs used real agents with plugin code from before 4.0.0, on OpenCode 1.19.3 and 2.0.32. They don't establish the behavior of version 4.0.0 or of OpenCode 2.6.6. On OpenCode 2.0.32 the image tools were registered as direct tools.

On 2026-11-08 UTC, these calls completed on both hosts:

| Provider | Completed calls |
| --- | --- |
| Codex | PNG generation and a reference edit. |
| OpenAI Images API | PNG generation and a reference edit. JPEG, WebP, four-frame GIF and SVG generation. Model lookups. |
| NanoGPT | `bytedance/seedream-v5.0-pro` generation and editing with `resolution: 1k`. |

The Codex and OpenAI calls requested the default models and low quality. The applied models and quality were not verified. Other OpenAI runs covered an environment key taking precedence and, earlier, saved keys.

OpenAI runs that began on 2026-11-05 also showed these limits:

- **GIF size:** a four-frame GIF completed at 768x768 and was rejected at 1024x1024.
- **SVG author:** SVG without `svg_model` was rejected, because the account requires an author. With the operator's choice `gpt-6.1-sol` it completed and saved a static SVG with a 1024x1024 `viewBox`.
- **Model list:** `imagegen_models` returned 403 while the key lacked `api.model.read`. In a later run every lookup completed and listed 11 of the key's 96 model IDs, with `gpt-image-2.6-sunburst` as the default.

The 3.x releases support OpenCode 1 from 1.18.29 and OpenCode 2 from 2.3.2. On 1.18.29, only plugin and skill loading and the OpenAI API sign-in registration were checked. No live run used 2.3.2 or Code Mode registration.

No recorded live run before 4.0.0 covered the `opencode` provider, the `image` Code Mode namespace, plugin options, several providers in one load, HTTPS reference URLs, the OpenAI `mask` or inline `preview`.

The README artwork comes from separate Codex calls, described in the [walkthrough](examples.md). The [container runbook](https://github.com/imarshallwidjaja/oc-multi-imagegen/blob/main/docs/container-testing.md) holds the current test procedure.

## Account access and data

Prompts and reference images go to the active provider. Calls may consume ChatGPT quota or API credit. The plugin doesn't probe key scope or model availability on its own; on the OpenAI Images API an agent can list the key's models with `imagegen_models`. Credentials are resolved per call after permission and are never written, activated or refreshed by the plugin.

This is an unofficial integration, not an OpenAI, Google or OpenCode product. The MIT license covers the software, not provider access or service terms.
