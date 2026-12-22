---
name: "oc-multi-imagegen"
description: "Use when the operator wants an image made or changed by an image model, or advice on choosing its provider or model: photos, illustrations, model-made GIFs or SVG icons, transparent cut-outs, reference edits, masks, corrections and consistent sets, through the imagegen, imageedit or imagegen_models tools. Not for image-processing code, charts or styling that use no image model."
---

# Image generation and editing

Tool descriptions and schemas define each provider's arguments, formats, defaults and limits, and override this skill. Read them before each call.

## Authority

- For advice, do not generate or edit. General advice needs no account access. Before choosing a model or checking availability, use `imagegen_models` where permitted. A lookup spends no image quota.
- Image calls can cost money or quota. Respect the chosen provider, model, image count and budget, including corrections. Ask before exceeding that scope.
- The plugin checks image permissions on the requested provider. For generation and editing on `opencode` it also checks `generate_image` on the exact model and variant. The built-in tool uses that same model permission. Leave each permission decision to the host and operator.
- An "OpenAI image API key" means the plugin's `openai-api` provider, not Codex or the host's `generate_image`.
- A "Gemini API key" for images means the plugin's `gemini-api` provider. OpenCode's own `google` connection reaches Nano Banana 3 only through the `opencode` provider, with fewer controls.
- Take tool paths from the host's tool list or Code Mode search, never from memory.
- Prefer plugin tools for precise controls, immediate chaining or collision-safe saves. The built-in `generate_image` runs in the background and may overwrite files. Follow its own instructions and wait for its completion notice. The workflow below applies to the plugin.

## Provider and model

- With several providers, `imagegen_models({})` checks current connections and shows local models. With one configured provider, `{}` runs its model lookup, which can require account access.
- To compare all permitted providers, pass `{ all: true }` alone. Each live list needs separate permission. In Code Mode, filter `providers[].models` by `operations` (`generate` or `edit`). Keep the provider ID, `status` and `source` with each choice. Report skipped or failed catalogs when they affect the answer.
- For the chosen provider, look up the exact model ID without a variant. For Codex pass only `provider`. Read `details` for the intended tool's required fields, optional controls, combinations and examples. Replace example prompts, paths and references with the authorized inputs.
- Use the operator's chosen provider. If the provider is open, identify which meets the brief and say which you intend to use. Ask when the choice affects billing or upload authorization. A connection alone grants neither.
- Pass the same `provider` to `imagegen_models`, `imagegen` and `imageedit`. For example, `imagegen_models({ provider: "opencode" })` checks the enabled image catalog with permission. Use a listed `providerID/modelID` as `model` and keep `provider: "opencode"`.
- Never guess IDs or silently substitute models. If a requested model cannot meet a requirement, explain the conflict and ask.
- A configured key does not establish access. A listing shows visibility; verify the operation and controls separately.
- The OpenAI Images API can receive an unlisted ID. If `imagegen_models` alone returns 403 for missing `api.model.read`, an otherwise authorized request may use the named ID or documented default. OpenAI decides whether to accept it. This exception never overrides a permission denial.
- NanoGPT: query the local `imagegen_models` catalogue with both `model` and `operation` (`generate` or `edit`). Check controls and limits for that operation even when both use the same ID.
- `opencode`: use an enabled model `imagegen_models` lists; an edit model must show `edit: yes` in direct text, or have `operations` that includes `"edit"` in Code Mode, and a `#variant` must be listed.
- `codex`: OAuth is provisional until the permitted call verifies the sign-in method. The local lookup gives defaults and limits. Codex has no model catalog; a model or quality override is a request it may ignore.

## Medium and format

- Charts, diagrams, exact layouts and graphics to recolour or edit later belong in hand-written SVG, code or an icon set. Use model SVG output, where a tool lists it, for a simple scalable icon, logo or illustration. Prompt it like a flat vector illustration: one clear silhouette, flat shapes, few named colours, no photographic texture and no small text. The result is new vector artwork, not an exact trace of any reference. Gemini API SVG layering is most reliable from a reference image: from text alone it often embeds raster layers and may import web fonts, so the SVG is not pure vector.
- Generate rasters for photos, illustrations, textures and concepts.
- For a short GIF, where a tool lists it, describe one subject and one simple cyclic motion, such as a sway, blink or pulse, that returns to its first pose. Keep the camera and background still. All frames share one pixel budget, so prefer fewer frames or a smaller frame size to more of both.
- Deliver the requested format; convert only on request.

### SVG author

Some projects need an SVG author model in `svg_model`; others must omit it. Take it from the operator or tool output, never from memory or the web:

1. Set `svg_model` only when the operator names an author, or the project is known to have SVG author selection enabled: the operator says so, or the API rejected an SVG request with an error that names `svg.model`. Otherwise omit it and `svg_reasoning_effort`.
2. Use the author the operator names.
3. When selection is enabled and the operator leaves the choice to you, read `svgAuthor` from the provider's `imagegen_models` answer before spending (in Code Mode, `providers[].svgAuthor`, also in `{ all: true }`): use `recommended`, or the first of `alternatives` when the operator rules it out.
4. When `recommended` is `null`, no preferred author is listed: ask the operator for an author ID instead of picking one.

