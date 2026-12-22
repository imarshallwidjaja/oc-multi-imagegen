import * as path from "node:path"
import { fileTypeFromBuffer } from "file-type"
import { imageSize } from "image-size"
import { inspectPngAlpha, MAX_DECODED_BYTES, type PngAlpha } from "./png-alpha"
import { inspectSvg } from "./svg"

// The formats a tool can save. Each image tool declares the ones it saves; its `out` argument names the same list.
export type OutputFormat = "png" | "jpeg" | "webp" | "gif" | "svg"

export const RASTER_FORMATS = ["png", "jpeg", "webp"] as const satisfies readonly OutputFormat[]

// The first extension is the one a file gets; the others are accepted as already matching.
const FORMATS: Record<OutputFormat, { mime: string; name: string; extensions: readonly string[] }> = {
  png: { mime: "image/png", name: "PNG", extensions: [".png"] },
  jpeg: { mime: "image/jpeg", name: "JPEG", extensions: [".jpg", ".jpeg"] },
  webp: { mime: "image/webp", name: "WebP", extensions: [".webp"] },
  gif: { mime: "image/gif", name: "GIF", extensions: [".gif"] },
  svg: { mime: "image/svg+xml", name: "SVG", extensions: [".svg"] },
}

export function formatName(format: OutputFormat): string {
  return FORMATS[format].name
}

export function formatMime(format: OutputFormat): string {
  return FORMATS[format].mime
}

// "PNG, JPEG or WebP"
export function listFormatNames(formats: readonly OutputFormat[]): string {
  const names = formats.map(formatName)
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`
}

// Text whose first non-blank character, after an optional UTF-8 byte order mark, is "<" may be an SVG document.
function startsLikeMarkup(bytes: Buffer): boolean {
  let index = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0
  while ([0x20, 0x09, 0x0a, 0x0d].includes(bytes[index])) index++
  return bytes[index] === 0x3c
}

// `opaque` is true only for a PNG or WebP confirmed to have no transparent or semi-transparent pixel: no alpha channel,
// or pixels measured fully opaque.
export type InspectedImage = { format: OutputFormat; description: string; opaque?: boolean }

// Measures a WebP's alpha through Bun's image codec, which OpenCode's runtime provides, by decoding to a PNG in memory.
// Returns undefined when the pixels cannot be measured: another runtime, an animated or damaged file, or one too large.
async function measureWebpAlpha(bytes: Buffer): Promise<PngAlpha | undefined> {
  if (typeof Bun === "undefined" || typeof Bun.Image !== "function") return undefined
  try {
    const alpha = inspectPngAlpha(await new Bun.Image(bytes, { maxPixels: MAX_DECODED_BYTES / 4 }).png().bytes())
    return alpha.status === "unmeasured" ? undefined : alpha
  } catch {
    return undefined
  }
}

// Describes the alpha of a WebP container whose header inspectImage has already validated. A lossy VP8 image without a
// VP8X chunk has no alpha channel. Unmeasured pixels leave only the VP8X alpha bit or the VP8L alpha_is_used bit: RFC
// 9649 section 3.4 defines alpha_is_used as a hint, and section 2.7.1 defines the VP8X alpha bit as a header
// declaration, so neither proves what the pixels hold.
async function inspectWebpAlpha(bytes: Buffer): Promise<{ text: string; opaque: boolean }> {
  const chunk = bytes.toString("ascii", 12, 16)
  if (chunk === "VP8 ") return { text: "no alpha channel", opaque: true }
  const alpha = await measureWebpAlpha(bytes)
  if (alpha) {
    const opaque = isOpaque(alpha)
    return { text: opaque ? "100% fully opaque (0 transparent pixels)" : describePngAlpha(alpha), opaque }
  }
  // After the VP8L one-byte 0x2f signature: 14 bits of width - 1, 14 bits of height - 1, then alpha_is_used.
  const flag = chunk === "VP8X" ? (bytes[20] & 0x10) !== 0 : ((bytes.readUInt32LE(21) >>> 28) & 1) === 1
  const text = flag
    ? "alpha flag set in the WebP header (pixels not measured)"
    : "no alpha flag in the WebP header (pixels not measured)"
  return { text, opaque: false }
}

const isOpaque = (alpha: PngAlpha) =>
  alpha.status === "no-alpha" || (alpha.status === "measured" && alpha.opaquePixels === alpha.totalPixels)

// A share of the total that reads 0% or 100% only when it is exactly none or all of the pixels.
function percent(count: number, total: number): string {
  if (count === 0) return "0%"
  if (count === total) return "100%"
  const share = (count / total) * 100
  if (share < 1) return "<1%"
  if (share > 99) return ">99%"
  return `${Math.round(share)}%`
}

function describePngAlpha(alpha: PngAlpha): string {
  switch (alpha.status) {
    case "no-alpha":
      return "no alpha channel"
    case "unmeasured":
      return `alpha not measured (${alpha.reason})`
    case "measured": {
      const { totalPixels, transparentPixels, semiTransparentPixels, opaquePixels } = alpha
      if (opaquePixels === totalPixels) return "alpha channel present but 100% fully opaque (0 transparent pixels)"
      const share = (count: number, label: string) => `${percent(count, totalPixels)} ${label}`
      // Fully opaque means exactly the maximum alpha, so a near-opaque subject such as alpha 254 counts as
      // semi-transparent.
      return `alpha: ${share(transparentPixels, "transparent")}, ${share(semiTransparentPixels, "semi-transparent")}, ${share(opaquePixels, "fully opaque (maximum alpha)")}`
    }
  }
}

// The pixel size a raster header declares, and its EXIF orientation when the format carries one. Width and height are
// as coded, before orientation.
export type ImageDimensions = { width: number; height: number; orientation?: number }

// Reads finite positive header dimensions, or throws with a reason that quotes none of the bytes. Header inspection is
// not a full corruption check.
export function readImageDimensions(image: Uint8Array): ImageDimensions {
  const bytes = Buffer.from(image.buffer, image.byteOffset, image.byteLength)
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    // image-size's VP8L bitwise reads treat missing dimension bytes as zeros.
    // The 20-byte container/chunk prefix needs 5 bytes for VP8L, or 10 for VP8/VP8X.
    if (bytes.length < (bytes.toString("ascii", 12, 16) === "VP8L" ? 25 : 30)) {
      throw new Error("incomplete dimension header")
    }
  }
  const { width, height, orientation } = imageSize(bytes)
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error("invalid dimensions")
  }
  return { width, height, orientation }
}

// What a saved SVG holds beyond vector content, from inspectSvg's counts only, so no provider text reaches a message.
function describeSvgAllowances({ embeddedImages, fontImports }: { embeddedImages: number; fontImports: number }) {
  const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`
  const parts = [
    embeddedImages ? `embeds ${plural(embeddedImages, "raster image")} as base64 data` : "",
    fontImports
      ? `imports ${plural(fontImports, "Google Fonts style sheet")}: a browser that opens the file directly fetches fonts from Google (fonts.googleapis.com and fonts.gstatic.com)`
      : "",
  ].filter(Boolean)
  return parts.length ? `. It ${parts.join(" and ")}` : ""
}

