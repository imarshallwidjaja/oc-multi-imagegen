import type { FileHandle } from "node:fs/promises"
import * as fs from "node:fs/promises"
import * as path from "node:path"
import { formatMime, formatName, inspectImage, type OutputFormat, pathForFormat, RASTER_FORMATS } from "./image-format"
import type { Companion, ProviderImages } from "./provider-images"
import type { ImagePreview, SavedImages, SavedOutput } from "./types"

const MAX_OUTPUT_VERSION_SUFFIX = 999
// Search Suggestions measured about 5 KB; anything far larger is not saved.
const MAX_COMPANION_BYTES = 64 * 1024
// The largest image attached inline: its base64 form stays below 4.9 MB, under the 5 MB image limit of chat models.
export const MAX_PREVIEW_BYTES = 3_670_016
const PREVIEW_FORMATS: readonly OutputFormat[] = RASTER_FORMATS

// What a call asked for beyond saving: an inline preview, and a transparent background whose PNG or WebP result is checked.
type SaveOptions = { preview?: boolean; expectTransparent?: boolean }

// Creates the first free name among `target` and its -v2 to -v999 variants. Each name is created exclusively, so an
// existing file, a file another writer creates first, or a symbolic link (followed or dangling) is never opened; only
// an existing name moves on to the next suffix, and any other failure stops. The suffix goes before `extension`.
async function claimPath(
  target: string,
  signal?: AbortSignal,
  extension = path.extname(target),
): Promise<{ claimed: string; handle: FileHandle }> {
  const stem = target.slice(0, target.length - extension.length)
  for (let version = 1; version <= MAX_OUTPUT_VERSION_SUFFIX; version++) {
    signal?.throwIfAborted()
    const claimed = version === 1 ? target : `${stem}-v${version}${extension}`
    try {
      return { claimed, handle: await fs.open(claimed, "wx") }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    }
  }
  throw new Error(
    `could not find a non-conflicting filename under ${stem}-vN${extension} (tried up to v${MAX_OUTPUT_VERSION_SUFFIX})`,
  )
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

// Writes the bytes to a file this call created. When the write or the close fails, removing that file is attempted:
// if the removal succeeds, the first failure propagates unchanged; if it fails, the error carries every failure and
// names the path, where a partial file may remain. A crash before the write ends can also leave a partial file.
async function writeClaimed(claimed: string, handle: FileHandle, bytes: Uint8Array): Promise<void> {
  const failures: unknown[] = []
  await handle.writeFile(bytes).catch((error: unknown) => failures.push(error))
  await handle.close().catch((error: unknown) => failures.push(error))
  if (failures.length === 0) return
  try {
    await fs.unlink(claimed)
  } catch (cleanupError) {
    throw new AggregateError(
      [...failures, cleanupError],
      `could not write ${claimed}: ${reason(failures[0])}; removing it then failed (${reason(cleanupError)}), so a partial file may remain there`,
    )
  }
  throw failures[0]
}

// Resolves the output path (relative to ctxDir unless absolute), checks the bytes are one of the accepted formats with
// readable dimensions before creating anything, and saves them under the extension of the detected format without
// overwriting an existing file. Returns the user-facing message alongside the saved path, and the preview bytes when
// one was asked for and the format and size allow it; otherwise the message says why it was omitted.
export async function saveGeneratedImage(
  out: string,
  ctxDir: string,
  bytes: Uint8Array,
  accepted: readonly OutputFormat[],
  options: SaveOptions & { signal?: AbortSignal; sibling?: number } = {},
) {
  const requestedPath = path.isAbsolute(out) ? out : path.resolve(ctxDir, out)
  const { format, description, opaque } = await inspectImage(bytes, accepted)
  options.signal?.throwIfAborted()
  const adjusted = pathForFormat(requestedPath, format, accepted)
  const extension = path.extname(adjusted)
  const targetPath = options.sibling
    ? `${adjusted.slice(0, -extension.length)}-${options.sibling}${extension}`
    : adjusted
  await fs.mkdir(path.dirname(targetPath), { recursive: true })
  const { claimed: savedPath, handle } = await claimPath(targetPath, options.signal)
  await writeClaimed(savedPath, handle, bytes)
  const versioned = savedPath !== targetPath
  const extensionNote =
    adjusted !== requestedPath
      ? ` The requested path ${requestedPath} was adjusted to ${targetPath} to match the ${formatName(format)} bytes.`
      : ""
  const versionNote = versioned
    ? ` The target path ${targetPath} already existed; the new image was versioned to avoid overwriting it.`
    : ""
  // The plugin renders no SVG, so it cannot tell whether a saved SVG paints a background, whatever the provider reports.
  const svgNote =
    format === "svg"
      ? " Its background transparency is not verified: the plugin does not render SVG, and a provider-reported background does not establish it. Render the saved file on light and dark backgrounds and look for a background rectangle or fill."
      : ""
  const transparencyNote =
    options.expectTransparent && opaque
      ? ` Warning: background "transparent" was requested, but the saved ${formatName(format)} has no transparent pixels.`
      : ""
  let previewNote = ""
  let preview: ImagePreview | undefined
  if (options.preview) {
    if (!PREVIEW_FORMATS.includes(format)) {
      previewNote = ` Inline preview omitted: ${formatName(format)} cannot be attached inline; inspect the saved file at ${savedPath}.`
    } else if (bytes.length > MAX_PREVIEW_BYTES) {
      previewNote = ` Inline preview omitted: the image is ${bytes.length} bytes (limit ${MAX_PREVIEW_BYTES} bytes); use read on ${savedPath}.`
    } else {
      preview = { mime: formatMime(format), bytes }
    }
  }
  return {
    savedPath,
    versioned,
    message: `Generated image saved to ${savedPath}. The image is ${description}.${svgNote}${extensionNote}${versionNote}${transparencyNote}${previewNote}`,
    ...(preview ? { preview } : {}),
  }
}

export class ImageBatchError extends Error {
  constructor(
    message: string,
    readonly outputs: SavedOutput[],
  ) {
    super(message)
  }
}

// Saves the companion text unmodified beside `primary`, as `<primary without extension><suffix>`, without overwriting.
// It takes no cancellation signal: it is a few KB that belong to images already saved and billed.
async function saveCompanion(primary: string, { suffix, text }: Companion): Promise<string> {
  const size = Buffer.byteLength(text, "utf8")
  if (size > MAX_COMPANION_BYTES) {
    throw new Error(`they are ${size} bytes, over the ${MAX_COMPANION_BYTES}-byte limit, and were not saved`)
  }
  const target = `${primary.slice(0, primary.length - path.extname(primary).length)}${suffix}`
  const { claimed, handle } = await claimPath(target, undefined, suffix)
  await writeClaimed(claimed, handle, Buffer.from(text, "utf8"))
  return claimed
}

// Number siblings by completed saves, but number failures by position in the provider's response.
export async function saveGeneratedImages(
  out: string,
  directory: string,
  { images, report, companion }: ProviderImages,
  accepted: readonly OutputFormat[],
  options: SaveOptions & { signal: AbortSignal; saveFailureNote?: string },
): Promise<SavedImages> {
  const { signal, saveFailureNote } = options
  const outputs: SavedOutput[] = []
  const messages: string[] = []
  let preview: ImagePreview | undefined
  for (const [index, load] of images.entries()) {
    if (signal.aborted) break
    let bytes: Uint8Array | undefined
    try {
      bytes = await load()
      signal.throwIfAborted()
      const saved = await saveGeneratedImage(out, directory, bytes, accepted, {
        signal,
        sibling: outputs.length,
        preview: options.preview && !outputs.length,
        expectTransparent: options.expectTransparent,
      })
      if (saved.preview) preview = saved.preview
      outputs.push({ out: saved.savedPath, versioned: saved.versioned })
      messages.push(saved.message)
    } catch (error) {
      // A failure that is not the cancellation itself is kept even when cancellation arrived meanwhile: a failed
      // cleanup names the path where a partial file may remain.
      if (error !== signal.reason) {
        // Preserve single-image diagnostics.
        if (!signal.aborted && images.length === 1 && !report && !(error instanceof AggregateError)) {
          if (!saveFailureNote && !bytes) throw error
          const status = bytes ? "The image was not saved." : "Nothing was saved."
          const detail = saveFailureNote ? ` ${status} ${saveFailureNote}` : "; nothing was saved."
          throw new Error(`${reason(error)}${detail} Do not repeat the call unchanged.`)
        }
        messages.push(`Image ${index + 1}: ${reason(error)}`)
      }
    }
  }
  // Saved after the images and before any cancellation is reported, so a cancellation never drops it once an image
  // is saved. A failure keeps the images and fails the call with their paths.
  let companionFailed = false
  if (companion && outputs.length) {
    try {
      messages.push(companion.describe(await saveCompanion(outputs[0].out, companion)))
    } catch (error) {
      companionFailed = true
      messages.push(`Search Suggestions: ${reason(error)}`)
    }
  }
  if (signal.aborted) {
    // With nothing saved and no failure to report, the cancellation propagates unchanged.
    if (!messages.length) signal.throwIfAborted()
    messages.push(`Cancelled: ${reason(signal.reason)}`)
  }
  if (report) messages.push(report)
  if (signal.aborted || companionFailed || outputs.length !== images.length) {
    if (saveFailureNote) messages.push(saveFailureNote)
    messages.push("Do not repeat the call unchanged.")
    throw new ImageBatchError(messages.join("\n"), outputs)
  }
  return { outputs, message: messages.join(" "), preview }
}