The author's tokens are billed separately from the reference image; include that in the cost you report. A listed author is a candidate, not proof of access.

## References, masks and edit preflight

`imagegen` takes text only; `imageedit` needs references. Before an edit, correction or sibling, check that both the input and the output fit:

1. Check edit support, reference count, file sizes and types. Use PNG, JPEG or WebP within the tool limits. SVG cannot be a reference. The `opencode` provider accepts GIF input; Codex acceptance is uncertain.
2. Check the requested output separately. GIF input does not imply GIF output. The OpenAI Images API `imagegen` and `imageedit` both offer GIF and SVG output; `imageedit` takes still PNG, JPEG or WebP references for them, and a GIF takes no mask. The Gemini API offers SVG from both tools. Other providers return rasters only.

When either fails, such as an SVG reference or a GIF from a raster-only provider, explain the conflict and ask. Offer authorized local work in code, or a text-only `imagegen` call where it supports the format and the operator accepts losing the reference. Never silently drop a required reference or change provider or format.

- Use local paths for files already on disk. Pass HTTPS references and masks directly without downloading them first. The plugin checks `webfetch` for each URL and redirect.
- References and masks go to the provider. Confirm that uploads of private files to that provider are authorized.
- References are sent in order. Label each by position and role: "Image 1: approved style; copy its colours and shadows. Image 2: layout at true size; match positions." Say what to borrow and what to leave out.
- Pass geometry as a picture (rendered layout, crop, sketch); dimensions in words come out approximate. For exact positions, spacing or small text, render the layout in code first.
- A `mask`, where supported (`imageedit` on the OpenAI Images API or the Gemini API), is a PNG the size of Image 1 after EXIF orientation. Mask polarity differs by provider, so never reuse a mask across them:
  - OpenAI Images API: alpha 0 over the region to change, opaque elsewhere.
  - Gemini API: fully opaque black and white, white over the region to change, black elsewhere, no transparency anywhere.
- Describe the whole result in the prompt, mask or not.
- An edit regenerates the whole image, mask or not. When a region must stay pixel-identical or keeps failing, edit or composite locally when authorized, and record the patch.

## Layers, cut-outs, maps and upscaling

Where the tool lists them (the Gemini API `imageedit`), request layers, cut-outs, maps or vector artwork in the prompt, with the image as the reference. Most return several files: count and inspect every saved output.

- Layer decomposition: "Decompose Image 1 into separate layers: the background and each foreground object. Keep every object at its exact original size and position on a full-size canvas." Ask for PNG output so every layer keeps its alpha. The first layer is the inpainted background and is meant to be opaque, so an opaque PNG warning on it is not a failed cut-out; check the object layers for transparency. Then stack the saved layers in order over the first and compare with Image 1: objects can come back resized or moved. Report a mismatch, and reposition locally only when authorized.
- Object segmentation: "Return each distinct object in Image 1 as a separate cut-out." Ask for a transparent background. Check each cut-out's edges and that no object is missing or merged.
- Dense maps (depth, surface normals, instance masks): ask for one map, name its encoding, such as "grayscale depth map, near is white, far is black", and say to keep Image 1's framing so the map aligns. Check the alignment against the original.
- Vectorization: pass the image as the reference and ask for layered vector artwork with SVG output. Render the SVG and compare it with the reference.
- Upscaling enlarges an image and does not fix its content. Correct the image first, then upscale it without a text instruction. Check the tool's input requirements for the target size; when the image is too small for it, upscale to an intermediate size first and check that result. Confirm the target size before spending.

## Search grounding

Where the tool lists `grounding` (the Gemini API), use it only when the image depends on current or factual information the model may not know, such as a recent event, product or place. It does not help style or composition. It can bill search requests on top of the image, so count it in the budget.

- Use `web_and_image` only when pictures of the subject help. Image search cannot search for people.
- When the result names a saved Search Suggestions file, show it to the user together with the image, unmodified. Do not edit, summarize or leave it out. The result says when none were returned; then there is nothing to show.
- Treat the listed sources as leads, not proof. Check facts that matter in the image yourself.

## Prompt

- Order: medium and framing, each reference's role, content in reading order with every visible string in quotes, then hard constraints. For an app screen, state "flat screen capture, no device frame".
- Assign colour by role and name where it must not appear; otherwise labels and states get colour-coded on their own.
- Small text can be misspelled. When wording matters, draw it afterwards in code.

## Controls

Use a control only where the tool lists it for the chosen model and operation. Explicit operator preferences override these defaults.

- Choose the supported size, aspect or resolution that fits the brief. Check the actual output dimensions.
- `complexity` controls planning. A focused edit may need less than a scene with many subjects or text. `quality` controls rendering detail. Choose it for the intended use and budget.
- PNG suits alpha and lossless detail. For a file-size target, use JPEG or WebP with `output_compression` where supported and check size and artefacts; if still too large, optimise locally when authorized. Never regenerate to hit a byte count.
- `seed` may help reproduce a result with the same prompt and model; it guarantees neither identical output nor consistency across prompts.

