# Tool reference

[README](../README.md) · [Examples](examples.md) · [Providers](backends.md) · [Permissions](permissions.md)

The plugin registers three shared tools:

- `imagegen` creates a new image from a text prompt. It takes no reference images.
- `imageedit` changes, restyles or combines existing images. It requires reference images.
- `imagegen_models` checks connections or reports provider-specific models and controls.

Look up an argument in [arguments by provider](#arguments-by-provider), which links to its values and limits.

## Tool paths

The paths stay the same for every provider:

| Code Mode inside `execute` | Direct tool when `execute` is denied |
| --- | --- |
| `tools.image.imagegen_models` | `image_imagegen_models` |
| `tools.image.imagegen` | `image_imagegen` |
| `tools.image.imageedit` | `image_imageedit` |

The permission actions and resources don't change with the path; see [permissions](permissions.md#rules).

## Arguments by provider

These arguments work the same way on every provider:

| Argument | Tools | Behavior |
| --- | --- | --- |
| `provider` | All | `codex`, `openai-api`, `nano-gpt`, `gemini-api` or `opencode`. Required on image calls unless [configuration](backends.md#configuration) permits exactly one provider. An active connection doesn't replace the choice. |
| `prompt` | `imagegen`, `imageedit` | Required. For `imagegen`, a description of the new image. For `imageedit`, the change to make, with each reference's role. A Gemini API [upscale](#gemini-api-upscaling) takes `""`. |
| `out` | `imagegen`, `imageedit` | Required destination path, relative to the calling session's directory unless absolute. See [output files](#output-files). |
| `images` | `imageedit` | Required list of local paths or HTTPS URLs. See [reference images](#reference-images) for the count and file limits. |
| `preview` | `imagegen`, `imageedit` | Optional boolean, defaults to `false`. See [inline preview](#inline-preview). |

The other arguments depend on the provider:

| Argument | Providers | Details |
| --- | --- | --- |
| `model` | Optional on `codex`, `openai-api` and `gemini-api`; required on `nano-gpt` and `opencode` | [Codex and OpenAI](#codex-and-openai-arguments), [NanoGPT](#nanogpt-inputs), [Gemini API](#gemini-api-inputs), [OpenCode](#opencode-inputs) |
| `size` | `codex`, `openai-api` (required) | [Sizes](#sizes) |
| `resolution` | `nano-gpt`, `gemini-api`, `opencode` | [Sizes](#sizes) |
| `aspect_ratio` | `nano-gpt` (some models), `gemini-api` | [Sizes](#sizes) |
| `aspect` | `opencode` | [OpenCode aspect and resolution](#opencode-aspect-and-resolution) |
| `background` | `codex`, `openai-api`, `nano-gpt` (some models), `gemini-api` | [Transparent backgrounds](#transparent-backgrounds) |
| `quality` | `codex`, `openai-api`, `nano-gpt` (some models) | [Codex and OpenAI](#codex-and-openai-arguments), [NanoGPT](#nanogpt-inputs) |
| `output_format` | `openai-api`, `gemini-api` | [OpenAI](#openai-output-formats), [Gemini API](#gemini-api-inputs) |
| `mask` (`imageedit` only) | `openai-api`, `gemini-api` | [Inpainting mask](#inpainting-mask) |
| `complexity`, `output_compression`, `frame_count`, `frame_duration_ms`, `svg_model`, `svg_reasoning_effort` | `openai-api` | [Codex and OpenAI](#codex-and-openai-arguments) |
| `seed` | `nano-gpt` (some models) | [NanoGPT](#nanogpt-inputs) |
| `thinking_level`, `grounding` | `gemini-api` | [Gemini API](#gemini-api-inputs) |
| `task` (`imageedit` only) | `gemini-api` | [Gemini API upscaling](#gemini-api-upscaling) |

An image tool rejects an argument that it doesn't define, before permission is requested, and lists the arguments it accepts. There is no image-count argument, so `n` is rejected too. An `images` argument passed to `imagegen`, even an empty or `null` one, fails with a message that points to `imageedit`.

## Model discovery

Use `imagegen_models` to compare models without generating an image:

| Arguments | Result |
| --- | --- |
| `{}` with several providers | Current [connection metadata](backends.md), the requested Codex default, the local NanoGPT catalog and the local Gemini API model where permitted. No credential resolution or live lists. |
| `{ all: true }` alone | Index of all permitted providers. Includes live OpenAI image IDs when a dedicated key is configured and OpenCode's enabled image models when the host APIs exist. Each live lookup requires its own [permission](permissions.md#skills-and-model-information). |
| `{ provider }`, or `{}` with one provider | One provider's lookup. Codex, NanoGPT and the Gemini API answer locally. OpenAI and OpenCode read live lists. |
| `{ provider, model }` | For a matching image ID, the supported tool inputs and examples. |

Each provider accepts its own filters:

| Provider | Filters |
| --- | --- |
| `codex` | None. It has no authoritative model list, so pass only `provider`. |
| `openai-api` | `query` or an exact `model`, not both. See [OpenAI model discovery](backends.md#model-discovery). |
| `nano-gpt` | `operation` (`generate` or `edit`), `family` and `query`, which can be combined. Or an exact `model`, alone or with `operation`. |
| `gemini-api` | An optional `model`, `gemini-nano-banana-3`. |
| `opencode` | `query` or an exact `model`, not both. Pass the base `providerID/modelID` without a variant. |

A `query` matches when all its words appear in the searched text.

### Model discovery results

Direct calls return text. In Code Mode the result is an object with `providers` and a `next` hint. Each entry in `providers` gives the plugin `provider`, `summary`, `status`, `source`, `guidance`, `models` and any `defaultModel`.

- **`operations`** lists `generate`, `edit` or both for each model `id`. For OpenAI, it describes the plugin's routes for image-family IDs, because the API lists visibility only. Other OpenAI IDs found with `query` or `model` have an empty `operations` list.
- **`variants`** appears on OpenCode models, and **`controls`** on NanoGPT and Gemini API models.
- **`source`** is `local` for information inside the plugin and `live` for a provider's answer. The overview marks live lists `unchecked`. In the full index, a missing connection or host API can leave a list `skipped`, and a failed read shows `failed`. Neither means that the provider has no models.
- **`details`** appears for an exact model, and for Codex. Each entry names the `tool` and includes `required`, `properties` and an `example` argument object. Fields outside `required` are optional. Read the field descriptions and any `notes` for combinations, defaults and file limits. They describe what the plugin accepts; the service determines which requests succeed.
- **`svgAuthor`** appears on live OpenAI results; see [SVG author](#svg-author).

No lookup retries. A permission denial or cancellation stops the call. The index text shows up to 50 entries per provider and reports how many it leaves out. To see the rest, filter the structured list in Code Mode or narrow a provider lookup with `query`.

This Code Mode example finds edit candidates and keeps their provider and connection status visible:

```js
const { providers } = await tools.image.imagegen_models({ all: true })
return providers.map(({ provider, status, source, models }) => ({
  provider, status, source,
  edits: models.filter(m => m.operations.includes("edit")).map(m => m.id)
}))
```

This one checks the controls for one NanoGPT model:

```js
const { providers } = await tools.image.imagegen_models({
  provider: "nano-gpt", model: "nano-banana-pro", operation: "generate"
})
return providers[0].details
```

To request an image with that model, use these arguments with `image_imagegen` or `tools.image.imagegen`:

```json
{ "provider": "nano-gpt", "model": "nano-banana-pro", "prompt": "A fox in a teal raincoat", "out": "fox.png" }
```

## Built-in image generation

OpenCode 2.6.6 has its own experimental `generate_image` tool, which appears while a connected provider has an image model. It and this plugin's tools behave differently:

| | OpenCode `generate_image` | This plugin's `imagegen` and `imageedit` |
| --- | --- | --- |
| Completion | Runs in the background and notifies the session with the saved path later | The call waits until every returned image is saved, then returns the paths |
| Existing file at the save path | Can be overwritten | Never overwritten: the plugin uses a `-vN` suffix instead |
| Providers | Image models of connected providers | Codex, the OpenAI Images API, NanoGPT, the Gemini API, or connected providers through the `opencode` provider |
| Permission | `generate_image` on the model reference | The tool name on the provider ID; the `opencode` provider also needs `generate_image` |

Use the plugin's tools when the agent must inspect or edit the result in the same turn, or when an existing file must stay intact. The `opencode` provider's [permission rules](permissions.md#opencode-provider-and-generate_image) cover the shared `generate_image` permission.

## Moving reference edits to imageedit

Earlier releases ran Codex and OpenAI Images API reference edits through `imagegen` with an `images` argument, such as:

```json
{ "prompt": "Make the sky stormy", "out": "storm.png", "size": "1672x941", "images": ["scene.png"] }
```

That `imagegen` call now fails before permission is requested. Send these arguments to `imageedit` and add the provider, for example `"provider": "codex"`.

There is no alias. A permission configuration that allows only `imagegen` also needs `imageedit`; see [permissions](permissions.md).

## Codex and OpenAI arguments

Both tools take these arguments in addition to the [shared ones](#arguments-by-provider):

| Argument | Provider | Behavior |
| --- | --- | --- |
| `size` | Both | Required. A [Codex preset](#codex-presets) or an [OpenAI pixel size](#openai-pixel-sizes). |
| `background` | Both | Optional `opaque` or `transparent`. See [transparent backgrounds](#transparent-backgrounds). |
| `model` | Both | Optional nonempty string, sent unchanged. Defaults to `gpt-image-2` on Codex and `gpt-image-2.6-sunburst` on OpenAI. The model that [Codex](backends.md#codex) applies is unverified. |
| `quality` | Both | Optional nonempty string, sent unchanged. Defaults to `auto`. OpenAI also documents `low`, `medium` and `high`, plus `xhigh` and `max` for GPT Image 2.5 and 2.6 Sunburst and Flare. The quality that Codex applies is unverified. |
| `output_format` | OpenAI | Optional `png` (default), `jpeg`, `webp`, `gif` or `svg`. See [OpenAI output formats](#openai-output-formats). |
| `output_compression` | OpenAI | Optional whole number from 0 to 100. Requires `output_format` `jpeg` or `webp`. The API defaults to 100. |
| `complexity` | OpenAI | Optional `low`, `medium` or `high`. Sets how much the model plans before it renders, separately from `quality`. Requires model `gpt-image-2.6-sunburst` (the default) or `gpt-image-2.6-flare`. The API defaults to `high`. |
| `frame_count` | OpenAI | Optional whole number from 2 to 16. Requires `output_format: "gif"`. |
| `frame_duration_ms` | OpenAI | Optional whole number from 20 to 2000. Requires `output_format: "gif"`. |
| `svg_model` | OpenAI | Optional SVG author model, sent as `svg.model`. Requires `output_format: "svg"`. See [SVG author](#svg-author). |
| `svg_reasoning_effort` | OpenAI | Optional `none`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`, sent as `svg.reasoning.effort`. Requires `output_format: "svg"` and `svg_model`. |

OpenAI's `imageedit` also takes an optional [`mask`](#inpainting-mask).

The plugin sends `output_compression`, `complexity` and the GIF and SVG controls only when they are set. It rejects one that doesn't meet its requirement before permission is requested.

## OpenAI output formats

`imagegen` and `imageedit` take every format and its controls, with the same rules. `imageedit` takes the same still PNG, JPEG or WebP references for every format.

The request carries `output_format`, `png` unless set. PNG, JPEG and WebP requests also carry `stream: false`. GIF and SVG requests send no `stream` field.

### OpenAI GIF output

The API returns a finished animated GIF. References can guide its subject and motion.

- `size` is the size of each frame. `size: "auto"`, which only GIF output accepts, lets the API choose a frame size within the model's limits.
- OpenAI documents 2 to 16 frames and 20 to 2000 ms per frame, with defaults of 9 frames and 200 ms. Its API reference caps the encoded delay far higher, so 2000 ms is this tool's limit rather than a proven provider maximum.
- All frames together must fit the model's limits. When the API rejects a GIF request, reduce `size` or `frame_count`. In a run on 2026-11-05, four 1024x1024 frames were rejected with "No supported sheet fits 4 GIF frames at size '1024x1024'. ... The longest edge must be less than or equal to 3840." and four 768x768 frames succeeded.
- For a loop, prompt one subject with a simple cyclic motion that returns to its first pose, and check the transition from the last frame back to the first. A real 4-frame GIF at 768x768 and 150 ms per frame showed a visible jump at that seam.

### OpenAI SVG output

The API returns a UTF-8 SVG document. It works in two steps: the image model renders a reference image, then an author model writes the vectors. `quality` and `complexity` control the rendered reference image.

References passed to `imageedit` can guide the subject and style. The SVG is new vector artwork, not an exact trace of a reference.

### SVG author

A project with SVG author selection enabled must name the author in `svg_model`. Other projects must omit it, and the plugin then sends no `svg` object. Which case applies to a key is only known from the API's answer: a project that requires an author answers a request without `svg_model` with 400 "SVG generation requires 'svg.model'."

The author's tokens are billed at the author model's rate, separately from the reference image. Which `svg_reasoning_effort` levels an author accepts depends on the author model. When the argument is omitted, the author's default applies.

`imagegen_models({ provider: "openai-api" })` reports `svgAuthor` in its structured output and its text, on every lookup and in the `{ all: true }` index:

- The plugin looks in the key's whole model list, before any filter, for these exact IDs in order: `gpt-6.2-sol`, `gpt-6.1-sol`, `gpt-6.1-terra`.
- `recommended` is the first of those that the key lists, and `alternatives` lists the rest in order.
- `guidance` says when to set `svg_model`: when the operator names an author, or when the project is known to have author selection enabled. The operator's author comes first. When the operator leaves the choice to the agent, the agent uses `recommended`.
- When none of the three is listed, `recommended` is `null` and the agent asks the operator for an author ID.

A listed ID is not proof that the key can author SVG with it. The plugin never runs the lookup automatically and never chooses an author itself.

When OpenAI rejects an SVG request because of the author or the reasoning effort, the error adds advice after the status and the key-redacted body:

| Rejected | Advice |
| --- | --- |
| Author, without `svg_model` | Set it from `svgAuthor.recommended` or the operator's choice. |
| Author, with `svg_model` | Omit it when the project has no author selection, or choose another author. The advice does not repeat the rejected ID. |
| Reasoning effort | Omit or change `svg_reasoning_effort`. |

The plugin finds the rejected field as follows:

1. An error `param` that starts with `svg.reasoning` means the reasoning effort. Any other `param` that starts with `svg.` means the author.
2. A `param` that names a field outside `svg` gets no SVG advice.
3. When `param` is `svg` or missing, the error text decides: `svg.reasoning` means the reasoning effort, and `svg.model` means the author.
4. With neither name in the text, a `param` of `svg` means the author, and a missing `param` gets no advice.

## Sizes

The result reports the saved file's measured dimensions. A size is a request on every provider, so check the result when exact dimensions matter. The plugin doesn't resize, crop or pad it.

### Codex presets

| `size` | Aspect ratio |
| --- | --- |
| `1254x1254` | 1:1 |
| `1536x1024` | 3:2 |
| `1024x1536` | 2:3 |
| `1448x1086` | 4:3 |
| `1086x1448` | 3:4 |
| `1672x941` | 16:9 |
| `941x1672` | 9:16 |

The plugin requests the size in the prompt, with a sentence that names the chosen dimensions and aspect ratio. The request's API `size` field remains `auto`.

Recorded Codex outputs usually matched these presets, with some edges one pixel off. In a direct-request study, asking for 2048x2048 in prose still returned 1254x1254.

### OpenAI pixel sizes

Use native `WIDTHxHEIGHT`, for example `1536x864`. Both dimensions must be positive multiples of 16 with an aspect ratio between 1:3 and 3:1. The plugin sends the value unchanged, and the API enforces model-specific pixel and edge limits. An API rejection is reported rather than rounded or retried.

The provider's documented guidance marks sizes above 2560x1440 as experimental and gives 3840x2160 as the maximum. Larger sizes cost more.

### NanoGPT sizes

NanoGPT takes `resolution` and, where the model lists it, `aspect_ratio`. Both are optional and model-specific. Use `imagegen_models` to get the accepted values before calling a model.

### Gemini API sizes

- **`resolution`** is a tier, `1K` (the API's default), `2K`, `4K` or `8K`, or a custom `WIDTHxHEIGHT` in pixels, sent unchanged.
- **A custom size** has one to five digits per number, without leading zeros, and an aspect ratio between 1:8 and 8:1. It already sets the shape, so it can't be combined with `aspect_ratio`. Google documents a total area of roughly 512x512 to 2048x2048 for custom sizes; the plugin leaves that check to the API. A direct API request for `1536x864` returned exactly 1536x864.
- **`aspect_ratio`** is `1:1`, `1:4`, `1:8`, `2:3`, `3:2`, `3:4`, `4:1`, `4:3`, `4:5`, `5:4`, `8:1`, `9:16`, `16:9` or `21:9`. When it is unset, the model picks the shape, which varies between calls. Set it when the shape matters.
- **`size`** is refused with a hint to use `resolution` and `aspect_ratio`.

[Gemini API size limits](#gemini-api-size-limits) lists where the plugin refuses `4K` and `8K`.

### OpenCode aspect and resolution

- **`aspect`** is an optional `WIDTH:HEIGHT` ratio of positive numbers, such as `16:9`.
- **`resolution`** is an optional string, such as `1K`, `2K` or `4K`.
- **`size`** is refused with a hint to use `aspect` and `resolution`.

The plugin passes both values to the model's provider and omits them when unset. The measured pixel dimensions are the only verified size.

## Reference images

Name each reference's role in the prompt, for example: "Image 1: character design. Image 2: setting and colour palette." References are sent in the order given, and their contents are uploaded to the provider.

An edit generates a new image guided by the prompt and references. It doesn't guarantee unchanged pixels outside the requested area. Use local image editing or compositing when a region must remain identical.

| Provider | Count | File rules |
| --- | --- | --- |
| Codex | 1 to 5 | Any file detected as an image. The plugin applies no type or size rule of its own beyond the URL download limit; the endpoint decides what it accepts. |
| OpenAI Images API | 1 to 16 | PNG, JPEG or WebP. Each encoded data URL is at most 20,971,520 characters. |
| NanoGPT | 1 to the [model's limit](backends.md#generation-and-editing-models) | PNG, JPEG or WebP. Each file is at most 31,457,280 bytes, or 10,485,760 bytes for Seedream and Qwen Image 3 Pro. |
| Gemini API | 1 to 14 | PNG, JPEG or WebP. Each encoded data URL is at most 20,971,520 characters. |
| OpenCode | 1 to 16 | PNG, JPEG, WebP or GIF, each at most 20 MiB. |

An SVG can't be a reference on any provider, because the plugin doesn't detect it as an image. Codex sends a GIF reference; whether its edits endpoint accepts one hasn't been established.

### Reference URLs

An `images` or `mask` entry can be an `https://` URL instead of a local path. An agent that passes URLs needs the host's `webfetch` permission; see [permissions](permissions.md#reference-urls).

- **Refused before any request:** every scheme other than `https`, including `http:`, `file:` and `data:`; URLs with embedded credentials; `localhost` and `.localhost` hosts; and IP-address hosts. An entry such as `C:\image.png` or `C:image.png` stays a local Windows path. Whether a public hostname resolves to a private address isn't checked.
- **Permission and redirects:** the plugin follows at most three redirects itself. It validates each hop, the first URL and every redirect target, and asks for `webfetch` permission on it before fetching it. Permission is asked for one URL at a time.
- **Download:** requests carry no credentials or authorization headers. All hops of one reference share a 30-second network budget, which excludes time spent waiting for a permission answer. Up to four references load at once, and the first failure cancels the others.
- **Size:** a download stops at the smallest of the provider's file limit, the largest file whose data URL fits the provider's limit, and 20 MiB. NanoGPT's 31,457,280-byte route limit therefore applies to local files only.
- **Checks and messages:** downloaded bytes get the same type and size checks as local files. Error messages name a URL by its origin and path, without the query or fragment, where signed URLs carry their tokens.

### Inpainting mask

On the OpenAI Images API and the Gemini API, `imageedit` takes an optional `mask`: a PNG, by local path or HTTPS URL, applied to `images[0]`. The two providers mark the area to edit in opposite ways, so a mask made for one doesn't work on the other:

| Provider | Area to edit | Area to keep | Mask file |
| --- | --- | --- | --- |
| OpenAI Images API | Fully transparent pixels (alpha 0) | Opaque pixels | PNG that declares alpha: a grayscale-alpha or RGBA colour type, or a `tRNS` chunk |
| Gemini API | White pixels (value above 127) | Black pixels | PNG with no transparent or semi-transparent pixel and no `tRNS` chunk |

The plugin checks these rules before any request:

- The mask file matches the provider's rule in the table.
- The mask's encoded data URL is at most 20,971,520 characters.
- The mask's pixel dimensions equal those of `images[0]` after EXIF orientation. Orientations 5 to 8 swap the first image's width and height.
- On the Gemini API, the mask's alpha can be measured. An interlaced PNG with an alpha channel is refused, for example. A grayscale or RGB PNG without alpha passes.

Each provider adds its own conditions:

- **OpenAI Images API:** a mask works with every output format except GIF. GPT Image masking is guided by the prompt rather than locked to the mask's pixels, so areas outside the mask can still change.
- **Gemini API:** the API requires at least one white pixel and an opaque `images[0]` between 512x512 and the 2K budget. The output keeps the size of `images[0]`, so the plugin refuses the settings listed under [refused combinations](#gemini-api-refused-combinations).

Compare the result with the original on either provider. [Gemini API live coverage](backends.md#gemini-api-live-coverage) records how much changed outside the mask in a few edits.

## Transparent backgrounds

For a raster cut-out, set `background: "transparent"` where the provider has the argument. Asking for transparency in prose doesn't set it. Prompt for one subject, complete edges and room around it.

| Provider and output | `background` values | When omitted |
| --- | --- | --- |
| Codex | `opaque`, `transparent` | The plugin sends `opaque`. |
| OpenAI, PNG or WebP | `opaque`, `transparent` | The plugin sends `opaque`. |
| OpenAI, JPEG | `opaque` | The plugin sends `opaque`. |
| OpenAI, GIF or SVG | `opaque` | Nothing is sent. |
| NanoGPT, GPT Image 2.5 Flare | `auto`, `opaque`, `transparent` | Nothing is sent. |
| NanoGPT, other families | Argument refused | Request transparency in the prompt. |
| Gemini API | `auto`, `opaque`, `transparent` | Nothing is sent, and the model decides. |
| OpenCode | No such argument | Request transparency in the prompt. |

On the Gemini API, `transparent` refuses `output_format` `jpeg` and `svg`, and an upscale refuses `background` altogether. With `output_format` unset, a transparent result comes back as PNG. In direct API requests, cut-out prompts with PNG output and no `background` returned transparent pixels.

Transparency requested only in the prompt is uncertain and varies by model. See the [observed NanoGPT outcomes](backends.md#nanogpt-live-workflow-coverage).

### Clear SVG backgrounds

No provider has a transparent setting for SVG output. Omit `background` and ask in the prompt for no background rectangle or canvas fill, in every call including edits and corrections. When a reference has a transparent background, say to keep it unless the operator wants a background.

The plugin doesn't render SVG, so it can't tell whether a saved SVG paints a background. Every saved SVG's result says that its background transparency is not verified, whatever the provider reports. A `Provider reported: background transparent` note repeats the API response; the saved document can still contain a background rectangle.

### Alpha reports

The plugin doesn't modify alpha. For a saved PNG or WebP, the result reports the shares of transparent, semi-transparent and fully opaque pixels when the plugin can measure them.

- **PNG:** when the alpha can't be measured, the result says so and gives the reason. Examples are `tRNS` transparency, an interlaced file, and more than 64 MiB of decoded pixel data, which an 8-bit RGBA file reaches at 4096x4096.
- **WebP:** the plugin decodes the file in memory with the image codec in OpenCode's Bun runtime. It can't measure an animated or damaged file, one of 4096x4096 pixels or more, or any file with alpha support on another runtime. The result then reports only the alpha flag in the WebP header and says that the pixels weren't measured. A simple lossy file has no alpha channel.
- **Fully opaque** means exactly the maximum alpha value. A pixel one step below it, such as alpha 254 in an 8-bit PNG, counts as semi-transparent, so a subject that looks solid can report 0% fully opaque.

When a call sets `background: "transparent"` and the saved PNG or WebP is confirmed opaque, the result includes a warning that the file has no transparent pixels. Confirmed opaque means that the file has no alpha channel or measures 100% fully opaque. A file whose alpha wasn't measured gets no warning.

No warning doesn't prove a clean cut-out: a patch of background left around the subject still leaves other pixels transparent. Check the image on light and dark backgrounds. A filename, RGBA channel or visible checkerboard does not prove transparency.

Recorded Codex transparency includes soft edges and partially transparent subject pixels. In a direct-request study, many subject pixels were at alpha 252-253 rather than 255. Post-process when you need a fully opaque subject or hard matte. The [walkthrough](examples.md#transparency-check) records the example icon's actual alpha behavior.

## Output files

The saved file contains the provider's native bytes, without conversion or resizing. `imagegen` and `imageedit` save these formats:

| Provider | Saved formats |
| --- | --- |
| Codex, NanoGPT and `opencode` | PNG, JPEG or WebP |
| OpenAI Images API | PNG, JPEG, WebP, GIF or SVG |
| Gemini API | PNG, JPEG or SVG |

Any other type, including GIF or SVG from a provider not listed for it, is refused. The plugin detects the format and reads its size before creating a directory or file:

- **PNG, JPEG and WebP:** finite positive pixel dimensions from the image header.
- **GIF:** the header's logical screen size, reported as the frame size. The frame count and the animation itself aren't checked.
- **SVG:** the `viewBox`, or the `width` and `height`, reported as vector units. The document must also pass the [SVG checks](#svg-checks).

Unsupported types and unreadable or invalid sizes fail with a bounded diagnostic that includes the detected type or the SVG refusal reason, never the provider's content. Header inspection doesn't establish that every pixel can be decoded or that the file is free of corruption.

### File names

The extension follows the detected bytes: `.png`, `.jpg`, `.webp`, `.gif` or `.svg`.

- An already matching extension is preserved, including `.jpeg` for JPEG and case variants.
- A mismatching suffix of a format the provider's tools save is replaced. JPEG returned for `scene.png` is saved to `scene.jpg`, and an SVG returned for `logo.png` is saved to `logo.svg`.
- A missing or other suffix gets the actual extension appended. JPEG returned for `scene.asset` is saved to `scene.asset.jpg`. On a provider that saves only PNG, JPEG or WebP, PNG returned for `scene.gif` is saved to `scene.gif.png`.

The plugin never writes into an existing file or follows a symbolic link at the output path:

- If the format-adjusted target exists, it is kept, and the first free `-v2`, `-v3`, up to `-v999` suffix is used before the extension. A link counts as existing, and so does a file that a concurrent call created first. When all suffixes are taken, the call fails.
- If writing fails after the file was created, the plugin tries to remove that file. When the removal also fails, the error names the path, where a partial file may remain.
- Output files are created exclusively, which relies on the file system honouring exclusive creation. A reader can see a partly written file while the write is in progress, and a crash during the write can leave one behind.

### SVG checks

The plugin parses an SVG as strict XML and refuses it before saving when any of these rules fails.

**Document**

- It is well-formed UTF-8 XML with an `svg` root in the SVG namespace, and has no DOCTYPE or processing instruction.
- The root has a valid `viewBox` or a positive `width` and `height`.
- Elements outside the SVG namespace appear only inside `metadata`, and are never XHTML.

**Active and external content**

- There is no script, `foreignObject`, `feImage` or other embedding element, no animation element and no event handler attribute.
- Links and `url()` references stay inside the document, and there is no `xml:base`.

**CSS in style sheets, `style` attributes and presentation attributes** such as `fill`, `mask` and `filter`

- There is no CSS escape (any backslash).
- No `url()` reference holds `/*`, `*/` or a quote after an unquoted target. A same-document ID with those characters is refused too.
- There is no image function that can load a resource from a string or a custom property: `image-set()`, `image()`, `cross-fade()` or `src()`, with or without a vendor prefix.

**CSS in style sheets and `style` attributes**

- There is no at-rule, such as `@import`, `@font-face` or `@keyframes`, except the font imports allowed below.
- There is no `animation` or `transition` property.
- A `<style>` element holds only text and CDATA.

Plain fills, strokes, gradients, filters, same-document `url(#id)` references and quoted font names pass. Other attribute values, such as `aria-label` or `data-*` text, aren't checked as CSS.

#### Embedded images and font imports

Two forms are allowed for every provider, because Gemini's layered SVGs use them. The saved-file description reports how many of each the document has.

**Embedded raster images** in an SVG `<image>` element:

- The element has at least one `href` or `xlink:href`. Each one is exactly `data:image/png;base64,`, `data:image/jpeg;base64,` or `data:image/webp;base64,` followed by padded base64, with no whitespace, percent-encoding or leading space.
- The decoded bytes start with the declared format's signature and have header dimensions of at most 8192 pixels on each side.
- A document embeds at most 64 images and 64 MiB of decoded image data.
- Any other `<image>` reference is refused, including a fragment, an external URL, nested SVG or GIF. `data:` stays refused on every other element and in CSS.

**Google Fonts imports** in a `<style>` element:

- `@import` statements stand at the very start of the style sheet, and each ends with `;`.
- The only target is `https://fonts.googleapis.com/css2`, with an optional query that contains only ASCII letters, digits and `:;@,.+=&%_-`. It is written as lowercase `url(...)`, quoted or not, or as a quoted string.
- A comment, a media, `layer()` or `supports()` condition, an uppercase `@IMPORT`, `@charset` or any rule before an import stops the allowance. The rest of the style sheet is checked as above.
- A browser that opens such a file directly fetches the fonts from Google (`fonts.googleapis.com` and `fonts.gstatic.com`).

These checks match OpenAI's description of its SVG output as static vector content without scripts or external resources, plus the two allowed forms. They refuse documents and don't sanitize them: treat a saved SVG as an untrusted document before embedding it in a web page.

### Several returned images

Each call requests one image. When a provider returns more than one, the plugin checks and saves every image it returns, in order:

- The first image saved successfully gets the requested path, adjusted to its format as described above.
- Each further image gets `-1`, `-2` and so on after the file name's stem, before the extension. For example, a second and third image for `scene.png` are saved as `scene-1.png` and `scene-2.png`, each with the extension of its own detected format.
- The numbers count successful saves only, so a failed image leaves no gap. If the second of three images fails, the third is saved as `scene-1.png`.
- When one of those names is taken, it gets the same `-vN` collision suffix as a single image.

If any returned image fails its checks or can't be saved, the plugin still tries the remaining images, then the call fails. The error lists the paths of the images saved, which are kept, and the error for each failed image by its position in the response, such as `Image 2: ...`.

If the call is cancelled while saving, the plugin stops before the next image, keeps the files already saved and lists them in the error with the cancellation reason. The plugin doesn't retry the request or the save.

### Provider-reported settings and warnings

On Codex, the OpenAI Images API, NanoGPT and `opencode`, the result message can add what the provider's response reports about the request. The plugin copies only a bounded selection:

- **Settings:** `size`, `quality`, `background` and output format, shown as `Provider reported: ...`, and only when the value has a known form, such as `1024x1024`, `high`, `transparent` or `png`. No other field of the response is copied.
- **Warnings:** up to four, each shown as `Provider warning: "..."`. A warning longer than 160 characters, with characters other than letters, digits, spaces and basic punctuation, or with text that looks like a credential or token is replaced by `Provider warning omitted.` Warnings after the fourth are only counted.

A response without images still reports its filtered warnings in the error.

Reported settings are the provider's statement. The plugin measures only the saved file's format, size and, for PNG and WebP where it can, alpha.

Gemini API results include no provider-reported settings. They can include [Google Search grounding](#gemini-api-search-grounding) information.

### Result shape

The tool returns the structured output `{ out, versioned, message }` and `{ out, versioned }` metadata:

- **`out`** is the actual absolute saved path. Use it for reads and as the next `imageedit` call's `images` input, rather than assuming the requested path was used.
- **`versioned`** is true only for a `-vN` collision suffix, not an extension adjustment alone.
- **`message`** is the full report text for every saved file: the actual format and size, any extension adjustment or collision, and warnings. A Code Mode caller receives it alongside the path.
- **`outputs`** is present in the structured output only when more than one image was saved. It lists `{ out, versioned }` for every saved image, starting with the first. The metadata has no `outputs` list.

`out`, `versioned`, the metadata and the preview always describe the first saved image.

Relative `out` and reference paths follow the calling session's directory, which can differ from the directory that loaded the plugin. Absolute paths are accepted, including outside the project; see [file access](permissions.md#file-access). Paths refer to the file system of the OpenCode server process.

## Inline preview

`preview: true` attaches the first saved image to the tool response as an inline image, in direct calls and in Code Mode. It changes how the result is returned, never what is sent to the provider. Leave it `false` for batches.

The image must be a PNG, JPEG or WebP of at most 3,670,016 bytes (3.5 MiB). A larger image, a GIF or an SVG gets no attachment; the message says why and names the saved path. Further images in `outputs` are never attached. The output and metadata stay the same.

## OpenCode inputs

With `provider: "opencode"`, both image tools take a required `model` and optional [`aspect` and `resolution`](#opencode-aspect-and-resolution), in addition to the [shared arguments](#arguments-by-provider).

`model` is `providerID/modelID` or `providerID/modelID#variant`, as listed by `imagegen_models`. A `model` that contains `*`, `?` or a backslash is refused. `imagegen` and `imageedit` need OpenCode's `generate_image` permission on that exact value as well as their own; see [OpenCode provider and generate_image](permissions.md#opencode-provider-and-generate_image).

[OpenCode connected models](backends.md#opencode-connected-models) covers the catalog checks and the host's retries.

## NanoGPT inputs

With `provider: "nano-gpt"`, both image tools take a required exact `model` and the optional controls that the model lists, in addition to the [shared arguments](#arguments-by-provider). The controls are `resolution`, `aspect_ratio`, `quality`, `background` and `seed`. [The model table](backends.md#generation-and-editing-models) shows which family takes which.

- Some IDs work with both tools; the tool selects the operation. `imagegen` accepts text only, and `imageedit` requires references even when the ID contains `text-to-image`. No suffix is synthesized or removed.
- The plugin rejects unsupported controls or values, wrong-operation models, excess references and prompts over a documented limit before contacting NanoGPT.
- There are no arguments to choose an upstream service within NanoGPT, set a count or format, or enable streaming.
- The request asks for PNG where the model's documented controls permit it. Otherwise the output format is left to NanoGPT.
- Omitted controls aren't sent.

An exact-ID lookup with `imagegen_models` returns the model's control values, limits and input schemas. In a direct call for an ID that serves both tools, one JSON object keyed by `imagegen` and `imageedit` holds both schemas. An ID with one operation, or a lookup with `operation`, returns a single schema.

## NanoGPT responses and errors

The plugin accepts one or more `data` items, each with either inline `b64_json` or a download `url`, and saves every item as described under [several returned images](#several-returned-images).

- **Refused responses:** a response with no images, a pending job or a non-JSON body saves nothing, and the error says that generation may already have been charged. The plugin doesn't poll jobs.
- **Invalid items:** an item with both fields or neither counts as a failed image. Valid items in the same response are still saved, and the call fails as a [partial failure](#several-returned-images).
- **HTTP errors:** the error includes the tool, model, status, and the bounded error code and message, with the key removed. HTTP 5xx and transport or read failures disclose possible charges.
- **Network errors:** the error names the stage without exposing runtime messages, codes, causes, signed URLs or download hosts.

A failed download or save doesn't imply that the provider refunded a generation.

A download URL follows these rules:

- It must use HTTPS without embedded credentials. IP literals, `localhost` and `.localhost` names, including trailing-dot variants, are refused. Public hostnames aren't checked for private-address DNS resolution.
- The download carries no API key, follows no redirects, uses the call's cancellation signal and is limited to 64 MiB.
- An uncompressed download must match a valid declared `Content-Length`. A compressed response can have an encoded length different from its decoded body.

## Gemini API inputs

With `provider: "gemini-api"`, the image tools take these arguments in addition to the [shared ones](#arguments-by-provider). An unset argument isn't sent, so the API's default applies.

| Argument | Tools | Behavior |
| --- | --- | --- |
| `model` | Both | Optional. The only value is `gemini-nano-banana-3`, which is also the default. |
| `resolution`, `aspect_ratio` | Both | Optional. See [Gemini API sizes](#gemini-api-sizes). |
| `background` | Both | Optional. See [transparent backgrounds](#transparent-backgrounds). |
| `output_format` | Both | Optional `png`, `jpeg` or `svg`. When unset, the API returns JPEG for opaque images and PNG for transparent ones. Set `png` when every result must be PNG, such as layers that should keep their alpha. |
| `thinking_level` | Both | Optional `minimal`, `medium` or `high`. The API default is `medium`. Thinking tokens can incur charges. |
| `grounding` | Both | Optional `web` or `web_and_image`. See [Gemini API Search grounding](#gemini-api-search-grounding). |
| `mask` | `imageedit` | Optional black-and-white PNG for `images[0]`: white marks the area to edit. See [inpainting mask](#inpainting-mask). |
| `task` | `imageedit` | Optional `upscale`. See [Gemini API upscaling](#gemini-api-upscaling). |

### Gemini API size limits

The API returns every image in one JSON response, and an 8K PNG measured 116 MB, or 155 MB as base64. The plugin therefore limits the largest edits. These are plugin limits, not API limits:

| Call | Largest `resolution` |
| --- | --- |
| `imagegen` | `8K` |
| `imageedit`, raster output without a mask | `4K` |
| `imageedit` with `task: "upscale"` and one reference | `8K` |
| `imageedit` with `task: "upscale"` and two to four references | `4K` |
| `imageedit` with `task: "upscale"` and five or more references | `2K` |
| `imageedit` with a `mask` | `2K`; custom sizes are refused |
| Either tool with `output_format: "svg"` | `2K`; custom sizes are refused |

### Gemini API upscaling

`imageedit` with `task: "upscale"` enlarges every reference to the `resolution` tier and returns one image per reference, in reference order. The results are saved as `out`, `out-1` and so on (see [several returned images](#several-returned-images)).

- `resolution` is required and must be `2K`, `4K` or `8K`, within the [size limits](#gemini-api-size-limits).
- `prompt` must be `""`. The API rejects text with upscaling.
- The API needs a reference at the 2K tier or larger for `8K`. Upscale a smaller image to `2K` first, then upscale that result to `8K`.

### Gemini API SVG layering

`output_format: "svg"` asks the API for layered vector artwork. The response holds an SVG followed by a flattened PNG preview, and the plugin saves both: the SVG at `out`, such as `logo.svg`, and the preview as `logo-1.png`.

In direct API requests, SVG layering behaved differently with and without a reference:

- From a text prompt alone, the SVG embedded raster layers as PNG or JPEG data URLs in `<image>` elements, and one SVG imported Google Fonts style sheets. The plugin saves an SVG with these [allowed forms](#embedded-images-and-font-imports).
- With a reference image passed to `imageedit`, the SVG was pure vector. Use this route when you need a pure vector SVG.

When an SVG fails the [SVG checks](#svg-checks), the plugin still saves the PNG preview, which then takes the requested path with a `.png` extension. The call fails, and the error lists the saved preview and the SVG's error as `Image 1: ...`.

### Gemini API layers, cut-outs and maps

Layer decomposition, object segmentation, dense maps and image-to-SVG vectorization are prompt-driven `imageedit` calls without extra arguments. Several of them return more than one image; counts depend on the image and prompt.

- **Layer decomposition:** ask for the background and each foreground object as separate layers, and ask to keep every object at its original size and position. Leave `background` unset or `auto`, and set `output_format: "png"` so every layer stays PNG. Layer 0 is the opaque, inpainted background. When a decomposition call sets `background: "transparent"`, the warning that layer 0 has no transparent pixels is expected. Stack the layers in order and compare them with the reference, because objects can come back resized or moved.
- **Object segmentation:** ask for each distinct object as a separate cut-out, with `background: "transparent"`.
- **Dense maps:** name the map, such as depth, normals or instances, and its encoding in the prompt.
- **Vectorization:** pass the image as a reference with `output_format: "svg"`; see [Gemini API SVG layering](#gemini-api-svg-layering).

In direct API requests, one decomposition returned five PNG layers and one segmentation returned four PNG cut-outs. [Gemini API live coverage](backends.md#gemini-api-live-coverage) records how layers lined up with and without the size and position request.

### Gemini API Search grounding

`grounding` adds Google Search to the request as a tool. The model decides whether to search.

| Value | Request |
| --- | --- |
| `web` | `tools: [{ googleSearch: {} }]` |
| `web_and_image` | `tools: [{ googleSearch: { searchTypes: { webSearch: {}, imageSearch: {} } } }]` |

Image search can't search for people. A grounded call can bill Google Search requests on top of the image.

**Saved Search Suggestions.** When the response carries Search Suggestions (`groundingMetadata.searchEntryPoint.renderedContent`), the plugin saves that HTML unmodified as UTF-8 beside the first saved image:

- The file is named after the image with `.search.html`: `poster.png` gets `poster.search.html`, and a versioned `poster-v2.png` gets `poster-v2.search.html`.
- An existing file is never overwritten; the name gets a `-vN` suffix before `.search.html` instead.
- The file is saved only after at least one image was saved, also when the call was cancelled after that.
- `outputs` doesn't list the file, because it is not an image.
- Suggestions larger than 64 KiB are refused. When they are too large or can't be written, the images stay saved and the call fails with their paths and a `Search Suggestions: ...` error.

**Result message.**

- The message names the file and says: "Show these Google Search Suggestions to the user together with the image, unmodified (Gemini API Terms)." This also applies with `preview: true`.
- It lists up to five web sources, each by title and its `vertexaisearch.cloud.google.com/grounding-api-redirect/` link. A title or link in another form is left out, not shortened. The message counts the web sources it doesn't show and the image-search sources.
- It doesn't repeat the search queries, which the Search Suggestions already show.
- When a grounded call returns no Search Suggestions, the message says so and no `.search.html` file is saved.

In direct API requests, a prompt about a recent box-office result searched and returned about 4,700 characters of Search Suggestions and three web sources, while "A red apple on a wooden table." returned no grounding data.

### Gemini API refused combinations

The plugin refuses these combinations during argument validation, before permission is requested or anything is sent. The [size limits](#gemini-api-size-limits) also apply.

| Setting | Refused with |
| --- | --- |
| Custom `resolution` (`WIDTHxHEIGHT`) | `aspect_ratio` |
| `background: "transparent"` | `output_format: "jpeg"` or `"svg"` |
| `output_format: "svg"` | `background: "transparent"`; `mask`; `task: "upscale"`; `grounding` |
| `grounding` | `output_format: "svg"`; `task: "upscale"`. Google documents both as incompatible. |
| `mask` | `task: "upscale"`; `output_format: "svg"`; `aspect_ratio` |
| `task: "upscale"` | Missing `resolution`, `1K` or a custom `resolution`; `aspect_ratio`; `mask`; `output_format: "svg"`; any `background`; `thinking_level`; `grounding`; a nonempty `prompt` |
| Any call other than `task: "upscale"` | An empty `prompt` |

## Gemini API responses and errors

The plugin reads the first candidate's parts in order. It skips thought parts and parts without image data, such as text, and saves every image part as described under [several returned images](#several-returned-images). It doesn't filter by type, so an image of a type the provider doesn't save fails its save check.

A single-image save failure normally omits the image position. A grounding report or an abnormal finish can produce an indexed error even for one image.

- **No image:** when the API blocks the prompt or returns no image, the error starts with `Gemini API returned no image`. It names each reported block or finish reason that has a recognized form, such as `IMAGE_SAFETY`, `IMAGE_PROHIBITED_CONTENT`, `NO_IMAGE` or `SAFETY`, and otherwise reports `an unrecognized blockReason` or `an unrecognized finishReason`. It adds the finish message, cut to 300 characters, when there is one. Nothing is saved.
- **Images with an abnormal finish:** when the response holds images but finished for a reason other than `STOP`, the valid images are saved and kept, and the call fails with the finish reason as an extra indexed error.
- **HTTP errors:** the error starts with `Gemini API request failed (HTTP <status>` and adds, when available, the status name and up to 500 characters of message text, with the key removed. When the error body isn't JSON, the error includes its text under the same limits.
- **Key and quota errors:** for an invalid key, which the API reports as HTTP 400 with the reason `API_KEY_INVALID`, and for HTTP 401 and 403, the error says not to retry because the operator needs to check the Gemini API key. For HTTP 429, it says not to retry because the quota or rate limit needs the operator.
- **Unusable success response:** when an HTTP success response isn't valid JSON, the error says the response is unusable and doesn't quote the body.

Once the request has been sent, a failure to read or save the result says that Google may already have billed the generation.

## Validation, permissions and cancellation

An image call runs these steps in order, and a failure stops it before the next one:

1. Validate the arguments.
2. Ask for permission on the invoked tool's name.
3. Read the credential.
4. On the `opencode` provider, check the model in the host's catalog, then ask for `generate_image` on the exact model reference.
5. For `imageedit`, read the references and any mask. Each reference URL asks for `webfetch` permission before its download.
6. Send the request, then save the result.

Invalid arguments, credentials, reference files and masks therefore fail before the quota-consuming request.

The `imagegen_models` lookups of the OpenAI Images API and the `opencode` provider validate arguments, ask permission, read the credential, then send one model-list request. They use no session directory or files.

Stopping a call forwards cancellation to the provider request and to reference downloads. A result arriving after cancellation isn't saved or returned. [Several returned images](#several-returned-images) covers cancellation while saving.

Image calls and individual lookups propagate failures. The full model index reports failed live reads separately. The plugin never retries or selects another provider or model. On the `opencode` provider, OpenCode's own image generation can retry eligible provider errors; see [OpenCode connected models](backends.md#opencode-connected-models).

Provider access, account quota, balance, key scope and model availability are enforced by the selected service, not probed at startup. Check a returned error before deciding whether to correct an input or ask the operator for a decision.
