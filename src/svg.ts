import { type SaxesAttributeNS, SaxesParser, type SaxesTagNS } from "saxes"
import { readImageDimensions } from "./image-format"
import { decodeImage } from "./provider-images"

// The OpenAI Images API documents its SVG output as static vector content without scripts, external resources or
// embedded raster images; Gemini's layered SVGs embed raster layers and can import Google Fonts. inspectSvg refuses a
// document outside static vector content before anything is saved: it parses the XML strictly and rejects the active
// and external forms listed below. Two forms are allowed and reported, for every provider: an SVG <image> whose href is
// a base64 PNG, JPEG or WebP data URL whose bytes match the declared type, and leading @import statements of Google
// Fonts css2 style sheets in a <style> element. A browser that opens such a file directly fetches the fonts from
// Google. It is a refusal check for the other forms, not a sanitizer, and passing it does not make a document safe to
// inline into a web page.
// https://developers.openai.com/api/docs/guides/image-generation#generate-svg-output

const SVG_NAMESPACE = "http://www.w3.org/2000/svg"
const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink"
const XHTML_NAMESPACE = "http://www.w3.org/1999/xhtml"
const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace"

// SVG elements that run code, load or embed other documents or rasters, or animate the document. An <image> is checked
// by checkEmbeddedImage instead.
const REFUSED_ELEMENTS = new Set([
  "script",
  "foreignObject",
  "feImage",
  "iframe",
  "object",
  "embed",
  "audio",
  "video",
  "animate",
  "animateMotion",
  "animateTransform",
  "animateColor",
  "set",
  "discard",
  "handler",
  "listener",
])

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
const LENGTH = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(px|pt|pc|mm|cm|in|em|ex)?$/
// Every url(...) reference, wherever it appears in CSS text; only same-document fragments are allowed. Only CSS
// whitespace is skipped: JavaScript's \s also matches characters such as U+00A0, which CSS reads as part of the URL.
const URL_REFERENCE = /url\([ \t\n\r\f]*(['"]?)[ \t\n\r\f]*([^'")]*)/gi
// A declaration of an animation or transition property, vendor-prefixed or not, where a declaration can start.
const ANIMATION_PROPERTY = /(?:^|[{;}])\s*(?:-[a-z]+-)?(?:animation|transition)(?:-[-\w]*)?\s*:/i
// A call to a CSS function that loads an image from a string or a custom property, not only from url(), vendor-prefixed
// or not. These are refused by name, so neither a quoted string nor var() can pass them a resource.
const IMAGE_FUNCTION = /(?:^|[^-\w])(?:-[a-z]+-)?(?:image-set|image|cross-fade|src)\s*\(/i

// The only reference an <image> may hold: a lowercase base64 data URL of PNG, JPEG or WebP, with nothing a URL parser
// would strip or skip, no parameters and no whitespace or percent-encoding in the payload.
const EMBEDDED_IMAGE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/
const MAX_EMBEDDED_IMAGES = 64
const MAX_EMBEDDED_BYTES = 64 * 1024 * 1024
const MAX_EMBEDDED_SIDE = 8192
const SIGNATURES: Record<string, (bytes: Uint8Array) => boolean> = {
  png: (bytes) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => bytes[index] === byte),
  jpeg: (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  webp: (bytes) =>
    Buffer.from(bytes.subarray(0, 4)).toString("latin1") === "RIFF" &&
    Buffer.from(bytes.subarray(8, 12)).toString("latin1") === "WEBP",
}

// Google Fonts css2 imports at the very start of a style sheet, removed one statement at a time from offset 0. Only CSS
// whitespace is skipped, never JavaScript's \s. A statement ends at the closing quote or parenthesis and then ";": a
// css2 query holds ";" itself, so the first ";" is not the end. Anything else, such as a comment, @charset, an
// uppercase @IMPORT, a media, layer() or supports() condition, or a missing ";", stops the removal and is left for the
// style sheet check, which refuses every remaining at-rule.
const CSS_SPACE = "[ \\t\\n\\r\\f]"
const FONT_URL = "https://fonts\\.googleapis\\.com/css2(?:\\?[A-Za-z0-9:;@,.+=&%_-]*)?"
const FONT_IMPORT = new RegExp(
  `${CSS_SPACE}*@import${CSS_SPACE}+(?:url\\(${CSS_SPACE}*(['"]?)${FONT_URL}\\1${CSS_SPACE}*\\)|(['"])${FONT_URL}\\2)${CSS_SPACE}*;`,
  "y",
)

// Attributes a browser parses as CSS values besides style: the presentation attributes of SVG 2, section 6.6
// (https://www.w3.org/TR/SVG2/styling.html#PresentationAttributes), including its geometry and transform attributes,
// and those SVG 1.1 also listed. A name checked on an element where it is not a presentation attribute only refuses
// more. Other attributes, such as aria-label or data-* text, are not CSS.
const PRESENTATION_ATTRIBUTES = new Set([
  "alignment-baseline",
  "baseline-shift",
  "clip",
  "clip-path",
  "clip-rule",
  "color",
  "color-interpolation",
  "color-interpolation-filters",
  "color-profile",
  "color-rendering",
  "cursor",
  "cx",
  "cy",
  "d",
  "direction",
  "display",
  "dominant-baseline",
  "enable-background",
  "fill",
  "fill-opacity",
  "fill-rule",
  "filter",
  "flood-color",
  "flood-opacity",
  "font-family",
  "font-size",
  "font-size-adjust",
  "font-stretch",
  "font-style",
  "font-variant",
  "font-weight",
  "glyph-orientation-horizontal",
  "glyph-orientation-vertical",
  "gradientTransform",
  "height",
  "image-rendering",
  "kerning",
  "letter-spacing",
  "lighting-color",
  "marker-end",
  "marker-mid",
  "marker-start",
  "mask",
  "mask-type",
  "opacity",
  "overflow",
  "paint-order",
  "pathLength",
  "patternTransform",
  "pointer-events",
  "r",
  "rx",
  "ry",
  "shape-rendering",
  "stop-color",
  "stop-opacity",
  "stroke",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-opacity",
  "stroke-width",
  "text-anchor",
  "text-decoration",
  "text-overflow",
  "text-rendering",
  "transform",
  "transform-origin",
  "unicode-bidi",
  "vector-effect",
  "visibility",
  "white-space",
  "width",
  "word-spacing",
  "writing-mode",
  "x",
  "y",
])

// `embeddedImages` counts the <image> elements holding a checked raster data URL, and `fontImports` the Google Fonts
// @import statements removed from style sheets.
type SvgInspection =
  | { ok: true; geometry: string; embeddedImages: number; fontImports: number }
  | { ok: false; reason: string }

class Refusal extends Error {}

const refuse = (reason: string): never => {
  throw new Refusal(reason)
}

// A URL parser strips leading C0 controls and space (U+0000 to U+0020); JavaScript's trim() strips more, such as U+00A0,
// which a URL keeps, so a reference starting with it resolves against another document.
const withoutLeadingUrlSpace = (value: string): string => {
  let start = 0
  while (start < value.length && value.charCodeAt(start) <= 0x20) start++
  return value.slice(start)
}

// CSS reaches the document through style sheets, style attributes and presentation attributes. Escapes are refused
// first: without them, every function name, property and at-rule is literal text. The walk separates comments and
// strings the way a CSS tokenizer does, so neither can hide code, and returns the code with comments removed and
// strings emptied for the image-function check and the callers' own checks.
const refuseEscape = (text: string) => {
  if (text.includes("\\")) refuse("it uses a CSS escape, which can disguise a resource or an animation")
}

function checkCss(text: string): string {
  refuseEscape(text)
  for (const match of text.matchAll(URL_REFERENCE)) {
    // URL_REFERENCE already skipped the CSS whitespace before the target.
    if (!match[2].startsWith("#")) refuse("it references an external resource or embedded data through url()")
    // CSS reads an unquoted url() body as literal text up to ")", but the walk below would read a comment delimiter
    // there as a comment, or a quote as a string, and skip real code after it. Such references are refused instead.
    const quoteAfter = match[1] === "" && /['"]/.test(text[(match.index ?? 0) + match[0].length] ?? "")
    if (/\/\*|\*\//.test(match[2]) || quoteAfter) refuse("its url() reference holds a comment delimiter or a quote")
  }
  let code = ""
  for (let index = 0; index < text.length; ) {
    const char = text[index]
    if (text.startsWith("/*", index)) {
      const end = text.indexOf("*/", index + 2)
      index = end < 0 ? text.length : end + 2
      code += " "
    } else if (char === '"' || char === "'") {
      // A string ends at its closing quote, or unterminated at a newline.
      let end = index + 1
      while (end < text.length && !`${char}\n\r\f`.includes(text[end])) end++
      index = end + 1
      code += `${char}${char}`
    } else {
      code += char
      index++
    }
  }
  if (IMAGE_FUNCTION.test(code)) {
    refuse("it uses a CSS image function such as image-set() or src(), which can load a resource")
  }
  return code
}

// A style sheet or style attribute: CSS that also must not animate the document or hold an at-rule, which covers
// @import, @font-face and @keyframes. The allowed Google Fonts imports are removed from a sheet before this check.
function checkStyle(text: string, sheet: boolean): void {
  const code = checkCss(text)
  if (code.includes("@")) {
    refuse(`its ${sheet ? "style sheet" : "style attribute"} has an at-rule such as @import, @font-face or @keyframes`)
  }
  if (ANIMATION_PROPERTY.test(code)) refuse("its CSS animates the document with an animation or transition property")
}

// A <style> element's sheet: escapes are refused in the whole text first, so none can change what the leading Google
// Fonts imports read as; those imports are removed and the rest is checked as any style sheet. Returns the number of
// imports removed.
function checkStyleSheet(text: string): number {
  refuseEscape(text)
  let imports = 0
  let offset = 0
  for (;;) {
    FONT_IMPORT.lastIndex = offset
    if (!FONT_IMPORT.test(text)) break
    offset = FONT_IMPORT.lastIndex
    imports++
  }
  checkStyle(text.slice(offset), true)
  return imports
}

// An href or xlink:href attribute, whatever prefix binds the XLink namespace.
const isHref = (attribute: SaxesAttributeNS) =>
  attribute.local === "href" && (attribute.uri === "" || attribute.uri === XLINK_NAMESPACE)

// An SVG <image>: every href and xlink:href it has, and at least one, must be an EMBEDDED_IMAGE data URL whose decoded
// bytes start with the declared format's signature and whose header gives a size within MAX_EMBEDDED_SIDE. `available`
// is what is left of MAX_EMBEDDED_BYTES; a payload is measured before it is decoded. Returns the decoded byte count.
// Other attributes follow the rules of any element.
function checkEmbeddedImage(tag: SaxesTagNS, available: number): number {
  const references = Object.values(tag.attributes).filter(isHref)
  if (!references.length) refuse("it has an <image> element without an embedded image")
  let decoded = 0
  for (const { value } of references) {
    const match = EMBEDDED_IMAGE.exec(value)
    if (!match || match[2].length % 4 !== 0) {
      refuse("it has an <image> element that is not a base64 PNG, JPEG or WebP data URL")
    }
    const [, format, payload] = match as RegExpExecArray
    const padding = payload.length - payload.replace(/=+$/, "").length
    decoded += (payload.length / 4) * 3 - padding
    if (decoded > available) refuse(`its embedded images exceed ${MAX_EMBEDDED_BYTES / 1024 / 1024} MiB in total`)
    const bytes = decodeImage(payload, "")
    if (!SIGNATURES[format](bytes)) refuse("it has an embedded image whose bytes do not match its declared type")
    let size: { width: number; height: number }
    try {
      size = readImageDimensions(bytes)
    } catch {
      return refuse("it has an embedded image with unreadable dimensions")
    }
    if (size.width > MAX_EMBEDDED_SIDE || size.height > MAX_EMBEDDED_SIDE) {
      refuse(`it has an embedded image wider or taller than ${MAX_EMBEDDED_SIDE} pixels`)
    }
  }
  return decoded
}

// The root's viewBox, or its width and height, as numbers this module formats itself, so no provider text reaches a
// message. A present viewBox, width or height must be valid; percentages are allowed for width and height but do not
// give the document a size.
function geometryOf(root: SaxesTagNS): string {
  const attribute = (name: string) => {
    const found = root.attributes[name]
    return found && found.uri === "" ? found.value.trim() : undefined
  }
  const viewBox = attribute("viewBox")
  let box: number[] | undefined
  if (viewBox !== undefined) {
    const parts = viewBox.split(/[\s,]+/)
    box = parts.map(Number)
    if (parts.length !== 4 || !parts.every((part) => NUMBER.test(part)) || !box.every(Number.isFinite)) {
      refuse("its viewBox is not four numbers")
    }
    if (box[2] <= 0 || box[3] <= 0) refuse("its viewBox width or height is not positive")
  }
  const length = (name: "width" | "height") => {
    const value = attribute(name)
    if (value === undefined || /^[+-]?(?:\d+\.?\d*|\.\d+)%$/.test(value)) return undefined
    const match = LENGTH.exec(value)
    const amount = match ? Number(match[1]) : Number.NaN
    if (!match || !Number.isFinite(amount) || amount <= 0) refuse(`its ${name} is not a positive length`)
    return `${amount}${match?.[2] ?? ""}`
  }
  const width = length("width")
  const height = length("height")
  const size = width !== undefined && height !== undefined ? `width ${width} and height ${height}` : undefined
  if (box) return `viewBox ${box.join(" ")}${size ? `, ${size}` : ""}`
  if (size) return size
  return refuse("its root has neither a viewBox nor a positive width and height")
}

// Checks that `bytes` is one well-formed SVG document in the SVG namespace, with a usable size and none of the refused
// forms. Reasons name only this module's own vocabulary, never provider text.
export function inspectSvg(bytes: Uint8Array): SvgInspection {
  let text: string
  try {
    // A byte order mark is removed; any invalid UTF-8 fails.
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return { ok: false, reason: "it is not UTF-8 text" }
  }
  const parser = new SaxesParser({ xmlns: true, position: false })
  let root: SaxesTagNS | undefined
  // Open elements, innermost last, so text can be attributed to a style sheet and metadata can hold other vocabularies.
  const open: SaxesTagNS[] = []
  const inside = (local: string) => open.some((tag) => tag.uri === SVG_NAMESPACE && tag.local === local)
  let embeddedImages = 0
  let embeddedBytes = 0
  let fontImports = 0
  parser.on("doctype", () => refuse("it has a DOCTYPE declaration, which can define entities or load external content"))
  parser.on("processinginstruction", () => refuse("it has a processing instruction such as a style sheet link"))
  parser.on("opentag", (tag) => {
    // A browser reads a <style> element's own text as its sheet, not the text of elements inside it, so an element
    // there could hide a comment delimiter or a quote from the sheet this check reads.
    if (inside("style")) refuse("it contains an element inside a <style> element")
    if (!root) {
      if (tag.uri !== SVG_NAMESPACE || tag.local !== "svg") refuse("its root element is not svg in the SVG namespace")
      root = tag
    }
    const image = tag.uri === SVG_NAMESPACE && tag.local === "image"
    if (tag.uri === SVG_NAMESPACE) {
      if (REFUSED_ELEMENTS.has(tag.local)) refuse(`it contains a <${tag.local}> element`)
    } else if (tag.uri === XHTML_NAMESPACE || !inside("metadata")) {
      refuse("it contains an element outside the SVG namespace")
    }
    if (image) {
      if (++embeddedImages > MAX_EMBEDDED_IMAGES) refuse(`it embeds more than ${MAX_EMBEDDED_IMAGES} images`)
      embeddedBytes += checkEmbeddedImage(tag, MAX_EMBEDDED_BYTES - embeddedBytes)
    }
    for (const attribute of Object.values(tag.attributes)) {
      if (/^on/i.test(attribute.local)) refuse("it has an event handler attribute")
      if (!image && isHref(attribute)) {
        if (!withoutLeadingUrlSpace(attribute.value).startsWith("#"))
          refuse("it links to an external resource or embedded data")
      }
      if (attribute.uri === XML_NAMESPACE && attribute.local === "base") {
        refuse("it sets xml:base, which can point its references at another document")
      }
      if (attribute.uri === "" && attribute.local === "style") checkStyle(attribute.value, false)
      else if (attribute.uri === "" && PRESENTATION_ATTRIBUTES.has(attribute.local)) checkCss(attribute.value)
    }
    open.push(tag)
  })
  // A style sheet's text is checked whole when its element closes, however the parser splits it.
  let styleSheet = ""
  parser.on("closetag", (tag) => {
    open.pop()
    if (tag.uri !== SVG_NAMESPACE || tag.local !== "style") return
    fontImports += checkStyleSheet(styleSheet)
    styleSheet = ""
  })
  const collectStyle = (value: string) => {
    if (inside("style")) styleSheet += value
  }
  parser.on("text", collectStyle)
  parser.on("cdata", collectStyle)
  try {
    parser.write(text).close()
  } catch (error) {
    // Parser messages can quote provider text, so only the fact of the failure is reported.
    return { ok: false, reason: error instanceof Refusal ? error.message : "it is not well-formed XML" }
  }
  if (!root) return { ok: false, reason: "it has no root element" }
  try {
    return { ok: true, geometry: geometryOf(root), embeddedImages, fontImports }
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, reason: error.message }
    throw error
  }
}