## Transparency

1. Confirm the exact model, operation and output format support transparency. The OpenAI Images API needs PNG or WebP output; prefer PNG. The Gemini API needs PNG or an unset output format. Codex has no `output_format`. For SVG output, follow SVG backgrounds below.
2. Set `background: "transparent"` on each compatible call, including corrections; prose does not set it. Ask for one subject with clear margin.
3. If the model lacks that control, omit it even when the tool exposes the field. Prompt-only transparency is uncertain. If transparency is required, explain the limitation and ask before spending.
4. An opaque PNG or WebP warning means the cut-out failed. Silence proves nothing: a patch of floor or shadow kept around the subject still counts as partly transparent. Read the measured alpha, and check pixels yourself when it says they were not measured; a WebP header flag is insufficient. Inspect each result on light and dark backgrounds, including after edits.
5. Check for a clear background and unintended transparency inside the subject. Preserve the original. If needed and authorized, matte locally; otherwise report the problem without another paid call.

### SVG backgrounds

SVG output has no transparent setting, and the plugin does not render SVG. A clear SVG background is therefore a prompt request that only your own inspection confirms.

1. Keep a reference's transparent or clear background unless the operator asks for a background. Add no background, colour or texture the brief does not name.
2. When the SVG needs a clear background, omit `background` and state it in every prompt, text-only and reference-guided, corrections included: "No background rectangle or canvas fill; leave everything outside the subject transparent." Describe the background only in those terms; words such as "plain" or "solid background" ask for a fill.
3. Prompt-only SVG transparency is uncertain. If a clear background is required, explain that uncertainty and get the operator's acceptance of it before spending; general permission to generate is not acceptance. Once they accept it, do not ask again for the same brief within the authorized budget.
4. A provider report of `background transparent` does not show that the saved SVG is transparent, and the result says its transparency is not verified. Render each saved SVG, edits included, on light and dark backgrounds. Check for a background rectangle or fill, filled holes inside the subject (such as the inside of a ring or letter) and halos at the edges.
5. If a clear background was required, report a painted background as a failed requirement; a background the operator asked for is not a failure. Removing a painted background from the SVG code locally is post-processing that needs authorization; record it in the report.

## Calls and outputs

- Each call requests one image; there is no count argument. Run independent approved calls in parallel. A dependent call, such as an anchor's sibling, waits until that file is saved and checked, and uses the actual returned path you selected; a failure stops its dependents.
- A call can save several images; count them before planning more. Read every path: each `outputs[].out` when present (it includes the primary), else `out`. Never derive a name; extensions follow the returned format, extras get numbered suffixes, collisions `-vN`.
- Set `preview: true` for a primary image you want to see; omit it for batches. It attaches only when eligible; no attachment is normal.
- Where permitted, open every file at full size, cropping dense regions: check quoted strings, colour roles, forbidden content and unrequested changes. Render an SVG to check it; its viewBox is in vector units. For a GIF, check the frames change and compare the last frame with the first for a jump at the loop; the reported size is one frame's. Describe only files you have seen.
- Measured alpha counts only the maximum value as fully opaque. A subject at alpha 254 looks solid but reports as semi-transparent.
- Read every warning. Keep apart what you requested, what the provider reported (a bounded selection), what the plugin measured (format, size, alpha) and what you saw.

## Correct

For an authorized correction that passes both edit checks, pass the result to `imageedit` as Image 1: "Reproduce Image 1 faithfully: same layout, scale, colours and text. Apply only these corrections: 1. ... 2. ..." Name regions and exact values. Batch all fixes into one round, since each regeneration can change unmentioned things, and compare with the previous version.

An SVG result cannot be Image 1, and the OpenAI Images API refuses a GIF reference. To correct either, where authorized, make a new call in the same format: `imageedit` with the original still references, or `imagegen` from text. Reuse the prompt, including any instruction for a clear background, say what to keep and list each correction. Otherwise explain and ask.

## Consistent sets

Choose and verify an anchor first. If it passes both edit checks, use it as the style reference for each sibling. If text-only generation is authorized and fits the brief, repeat the same style description verbatim. Never discard a required reference. For tightly matched frames, consider generating one grid and cutting it locally.

## Failures

- On partial failure, preserve and inspect retained files where permitted. Report saved paths, indexed errors and possible charges, even if no success result was returned. On cancellation, stop; report any retained paths and errors without starting further work.
- Never resubmit an unchanged failure. Correct a demonstrably invalid input within scope only when the failed attempt could not have been billed. After partial results or uncertain billing, report and ask before any new call.
- After a permission denial, or an authentication, balance, quota or network failure, stop and report. Do not switch tool, provider or model, or use `generate_image`, to get around it.

## Report

For each final file give its path, provider and model requested, references and roles, checks and results, and any post-processing (upscaling, patching, matting). Say when a result was unchecked or differs from the request.