// Detects the format among those accepted and reads its size. Header inspection is not a full corruption check. A GIF
// header gives the logical screen size, not proof of animation, and an SVG's viewBox or width and height are vector
// units, not pixels.
export async function inspectImage(image: Uint8Array, accepted: readonly OutputFormat[]): Promise<InspectedImage> {
  const bytes = Buffer.from(image.buffer, image.byteOffset, image.byteLength)
  const detected = (await fileTypeFromBuffer(bytes).catch(() => undefined))?.mime
  const format = accepted.find((candidate) => candidate !== "svg" && FORMATS[candidate].mime === detected)
  if (!format) {
    // file-type reports SVG as unknown, or as XML when it starts with an XML declaration.
    if (
      accepted.includes("svg") &&
      (detected === undefined || detected === "application/xml") &&
      startsLikeMarkup(bytes)
    ) {
      const svg = inspectSvg(bytes)
      if (!svg.ok) {
        throw new Error(
          `the backend returned an SVG this plugin will not save: ${svg.reason}. Only static vector documents without scripts or external resources are saved, except PNG, JPEG or WebP data URL images and Google Fonts imports`,
        )
      }
      return {
        format: "svg",
        description: `SVG, a vector document with ${svg.geometry} (vector units, not pixels)${describeSvgAllowances(svg)}`,
      }
    }
    throw new Error(
      `the backend returned an unsupported image type (${detected ?? "unknown"}); expected ${listFormatNames(accepted)}`,
    )
  }
  let size: ImageDimensions
  try {
    size = readImageDimensions(bytes)
  } catch {
    // Parser errors can include provider-controlled text; report only the detected MIME type.
    throw new Error(`the backend returned malformed ${detected} image headers or dimensions`)
  }
  const pixels = `${size.width}x${size.height} pixels`
  if (format === "gif") {
    return {
      format,
      description: `GIF, ${pixels} (the header's logical screen size; frames and animation are not checked)`,
    }
  }
  const description = `${FORMATS[format].name}, ${pixels}`
  if (format === "png") {
    const alpha = inspectPngAlpha(bytes)
    return { format, description: `${description}, ${describePngAlpha(alpha)}`, opaque: isOpaque(alpha) }
  }
  if (format === "webp") {
    const { text, opaque } = await inspectWebpAlpha(bytes)
    return { format, description: `${description}, ${text}`, opaque }
  }
  return { format, description }
}

// The path a file of `format` is saved to. A matching extension is kept, including case variants; only an extension of
// an accepted format is replaced, and any other suffix is kept with the actual extension appended.
export function pathForFormat(requested: string, format: OutputFormat, accepted: readonly OutputFormat[]): string {
  const { extensions } = FORMATS[format]
  const requestedExtension = path.extname(requested)
  const lowerExtension = requestedExtension.toLowerCase()
  if (extensions.includes(lowerExtension)) return requested
  const replaceable = accepted.flatMap((candidate) => FORMATS[candidate].extensions)
  return replaceable.includes(lowerExtension)
    ? requested.slice(0, -requestedExtension.length) + extensions[0]
    : requested + extensions[0]
}
