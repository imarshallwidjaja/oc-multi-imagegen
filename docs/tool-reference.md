# Tool reference

[README](../README.md) · [Examples](examples.md) · [Providers](backends.md) · [Permissions](permissions.md)

The plugin registers three shared tools:

- `imagegen` creates a new image from a text prompt. It takes no reference images.
- `imageedit` changes, restyles or combines existing images. It requires a nonempty `images` list of local paths or HTTPS URLs.
- `imagegen_models` checks connections or reports provider-specific models and controls.

Pass `provider` (`codex`, `openai-api`, `nano-gpt` or `opencode`) on every image call unless [configuration](backends.md#configuration) permits exactly one. Even if only one connection is active, the plugin requires a choice when several providers are permitted. Each image result reports its actual `out` path. Pass that path to the next `imageedit` call.

Each image tool rejects an argument it doesn't define before permission is requested, rather than dropping it. An `images` argument passed to `imagegen`, even an empty or `null` one, fails with a message that points to `imageedit`, so a call that names references never generates an image without them.

Every image tool also takes an optional `preview` boolean; see [inline preview](#inline-preview).

## Tool paths

The paths stay the same for every provider:

| Code Mode inside `execute` | Direct tool when `execute` is denied |
| --- | --- |
| `tools.image.imagegen_models` | `image_imagegen_models` |
| `tools.image.imagegen` | `image_imagegen` |
| `tools.image.imageedit` | `image_imageedit` |

## Model discovery

Use `imagegen_models` to compare models without generating an image:

| Arguments | Result |
| --- | --- |
| `{}` with several providers | Current [connection metadata](backends.md), the requested Codex default and the local NanoGPT catalog where permitted. No credential resolution or live lists. |
| `{ all: true }` alone | Index of all permitted providers. Includes live OpenAI image IDs when a dedicated key is configured and OpenCode's enabled image models when the host APIs exist. Each live lookup requires its own [permission](permissions.md#skills-and-model-information). |
| `{ provider }` or `{}` with one provider | One provider's lookup. Codex and NanoGPT answer locally. OpenAI and OpenCode read live lists. |
| `{ provider, model }` | For a matching image ID, the supported tool inputs and examples. Use the base `providerID/modelID` for OpenCode. For Codex pass only `provider: "codex"` because it has no authoritative model list. |

Direct calls return text. In Code Mode the result is an object with `providers` and a `next` hint. Each entry gives the plugin `provider`, `summary`, `status`, `source`, `guidance`, `models` and any `defaultModel`. The index groups operations by model `id`. OpenAI lists visibility only: `operations` describes the plugin's routes for image-family IDs. Other IDs found with `query` or `model` have an empty `operations` list. Check `variants` on OpenCode models and `controls` on NanoGPT models.

`source` distinguishes `local` information from a `live` response. The overview marks live lists `unchecked`. In the full index a missing connection or host API can leave a list `skipped`; a failed read shows `failed`. Neither means the provider has no models. No lookup retries. Permission denial or cancellation stops the call. The index text shows up to 50 entries per provider and reports omissions. Filter the full structured list in Code Mode or narrow a provider lookup with `query`.

For example, find edit candidates and keep their provider and connection status visible:

```js
const { providers } = await tools.image.imagegen_models({ all: true })
return providers.map(({ provider, status, source, models }) => ({
  provider, status, source,
  edits: models.filter(m => m.operations.includes("edit")).map(m => m.id)
}))
```

For example, check the controls for one NanoGPT model:

```js
const { providers } = await tools.image.imagegen_models({
  provider: "nano-gpt", model: "nano-banana-pro", operation: "generate"
})
return providers[0].details
```

Each `details` entry names the `tool` and includes `required`, `properties` and an `example` argument object. Fields outside `required` are optional. Read field descriptions and any `notes` for combinations, defaults and file limits before adapting an example. These describe what the plugin accepts. The service determines which requests succeed.

To request an image with that model, use the following arguments with `image_imagegen` or `tools.image.imagegen`:

```json
{ "provider": "nano-gpt", "model": "nano-banana-pro", "prompt": "A fox in a teal raincoat", "out": "fox.png" }
```

The permission actions and resources don't change with the path; see [permissions](permissions.md#rules).

## Built-in image generation

OpenCode 2.6.6 has its own experimental `generate_image` tool, which appears while a connected provider has an image model. It and this plugin's tools behave differently:

| | OpenCode `generate_image` | This plugin's `imagegen` and `imageedit` |
| --- | --- | --- |
| Completion | Runs in the background and notifies the session with the saved path later | The call waits until every returned image is saved, then returns the paths |
| Existing file at the save path | Can be overwritten | Never overwritten: the plugin uses a `-vN` suffix instead |
| Providers | Image models of connected providers | Codex, the OpenAI Images API, NanoGPT, or connected providers through the `opencode` provider |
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

| Argument | Tools | Behavior |
| --- | --- | --- |
| `prompt` | Both | For `imagegen`, a description of the new image. For `imageedit`, the change to make, with each reference's role. |
| `out` | Both | Destination path, relative to the calling session's project directory unless absolute. |
| `size` | Both | Required. A Codex preset or native OpenAI `WIDTHxHEIGHT`, as described below. OpenAI GIF output also takes `auto`. |
| `images` | `imageedit` | Required references: local paths, resolved like `out`, or [HTTPS URLs](#reference-urls). One to five on Codex, one to 16 on the OpenAI Images API. |
| `mask` | `imageedit`, OpenAI Images API only | Optional PNG [inpainting mask](#inpainting-mask) for `images[0]`. `imagegen` refuses it, and GIF output can't use it. |
| `background` | Both | Optional `opaque` or `transparent`; defaults to `opaque`. On the OpenAI Images API, `transparent` needs PNG or WebP output. |
| `model`, `quality` | Both | Optional strings passed through. [Provider defaults and confidence](backends.md#codex) differ. OpenAI documents quality `auto` (the default), `low`, `medium` and `high`, plus `xhigh` and `max` for GPT Image 2.5 and 2.6 Sunburst and Flare. |
| `output_format` | Both, OpenAI Images API only | `png` (default), `jpeg`, `webp`, `gif` or `svg`. See [OpenAI output formats](#openai-output-formats). |
| `frame_count`, `frame_duration_ms` | Both, OpenAI Images API only | With `output_format: "gif"`. |
| `svg_model`, `svg_reasoning_effort` | Both, OpenAI Images API only | With `output_format: "svg"`; `svg_reasoning_effort` also needs `svg_model`. See [SVG author](#svg-author). |
| `complexity` | Both, OpenAI Images API only | Optional `low`, `medium` or `high`. Accepted only with model `gpt-image-2.6-sunburst` (the default) or `gpt-image-2.6-flare`, and sent only when set. |
| `output_compression` | Both, OpenAI Images API only | Optional whole number from 0 to 100. Accepted only with `output_format` `jpeg` or `webp`, and sent only when set. |
| `preview` | Both | Optional boolean, defaults to `false`. See [inline preview](#inline-preview). |

There is no image-count argument, and Codex has no output-format argument. Each call asks for one image and saves every valid image the provider returns as a native file: PNG, JPEG or WebP, or from the OpenAI Images API also GIF or SVG (see [output files](#output-files)). Unknown arguments, including `n`, are rejected with the list the tool accepts. A `complexity` with another model, or an `output_compression` with another format, is rejected before permission is requested.

## OpenAI output formats

`output_format` is sent on every OpenAI request, `png` unless set. Both `imagegen` and `imageedit` take every format and its controls, with the same rules. With PNG, JPEG and WebP the background defaults to `opaque`, `transparent` needs PNG or WebP, and the request carries `stream: false`. GIF and SVG requests send no `stream` field and no background unless one is set, and only `opaque` is accepted for them. Every request asks for one image.

`imageedit` takes the same still PNG, JPEG or WebP references for GIF and SVG output as for rasters. References can guide a GIF's subject and motion or an SVG's subject and style; the SVG is new vector artwork, not an exact trace of a reference. An SVG or GIF file still can't be a reference. A `mask` works with SVG output but not with GIF, and `imageedit` rejects a mask with `output_format: "gif"` before permission is requested.

| Format | Controls | What comes back |
| --- | --- | --- |
| `gif` | `frame_count` (whole number, 2 to 16) and `frame_duration_ms` (whole number, 20 to 2000), each optional and sent only when set. `size` is the size of each frame, or `auto` to let the API choose a frame size within the model's limits. | A finished animated GIF. |
| `svg` | `svg_model`, sent as `svg: { model }` only when set, and `svg_reasoning_effort`, sent as `svg.reasoning.effort` only when set together with `svg_model`. `quality` and `complexity` control the reference image the API renders before the author model draws the vectors. | A UTF-8 SVG document. |

`size: "auto"` is accepted only with GIF output; every other format needs `WIDTHxHEIGHT`. `output_compression` is refused with GIF and SVG.

OpenAI documents 2 to 16 frames and 20 to 2000 ms per frame, with defaults of 9 frames and 200 ms. Its API reference caps the encoded delay far higher, so 2000 ms is this tool's limit rather than a proven provider maximum. All frames together must fit the model's limits: when the API rejects a GIF request, reduce `size` or `frame_count`. In a run on 2026-11-05, four 1024x1024 frames were rejected with "No supported sheet fits 4 GIF frames at size '1024x1024'. ... The longest edge must be less than or equal to 3840." and four 768x768 frames succeeded.

For a loop, prompt one subject with a simple cyclic motion that returns to its first pose, and check the transition from the last frame back to the first. A real 4-frame GIF at 768x768 and 150 ms per frame showed a visible jump at that seam.

### SVG author

The API makes an SVG in two steps: the image model renders a reference image, then an author model writes the vectors. A project with SVG author selection enabled must name the author in `svg_model`; other projects must omit it, and the plugin then sends no `svg` object. Which case applies to a key is only known from the API's answer. A project that requires an author answers a request without `svg_model` with 400 "SVG generation requires 'svg.model'." The author's tokens are billed at the author model's rate, separately from the reference image.

`imagegen_models({ provider: "openai-api" })` reports `svgAuthor` in its structured output and its text, on every lookup and in the `{ all: true }` index. It is chosen from the same `GET /v1/models` list, before any filter, by exact ID in this order: `gpt-6.2-sol`, `gpt-6.1-sol`, `gpt-6.1-terra`. `svgAuthor.recommended` is the first of those the key lists, `alternatives` lists the rest in order, and `guidance` says when to set `svg_model`: when the operator names an author, or when the project is known to have author selection enabled. The operator's author comes first; when the operator leaves the choice to the agent, the agent uses `recommended`. The guidance also states that the author's tokens are billed separately. When none of the three is listed, `recommended` is `null` and the guidance adds that the agent asks the operator for an author ID. A listed ID is not proof that the key can author SVG with it, and the lookup is never run automatically.

`svg_reasoning_effort` takes `none`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. Which levels an author accepts depends on the author model; omitted, the author's default applies.

When OpenAI rejects an SVG request, the plugin reads the rejected field from the error's `param`. A `param` that starts with `svg.reasoning` or `svg.` decides alone, and a `param` naming any other field gets no SVG advice. When `param` is `svg` or missing, the error text decides: text that names `svg.reasoning` means the reasoning effort, and text that names `svg.model` means the author. A bare `svg` param with neither name also means the author. A missing `param` with neither name gets no advice.

The advice follows the status and the bounded, key-redacted body:

- Author rejected without `svg_model`: set it from `svgAuthor.recommended` or the operator's choice.
- Author rejected with `svg_model`: omit it when the project has no author selection, or choose another author. The advice does not repeat the rejected ID.
- Reasoning effort rejected: omit or change `svg_reasoning_effort`.

The plugin never chooses an author itself and never retries.

## OpenAI model discovery

`imagegen_models({ provider: "openai-api" })` accepts either `query` or `model` as an optional filter. Without filters it lists the key's `gpt-image-*` and `chatgpt-image-*` IDs with their creation date, owner and any shutdown date, and marks the default model, which both image tools send when `model` is omitted. `query` searches every ID the key lists with words that must all appear. `model` checks one exact ID. Every answer also reports the [SVG author](#svg-author). [Model discovery](backends.md#model-discovery) covers permission, request and failure behavior.

## Sizes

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

Codex size is requested in the prompt; the request's API `size` field remains `auto`. The plugin adds a sentence naming the chosen dimensions and aspect ratio. It doesn't resize, crop or pad the result.

Recorded Codex outputs usually matched these presets, with some edges one pixel off. In a direct-request study, asking for 2048x2048 in prose still returned 1254x1254. The result message reports actual dimensions, so inspect them when exact sizes matter and resize or crop separately if necessary.

### OpenAI pixel sizes

Use native `WIDTHxHEIGHT`, for example `1536x864`. Both dimensions must be positive multiples of 16 with an aspect ratio between 1:3 and 3:1. The plugin sends the value unchanged. The API enforces model-specific pixel and edge limits.

The provider's documented guidance marks sizes above 2560x1440 as experimental and gives 3840x2160 as the maximum. Larger sizes cost more. An API rejection is reported rather than rounded or retried.

### NanoGPT sizes

NanoGPT takes `resolution` and, where the model lists it, `aspect_ratio`, rather than `size`. These are optional and model-specific. Use `imagegen_models` to get the accepted values before calling a model.

### OpenCode aspect and resolution

The `opencode` provider takes an optional `aspect`, a `WIDTH:HEIGHT` ratio of positive numbers such as `16:9`, and an optional `resolution` such as `1K`, `2K` or `4K`, rather than `size`, which is refused with a hint to use `aspect` and `resolution`. Both are requests passed to the model's provider and are omitted when unset. The result reports the saved file's measured pixel dimensions, which are the only verified size. When the provider reports settings or warnings through OpenCode, the result lists a bounded selection of them separately; see [provider-reported settings and warnings](#provider-reported-settings-and-warnings).

## Reference images

Pass references in `imageedit`'s `images` and name each role in the prompt, for example: "Image 1: character design. Image 2: setting and colour palette." Each entry is a local path or an [HTTPS URL](#reference-urls). References are sent in the order given, and their contents are uploaded to the provider.

`imageedit` posts to the editing endpoint on Codex and the OpenAI Images API, sends an edit-model ID with the references on NanoGPT, and passes the references to the selected model on the `opencode` provider. `imagegen` sends no references.

An edit generates a new image guided by the prompt and references. It doesn't guarantee unchanged pixels outside the requested area. Use local image editing or compositing when a region must remain identical.

| Provider | Reference rules |
| --- | --- |
| Codex | Up to five files detected as images. The plugin applies no type or size rule of its own beyond the URL download limit; the endpoint decides what it accepts. |
| OpenAI API | Up to 16 PNG, JPEG or WebP files. Each encoded data URL must be at most 20,971,520 characters. |
| NanoGPT | PNG, JPEG or WebP files. Counts depend on the model; the route limit is 31,457,280 bytes per file, with Seedream and Qwen Image 3 Pro restricted to 10,485,760 bytes. |
| OpenCode | Up to 16 PNG, JPEG, WebP or GIF files, each at most 20 MiB. |

FLUX's provider additionally documents references of at least 256 pixels per side and at most 16 megapixels, with downscaling above four megapixels. The plugin doesn't check those pixel constraints locally. OpenAI references are sent as `images[].image_url` data URLs; NanoGPT uses `input_references` and doesn't mix legacy image aliases.

### Reference URLs

On every provider, an `images` entry, and the OpenAI `mask`, can be an `https://` URL instead of a local path. An agent that passes URLs needs the host's `webfetch` permission; see [permissions](permissions.md#reference-urls).

- **Refused before any request:** every scheme other than `https`, including `http:`, `file:` and `data:`; URLs with embedded credentials; `localhost` and `.localhost` hosts; and IP-address hosts. An entry such as `C:\image.png` or `C:image.png` stays a local Windows path. Whether a public hostname resolves to a private address isn't checked.
- **Permission and redirects:** the plugin follows at most three redirects itself. It validates each hop, the first URL and every redirect target, and asks for `webfetch` permission on it before fetching it. Permission is asked for one URL at a time.
- **Download:** requests carry no credentials or authorization headers. All hops of one reference share a 30-second network budget, which excludes time spent waiting for a permission answer. Up to four references load at once, and the first failure cancels the others.
- **Size:** a download stops at the smallest of the provider's file limit, the largest file whose data URL fits the provider's limit, and 20 MiB. NanoGPT's 31,457,280-byte route limit therefore applies to local files only.
- **Checks and messages:** downloaded bytes get the same type and size checks as local files. Error messages name a URL by its origin and path, without the query or fragment, where signed URLs carry their tokens.

### Inpainting mask

On the OpenAI Images API, `imageedit` takes an optional `mask`: a PNG, by local path or HTTPS URL, applied to `images[0]`. Fully transparent pixels (alpha 0) mark the area to edit. `imagegen` refuses `mask` and points to `imageedit`.

Before any request, the plugin checks that the mask is a PNG that declares alpha (a grayscale-alpha or RGBA colour type, or a `tRNS` chunk), that its data URL fits OpenAI's 20,971,520-character limit, and that its pixel dimensions equal those of `images[0]` after EXIF orientation. Orientations 5 to 8 swap the first image's width and height. The mask is sent as `mask: { image_url }`.

GPT Image masking is guided by the prompt rather than locked to the mask's pixels, so areas outside the mask can still change.

## Transparent backgrounds

For a raster cut-out on Codex and OpenAI, set `background: "transparent"`. Prompt for one subject, complete edges and room around it; asking for transparency in prose doesn't set the argument.

For raster output, Codex and OpenAI default to `opaque`. OpenAI accepts `transparent` only with PNG or WebP output, so it refuses `transparent` for GIF and SVG; for those it sends `background` only when the call sets it. On NanoGPT, only the supported GPT Image 2.5 Flare pair exposes `background`, with `auto`, `opaque` or `transparent`; no default is injected. For other NanoGPT families, request transparency in the prompt without passing `background`; results vary by model. See the [observed workflow outcomes](backends.md#nanogpt-live-workflow-coverage).

For an OpenAI SVG with a clear background, omit `background` and ask in the prompt for no background rectangle or canvas fill, in every call including edits and corrections. When a reference has a transparent background, say to keep it unless the operator wants a background. Transparency requested only in the prompt is uncertain.

The plugin doesn't modify alpha. For a saved PNG, the result reports the shares of transparent, semi-transparent and fully opaque pixels when it can decode the alpha channel, and says the alpha was not measured, with the reason, when it can't (for example tRNS transparency or an interlaced file). For a saved WebP, a simple lossy file has no alpha channel; for an extended or lossless file, the result reports only the alpha flag in the WebP header and doesn't measure pixels.

Fully opaque means exactly the maximum alpha value. A pixel one step below it, such as alpha 254 in an 8-bit PNG, counts as semi-transparent, so a subject that looks solid can report 0% fully opaque.

When a call sets `background: "transparent"` and the saved PNG is confirmed opaque, because it has no alpha channel or its alpha channel measures 100% fully opaque, the result includes a warning that the PNG has no transparent pixels. A PNG whose alpha wasn't measured, such as an interlaced file or one with `tRNS` transparency, gets no warning, and neither does a WebP.

The plugin doesn't render SVG, so it can't tell whether a saved SVG paints a background. Every saved SVG's result says that its background transparency is not verified, whatever the provider reports. A `Provider reported: background transparent` note repeats the API response; it doesn't describe the saved document, which can still contain a background rectangle.

Still check the image on light and dark backgrounds; a filename, RGBA channel or visible checkerboard does not prove transparency. Recorded Codex transparency includes soft edges and partially transparent subject pixels; in a direct-request study, many subject pixels were at alpha 252-253 rather than 255. Post-process when you need a fully opaque subject or hard matte. The [walkthrough](examples.md#transparency-check) records the example icon's actual alpha behavior.

## Output files

The saved file contains the provider's native bytes, without conversion or resizing. Both tools save PNG, JPEG or WebP on every provider; on the OpenAI Images API they also save GIF and SVG. Any other type, including GIF or SVG from any other tool, is refused. The plugin detects the format and reads its size before creating a directory or file:

- PNG, JPEG and WebP: finite positive pixel dimensions from the image header.
- GIF: the header's logical screen size, reported as the frame size. The frame count and the animation itself aren't checked.
- SVG: the document is parsed as strict XML and must have an `svg` root in the SVG namespace with a valid `viewBox` or a positive `width` and `height`. These are reported as vector units, not pixels. The document is refused if it is malformed or has a DOCTYPE, a processing instruction, a script, `foreignObject`, an image or other embedding element, animation elements, event handler attributes, links or `url()` references outside the document, an `xml:base`, or elements outside the SVG namespace (other vocabularies are allowed inside `metadata`, except XHTML). Style sheets, `style` attributes and SVG presentation attributes such as `fill`, `mask` and `filter` are checked as CSS: a CSS escape (any backslash), a `url()` reference that holds `/*`, `*/` or a quote after an unquoted target (so a same-document ID with those characters is refused too), an image function that can load a resource from a string or a custom property (`image-set()`, `image()`, `cross-fade()` or `src()`, with or without a vendor prefix), a style sheet at-rule such as `@import`, `@font-face` or `@keyframes`, and an `animation` or `transition` property are refused. Plain fills, strokes, gradients, filters, same-document `url(#id)` references and quoted font names pass. Other attribute values, such as `aria-label` or `data-*` text, aren't CSS and aren't checked as CSS. This matches OpenAI's description of its SVG output as static vector content without scripts, external resources or embedded raster images. It is a refusal check for those forms, not a sanitizer: treat a saved SVG as an untrusted document before embedding it in a web page.

Unsupported types and unreadable or invalid sizes fail with a bounded diagnostic that includes the detected type or the SVG refusal reason, never the provider's content. Header inspection doesn't establish that every pixel can be decoded or that the file is free of corruption.

The extension follows the detected bytes: `.png`, `.jpg`, `.webp`, `.gif` or `.svg`. An already matching extension is preserved, including `.jpeg` for JPEG and case variants. A mismatching suffix of a format the tool saves is replaced; a missing or other suffix gets the actual extension appended. For example, JPEG returned for `scene.png` is saved to `scene.jpg`, JPEG returned for `scene.asset` is saved to `scene.asset.jpg`, and from the OpenAI Images API an SVG returned for `logo.png` is saved to `logo.svg`. For a tool that saves only PNG, JPEG or WebP, a `.gif` or `.svg` suffix isn't one of its formats, so PNG returned for `scene.gif` is saved to `scene.gif.png`.

The plugin creates the output file exclusively, so it never writes into an existing file or follows a symbolic link at the output path. If the format-adjusted target exists, including as a link or as a file a concurrent call created first, it is kept and the first free `-v2`, `-v3`, up to `-v999` suffix is used before the extension; when all of them are taken, the call fails. If writing fails after the file was created, the plugin tries to remove that file; when the removal also fails, the error names the path, where a partial file may remain. This relies on the file system honouring exclusive creation. A reader can see a partly written file while the write is in progress, and a crash during the write can leave one behind.

### Several returned images

Each call requests one image. When a provider returns more than one, the plugin checks and saves every image it returns, in order:

- The first image saved successfully gets the requested path, adjusted to its format as described above.
- Each further image gets `-1`, `-2` and so on after the file name's stem, before the extension. For example, a second and third image for `scene.png` are saved as `scene-1.png` and `scene-2.png`, each with the extension of its own detected format.
- The numbers count successful saves only, so a failed image leaves no gap. If the second of three images fails, the third is saved as `scene-1.png`.
- When one of those names is taken, it gets the same `-vN` collision suffix as a single image.

If any returned image fails its checks or can't be saved, the plugin still tries the remaining images, then the call fails and nothing is returned as a success. The error lists the paths of the images saved, which are kept, and the error for each failed image by its position in the response, such as `Image 2: ...`. If the call is cancelled while saving, the plugin stops before the next image, keeps the files already saved and lists them in the error with the cancellation reason. The plugin doesn't retry the request or the save.

### Provider-reported settings and warnings

On every provider, the result message can add what the provider's response reports about the request. The plugin copies only a bounded selection:

- **Settings:** `size`, `quality`, `background` and output format, shown as `Provider reported: ...`, and only when the value has a known form, such as `1024x1024`, `high`, `transparent` or `png`. No other field of the response is copied.
- **Warnings:** up to four, each shown as `Provider warning: "..."`. A warning longer than 160 characters, with characters other than letters, digits, spaces and basic punctuation, or with text that looks like a credential or token is replaced by `Provider warning omitted.` Warnings after the fourth are only counted.

On all four providers, a response without images still reports its filtered warnings in the error. Reported settings are the provider's statement; the plugin verifies only the saved file's measured format and size.

### Result shape

The tool returns the structured output `{ out, versioned, message }` and `{ out, versioned }` metadata. `message` is the full report text, so a Code Mode caller receives the report alongside the path and the collision flag. When more than one image was saved, the structured output also has `outputs`: a list of `{ out, versioned }` for every saved image, starting with the first. The metadata has no `outputs` list. `out`, `versioned`, the metadata and the preview always describe the first saved image, and `message` reports every saved file.

`out` is the actual absolute saved path: use it for reads and as the next `imageedit` call's `images` input, rather than assuming the requested path was used. An SVG can't be a reference image on any provider, because the plugin doesn't detect it as an image. The OpenAI Images API and NanoGPT refuse a GIF reference before sending anything. The `opencode` provider accepts GIF references of at most 20 MiB. Codex sends any file detected as an image, including a GIF; whether its edits endpoint accepts a GIF hasn't been established. `versioned` is true only for a collision suffix, not an extension adjustment alone. The message reports the actual format and size (pixels, GIF frame size or SVG vector geometry) and explains extension adjustment and collision versioning separately.

Relative `out` and reference paths follow the calling session's directory, which can differ from the directory that loaded the plugin. Absolute paths are accepted, including outside the project; see [file access](permissions.md#file-access). Paths refer to the file system of the OpenCode server process.

## Inline preview

Every image tool takes an optional `preview` boolean, which defaults to `false`. It changes how the result is returned, never what is sent to the provider. Leave it `false` for batches.

With `preview: true`, the first saved image is attached to the tool response as an inline image, in direct calls and in Code Mode, when it is a PNG, JPEG or WebP of at most 3,670,016 bytes (3.5 MiB). Further images in `outputs` are never attached. The output and metadata stay the same. A larger image, a GIF or an SVG gets no attachment; the message says why and names the saved path.

## OpenCode inputs

Use `provider: "opencode"` with the following arguments:

- `imagegen`: required `prompt`, `out` and `model`; optional `aspect`, `resolution` and `preview`.
- `imageedit`: the same, with a required list of 1 to 16 `images`, each at most 20 MiB.
- `imagegen_models`: no filters, a `query`, or an exact `model`, which can't be combined with `query`.

`model` is `providerID/modelID` or `providerID/modelID#variant`, as listed by `imagegen_models`. A `model` that contains `*`, `?` or a backslash is refused. `imagegen` and `imageedit` need OpenCode's `generate_image` permission on that exact value as well as their own; see [OpenCode provider and generate_image](permissions.md#opencode-provider-and-generate_image). [OpenCode connected models](backends.md#opencode-connected-models) covers the catalog checks and the host's retries.

## NanoGPT inputs

Use `provider: "nano-gpt"` with the following arguments:

- `imagegen`: required `model`, `prompt`, `out`; optional controls supported by that model, and `preview`.
- `imageedit`: the same, with a required nonempty `images` list.
- `imagegen_models`: list filters `operation`, `family`, `query`, or an exact `model` for detailed controls, limits and input schemas. An exact model can be combined with `operation` to describe only that operation, but not with the other list filters. Lists group operation entries by tool and distinguish entries from distinct IDs. In direct calls for a same-ID generation/edit model, one JSON object keyed by `imagegen` and `imageedit` holds both full argument schemas; a single-operation ID keeps the single-schema shape.

Qwen Image 3 Pro, Seedream's base ID, WAN 2.7 Image Pro and Muse use the same exact model ID for both tools. `imagegen` accepts text only; `imageedit` requires references even when its ID contains `text-to-image`. Seedream's additional `/edit` route is accepted only by `imageedit`. No suffix is synthesized or removed.

The image tools accept a curated set of generation/edit IDs and reject unknown arguments, unsupported controls or values, wrong-operation models, excess references and documented prompt-length violations before contacting NanoGPT. `provider: "nano-gpt"` selects the plugin provider. There are no arguments to choose an upstream service within NanoGPT, set a count or format, or enable streaming. Omitted controls aren't sent.

Every call asks for one image. Where the model's documented controls permit it, the request asks for PNG; otherwise the output format is left to NanoGPT. Native PNG, JPEG and WebP responses can be saved. [The model table](backends.md#generation-and-editing-models) lists the supported families.

## NanoGPT responses and errors

The plugin accepts one or more `data` items, each with either inline `b64_json` or a download `url`, and saves every item as described under [several returned images](#several-returned-images). It refuses a response with no images, a pending job or a non-JSON body. Nothing is saved, and the error says generation may already have been charged. An item with both fields or neither counts as a failed image. When the response also holds valid items, they are saved and kept as described under [several returned images](#several-returned-images): the call fails, and the error lists the saved paths and the error for each failed item by its position. The plugin doesn't retry. It doesn't poll jobs, convert output formats or discard extra images.

A download URL must use HTTPS without embedded credentials. IP literals, `localhost` and `.localhost` names, including trailing-dot variants, are refused. Public hostnames aren't checked for private-address DNS resolution. Downloads carry no API key, follow no redirects, use the call's cancellation signal and are limited to 64 MiB. An uncompressed download must match a valid declared `Content-Length`; compressed responses can have an encoded length different from their decoded body.

Provider HTTP errors include the tool, model, status, bounded error code and message, with the key removed. HTTP 5xx and transport/read failures disclose possible charges. Network diagnostics name the stage without exposing runtime messages, codes, causes, signed URLs or download hosts. A failed download or save doesn't imply the provider refunded a generation.

## Validation, permissions and cancellation

Arguments are validated before permission, on every provider and for both image tools. Permission is requested for the invoked tool's name before credentials, references or the provider are touched. On the `opencode` provider, `imagegen` and `imageedit` then ask for `generate_image` on the exact model reference, also before any reference is read. Reference URLs then ask for `webfetch` permission before each download. Invalid reference files and masks fail before the quota-consuming request.

The `imagegen_models` lookups of the OpenAI Images API and the `opencode` provider follow the same order without a session directory or files: arguments, then permission, then the credential, then one model-list request.

Stopping a call forwards cancellation to the provider request and to reference downloads. A result arriving after cancellation isn't saved or returned. Cancellation while saving several images keeps the files already saved and lists them in the error. Image calls and individual lookups propagate failures. The full model index reports failed live reads separately. The plugin never retries or selects another provider or model. On the `opencode` provider, OpenCode's own image generation can retry eligible provider errors; see [OpenCode connected models](backends.md#opencode-connected-models).

Provider access, account quota, balance, key scope and model availability are enforced by the selected service, not probed at startup. On the OpenAI Images API, `imagegen_models` shows which models the key lists, not which features they support. Check a returned error before deciding whether to correct an input or ask the operator for a decision.
