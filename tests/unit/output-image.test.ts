import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import type { FileHandle } from "node:fs/promises"
import { chmod, lstat, mkdir, mkdtemp, open, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { RASTER_FORMATS } from "../../src/image-format"
import { ImageBatchError, MAX_PREVIEW_BYTES, saveGeneratedImage, saveGeneratedImages } from "../../src/output-image"
import type { ProviderImages } from "../../src/provider-images"
import { inspectSvg } from "../../src/svg"
import {
  ALPHA_WEBP_BUFFER,
  ANIMATED_GIF_BUFFER,
  ANIMATED_WEBP_BUFFER,
  JPEG_BUFFER,
  LOSSY_WEBP_BUFFER,
  PNG_BUFFER,
  pngChunk,
  rejectionOf,
  SVG_BUFFER,
  solidPng,
  WEBP_BUFFER,
} from "./fixtures"

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "out-image-"))
})

afterEach(async () => {
  await chmod(dir, 0o700)
  await rm(dir, { recursive: true, force: true })
})

// Saving through the host, extension handling and refusals that create nothing are covered in imagegen.test.ts.
// These cases own how a file name is claimed and written.
const save = (out: string, bytes: Uint8Array = PNG_BUFFER) => saveGeneratedImage(out, dir, bytes, RASTER_FORMATS)
// Distinct PNG payloads: trailing bytes keep the header, so each is still a 1x1 PNG.
const pngWith = (marker: string) => Buffer.concat([PNG_BUFFER, Buffer.from(marker)])

describe("saveGeneratedImage", () => {
  test("keeps existing files and saves under the first free -vN suffix, before the extension", async () => {
    await writeFile(path.join(dir, "my.photo.png"), "first")
    await writeFile(path.join(dir, "my.photo-v2.png"), "second")

    const saved = await save("my.photo.png")

    expect(saved).toMatchObject({ savedPath: path.join(dir, "my.photo-v3.png"), versioned: true })
    expect(await readFile(saved.savedPath)).toEqual(PNG_BUFFER)
    expect(await readFile(path.join(dir, "my.photo.png"), "utf8")).toBe("first")
    expect(await readFile(path.join(dir, "my.photo-v2.png"), "utf8")).toBe("second")
  })

  test("gives each concurrent save of one target its own file with its own bytes", async () => {
    const payloads = Array.from({ length: 8 }, (_, index) => pngWith(`payload ${index}`))

    const saved = await Promise.all(payloads.map((bytes) => save("cat.png", bytes)))

    const names = saved.map((result) => path.basename(result.savedPath))
    expect([...names].sort()).toEqual(
      ["cat.png", ...Array.from({ length: 7 }, (_, index) => `cat-v${index + 2}.png`)].sort(),
    )
    expect(saved.filter((result) => !result.versioned)).toHaveLength(1)
    for (const [index, result] of saved.entries()) expect(await readFile(result.savedPath)).toEqual(payloads[index])
  })

  test("does not follow a dangling symbolic link at the target", async () => {
    await mkdir(path.join(dir, "elsewhere"))
    await symlink(path.join(dir, "elsewhere", "victim.png"), path.join(dir, "cat.png"))

    const saved = await save("cat.png")

    expect(saved).toMatchObject({ savedPath: path.join(dir, "cat-v2.png"), versioned: true })
    expect(await readdir(path.join(dir, "elsewhere"))).toEqual([])
    expect((await lstat(path.join(dir, "cat.png"))).isSymbolicLink()).toBe(true)
  })

  test("fails once every suffix up to -v999 is taken, creating nothing", async () => {
    await writeFile(path.join(dir, "cat.png"), "taken")
    for (let version = 2; version <= 999; version++) await writeFile(path.join(dir, `cat-v${version}.png`), "taken")

    await expect(save("cat.png")).rejects.toThrow(
      `could not find a non-conflicting filename under ${dir}/cat-vN.png (tried up to v999)`,
    )
    expect(await readdir(dir)).toHaveLength(999)
  })

  test("stops at a failure other than an existing name, leaving existing files alone", async () => {
    await writeFile(path.join(dir, "cat.png"), "first")
    await chmod(dir, 0o500)

    const error = (await save("cat.png").catch((caught: NodeJS.ErrnoException) => caught)) as NodeJS.ErrnoException

    expect(error.code).toBe("EACCES")
    await chmod(dir, 0o700)
    expect(await readdir(dir)).toEqual(["cat.png"])
    expect(await readFile(path.join(dir, "cat.png"), "utf8")).toBe("first")
  })

  // A real write or close failure needs a full disk or a failing device, so these cases fail the call's file handle
  // after the file was created, keeping the file system's own behavior for creation and removal.
  const handlePrototype = async () => {
    const probe = await open(os.devNull)
    await probe.close()
    return Object.getPrototypeOf(probe) as FileHandle
  }
  const failWrite = async (failure: Error, afterPartialWrite = async () => {}) =>
    spyOn(await handlePrototype(), "writeFile").mockImplementationOnce(async function (this: FileHandle, data) {
      await this.write((data as Uint8Array).subarray(0, 8))
      await afterPartialWrite()
      throw failure
    })

  test("removes the file it created when the write fails, and rejects with that failure", async () => {
    await writeFile(path.join(dir, "cat.png"), "first")
    const failure = new Error("disk full")
    const failing = await failWrite(failure)

    try {
      await expect(save("cat.png")).rejects.toBe(failure)
    } finally {
      failing.mockRestore()
    }

    expect(await readdir(dir)).toEqual(["cat.png"])
    expect(await readFile(path.join(dir, "cat.png"), "utf8")).toBe("first")
  })

  test("removes the file it created when closing it fails, and rejects with that failure", async () => {
    const failure = new Error("close failed")
    const prototype = await handlePrototype()
    const close = prototype.close
    const failing = spyOn(prototype, "close").mockImplementationOnce(async function (this: FileHandle) {
      await close.call(this)
      throw failure
    })

    try {
      await expect(save("cat.png")).rejects.toBe(failure)
    } finally {
      failing.mockRestore()
    }

    expect(await readdir(dir)).toEqual([])
  })

  test("reports a failed removal with the write failure and the path where a partial file may remain", async () => {
    const failure = new Error("disk full")
    // Removing the file then fails, because its directory no longer allows changes.
    const failing = await failWrite(failure, () => chmod(dir, 0o500))

    const error = (await save("cat.png")
      .catch((caught: AggregateError) => caught)
      .finally(() => failing.mockRestore())) as AggregateError

    const savedPath = path.join(dir, "cat.png")
    expect(error.message).toContain(`could not write ${savedPath}: disk full`)
    expect(error.message).toContain("a partial file may remain there")
    expect(error.errors[0]).toBe(failure)
    expect((error.errors.at(-1) as NodeJS.ErrnoException).code).toBe("EACCES")
    await chmod(dir, 0o700)
    expect(await readFile(savedPath)).toEqual(PNG_BUFFER.subarray(0, 8))
  })

  // Cancellation while saving a provider's results stops before the next image but keeps what went wrong before it.
  const saveAll = (images: ProviderImages["images"], signal: AbortSignal) =>
    saveGeneratedImages("cat.png", dir, { images, report: "" }, RASTER_FORMATS, { signal })

  test("keeps a failed removal that coincides with cancellation, with its index, path and the cancellation", async () => {
    const controller = new AbortController()
    const failure = new Error("disk full")
    const failing = await failWrite(failure, async () => {
      await chmod(dir, 0o500)
      controller.abort(new Error("stopped by the user"))
    })
    const next = mock(() => PNG_BUFFER)

    const error = await rejectionOf(saveAll([() => PNG_BUFFER, next], controller.signal)).finally(() =>
      failing.mockRestore(),
    )

    const savedPath = path.join(dir, "cat.png")
    expect(error).toBeInstanceOf(ImageBatchError)
    expect((error as ImageBatchError).outputs).toEqual([])
    expect(error.message).toContain(`Image 1: could not write ${savedPath}: disk full`)
    expect(error.message).toContain("a partial file may remain there")
    expect(error.message).toContain("Cancelled: stopped by the user")
    expect(next).not.toHaveBeenCalled()
    await chmod(dir, 0o700)
    expect(await readdir(dir)).toEqual(["cat.png"])
  })

  test("keeps an earlier indexed failure when cancellation arrives before anything was saved", async () => {
    const controller = new AbortController()
    const next = mock(() => PNG_BUFFER)
    const images = [
      () => {
        throw new Error("bad image data")
      },
      () => {
        controller.abort(new Error("stopped by the user"))
        return PNG_BUFFER
      },
      next,
    ]

    const error = await rejectionOf(saveAll(images, controller.signal))

    expect(error).toBeInstanceOf(ImageBatchError)
    expect(error.message).toContain("Image 1: bad image data")
    expect(error.message).not.toContain("Image 2")
    expect(error.message).toContain("Cancelled: stopped by the user")
    expect(next).not.toHaveBeenCalled()
    expect(await readdir(dir)).toEqual([])
  })

  test("rejects with the unchanged cancellation reason when nothing was saved or failed", async () => {
    const controller = new AbortController()
    const cancellation = new Error("stopped by the user")
    const load = () => {
      controller.abort(cancellation)
      return PNG_BUFFER
    }

    await expect(saveAll([load, load], controller.signal)).rejects.toBe(cancellation)
    expect(await readdir(dir)).toEqual([])
  })
})

// Whether a saved image can be attached inline. How OpenCode returns it is covered in v2.test.ts.
// The warning for a missing transparent background on a PNG is covered through the host in imagegen.test.ts. These
// cases own WebP, and the files whose alpha the plugin cannot measure, which must not be reported opaque.
describe("saveGeneratedImage transparency warning", () => {
  // The 8-byte signature and the 25-byte IHDR chunk come first in every PNG solidPng builds.
  const IHDR_END = 33
  const rgbWithTrns = (() => {
    const png = solidPng(2, 2)
    return Buffer.concat([png.subarray(0, IHDR_END), pngChunk("tRNS", new Uint8Array(6)), png.subarray(IHDR_END)])
  })()
  const interlacedRgba = (() => {
    const png = solidPng(2, 2, 255)
    const header = Buffer.from(png.subarray(16, 29))
    header[12] = 1
    return Buffer.concat([png.subarray(0, 8), pngChunk("IHDR", header), png.subarray(IHDR_END)])
  })()

  test.each([
    ["an RGB PNG with a tRNS chunk", rgbWithTrns, "tRNS transparency is not measured"],
    ["an interlaced RGBA PNG", interlacedRgba, "interlaced PNG"],
  ])("does not warn for %s, whose alpha is not measured", async (_name, bytes, reason) => {
    const saved = await saveGeneratedImage("out.png", dir, bytes, RASTER_FORMATS, { expectTransparent: true })

    expect(saved.message).toContain(`alpha not measured (${reason})`)
    expect(saved.message).not.toContain("Warning:")
  })

  test.each([
    ["an opaque WebP", WEBP_BUFFER, true],
    ["a simple lossy WebP", LOSSY_WEBP_BUFFER, true],
    ["a partly transparent WebP", ALPHA_WEBP_BUFFER, false],
    ["an animated WebP, which is not measured", ANIMATED_WEBP_BUFFER, false],
  ])("warns only when the file is confirmed opaque: %s", async (_name, bytes, warns) => {
    const saved = await saveGeneratedImage("out.webp", dir, bytes, RASTER_FORMATS, { expectTransparent: true })

    expect(
      saved.message.includes(
        'Warning: background "transparent" was requested, but the saved WebP has no transparent pixels.',
      ),
    ).toBe(warns)
  })
})

describe("saveGeneratedImage inline preview", () => {
  const ALL_FORMATS = [...RASTER_FORMATS, "gif", "svg"] as const
  const savePreview = (out: string, bytes: Uint8Array, preview = true) =>
    saveGeneratedImage(out, dir, bytes, ALL_FORMATS, { preview })

  test("attaches nothing and adds no note unless the call asks for a preview", async () => {
    const saved = await savePreview("cat.png", PNG_BUFFER, false)

    expect(saved.preview).toBeUndefined()
    expect(saved.message).not.toContain("preview")
  })

  test.each([
    ["PNG", PNG_BUFFER, "image/png"],
    ["JPEG", JPEG_BUFFER, "image/jpeg"],
    ["WebP", WEBP_BUFFER, "image/webp"],
  ] as const)("attaches the saved %s bytes with their MIME type", async (_name, bytes, mime) => {
    const saved = await savePreview("cat", bytes)

    expect(saved.preview).toEqual({ mime, bytes })
    expect(await readFile(saved.savedPath)).toEqual(bytes)
    expect(saved.message).not.toContain("preview")
  })

  test.each([
    ["GIF", ANIMATED_GIF_BUFFER, "cat.gif"],
    ["SVG", SVG_BUFFER, "cat.svg"],
  ] as const)("omits a %s with a note naming the saved file", async (name, bytes, file) => {
    const saved = await savePreview("cat", bytes)

    expect(saved.preview).toBeUndefined()
    expect(saved.message).toEndWith(
      ` Inline preview omitted: ${name} cannot be attached inline; inspect the saved file at ${path.join(dir, file)}.`,
    )
  })

  test("attaches an image of exactly 3.5 MiB and omits one byte more with a note", async () => {
    const padded = (length: number) => Buffer.concat([PNG_BUFFER, Buffer.alloc(length - PNG_BUFFER.length)])

    const atLimit = await savePreview("limit.png", padded(MAX_PREVIEW_BYTES))
    const over = await savePreview("over.png", padded(MAX_PREVIEW_BYTES + 1))

    expect(MAX_PREVIEW_BYTES).toBe(3.5 * 1024 * 1024)
    expect(atLimit.preview?.bytes.length).toBe(MAX_PREVIEW_BYTES)
    expect(over.preview).toBeUndefined()
    expect(over.message).toEndWith(
      ` Inline preview omitted: the image is 3670017 bytes (limit 3670016 bytes); use read on ${over.savedPath}.`,
    )
  })
})

// Static vector content without scripts or external resources, the contract the OpenAI Images API documents, plus the
// embedded rasters and Google Fonts imports Gemini's layered SVGs use. Saving through the host, and that a refusal
// writes nothing, are covered in imagegen.test.ts.
const NS = 'xmlns="http://www.w3.org/2000/svg"'
const svg = (body: string, root = `${NS} viewBox="0 0 10 5"`) => Buffer.from(`<svg ${root}>${body}</svg>`)

describe("inspectSvg", () => {
  test.each([
    ["the documented static form", SVG_BUFFER, "viewBox 0 0 24 12, width 240 and height 120"],
    [
      "a byte order mark and leading whitespace",
      Buffer.from(`\ufeff\n  <svg ${NS} viewBox="0,0,10,5"/>`),
      "viewBox 0 0 10 5",
    ],
    ["width and height without a viewBox", svg("", `${NS} width="64px" height="3.2e1"`), "width 64px and height 32"],
    [
      "percentages beside a viewBox",
      svg("", `${NS} width="100%" height="100%" viewBox="0 0 10 5"`),
      "viewBox 0 0 10 5",
    ],
    [
      "references within the document",
      svg('<use href="#a"/><path id="a" style="fill:url( #g )"/>'),
      "viewBox 0 0 10 5",
    ],
    // CSS skips space, tab and line breaks around a url() target; a URL parser strips leading C0 controls and space.
    [
      "references within the document after ASCII whitespace",
      svg(`<use href="&#9; #a"/><path id="a" fill="url(&#9;#g)" style="stroke:url( &#10;' #g' )"/>`),
      "viewBox 0 0 10 5",
    ],
    [
      "static styles, comments and quoted font names",
      svg(
        "<style>/* palette */ .a{fill:#f80;stroke:url('#g')}</style>" +
          `<text class="a" font-family="'Inter', sans-serif" transform="rotate(45 5 5)" style="fill:url(#g);font-family:'Inter'">Lantern</text>`,
      ),
      "viewBox 0 0 10 5",
    ],
    [
      "same-document filters",
      svg(
        '<filter id="f"><feGaussianBlur stdDeviation="1"/></filter>' +
          '<rect filter="url(#f)" style="filter:url(#f) drop-shadow(0 0 1px red)"/>',
      ),
      "viewBox 0 0 10 5",
    ],
    // Only style sheets, style attributes and presentation attributes are CSS; other attribute text is not checked as CSS.
    [
      "text attributes that hold quotes, parentheses, backslashes and function-like text",
      svg(
        `<g aria-label="Lantern (artist's impression)" data-caption='image-set("x.png" 1x) or src(m.svg)' ` +
          'data-path="C:\\files"><rect/></g>',
      ),
      "viewBox 0 0 10 5",
    ],
    [
      "metadata in another vocabulary",
      svg('<metadata><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></metadata>'),
      "viewBox 0 0 10 5",
    ],
  ])("accepts %s and reports its vector geometry", (_name, bytes, geometry) => {
    expect(inspectSvg(bytes)).toEqual({ ok: true, geometry, embeddedImages: 0, fontImports: 0 })
  })

  const invalidUtf8 = Buffer.concat([
    Buffer.from(`<svg ${NS} viewBox="0 0 1 1">`),
    Buffer.from([0xff]),
    Buffer.from("</svg>"),
  ])
  test.each([
    ["invalid UTF-8", invalidUtf8, "it is not UTF-8 text"],
    ["unclosed markup", Buffer.from(`<svg ${NS} viewBox="0 0 1 1"><g>`), "it is not well-formed XML"],
    ["an undefined entity", svg("<text>&nbsp;</text>"), "it is not well-formed XML"],
    ["a DOCTYPE", Buffer.from(`<!DOCTYPE svg><svg ${NS} viewBox="0 0 1 1"/>`), "it has a DOCTYPE declaration"],
    [
      "a style sheet link",
      Buffer.from(`<?xml-stylesheet href="x.css"?><svg ${NS} viewBox="0 0 1 1"/>`),
      "processing instruction",
    ],
    ["a root outside the SVG namespace", Buffer.from('<svg viewBox="0 0 1 1"/>'), "its root element is not svg"],
    ["an HTML root", Buffer.from('<html xmlns="http://www.w3.org/1999/xhtml"/>'), "its root element is not svg"],
    ["a script", svg("<script>alert(1)</script>"), "it contains a <script> element"],
    ["foreign content", svg("<foreignObject/>"), "it contains a <foreignObject> element"],
    ["a filter image", svg('<filter><feImage href="#a"/></filter>'), "it contains a <feImage> element"],
    ["animation", svg('<rect><animate attributeName="x"/></rect>'), "it contains a <animate> element"],
    ["an XHTML element", svg('<h:script xmlns:h="http://www.w3.org/1999/xhtml"/>'), "outside the SVG namespace"],
    [
      "an XHTML element inside metadata",
      svg('<metadata><h:p xmlns:h="http://www.w3.org/1999/xhtml"/></metadata>'),
      "outside the SVG namespace",
    ],
    ["an event handler", svg('<rect onclick="x()"/>'), "it has an event handler attribute"],
    ["an external link", svg('<a href="https://example.com"><rect/></a>'), "it links to an external resource"],
    ["a javascript link written with a character reference", svg('<a href="&#106;avascript:x()"/>'), "it links to"],
    [
      "an external xlink:href",
      svg('<use xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="other.svg#a"/>'),
      "it links to an external resource",
    ],
    ["an external url() in an attribute", svg('<rect fill="url(https://example.com/p.svg#g)"/>'), "through url()"],
    ["an external url() in a style sheet", svg("<style>.a{background:url('x.png')}</style>"), "through url()"],
    [
      "a style sheet import in CDATA",
      svg("<style><![CDATA[@import 'x.css';]]></style>"),
      "its style sheet has an at-rule",
    ],
    // CSS escapes and image functions can load a resource that the literal url() and at-rule checks would miss.
    [
      "an escaped url() in a style sheet",
      svg("<style>rect{fill:u\\72l(https://evil.example/p.svg#g)}</style>"),
      "it uses a CSS escape",
    ],
    [
      "an escaped url() in a style attribute",
      svg("<rect style='mask-image:u\\rl(https://evil.example/m.png)'/>"),
      "it uses a CSS escape",
    ],
    [
      "an escaped url() in a presentation attribute",
      svg('<rect fill="u\\72l(https://evil.example/p.svg#g)"/>'),
      "it uses a CSS escape",
    ],
    [
      "an escape written as a character reference",
      svg('<rect style="fill:u&#92;72l(https://evil.example/p.svg#g)"/>'),
      "it uses a CSS escape",
    ],
    ["an escaped @import", svg('<style>@\\69mport "https://evil.example/x.css";</style>'), "it uses a CSS escape"],
    ["an escaped presentation attribute", svg('<path pathLength="1\\0"/>'), "it uses a CSS escape"],
    // CSS reads an unquoted url() body literally, so a comment delimiter or quote there must not hide the code after it.
    [
      "an image function between comment delimiters in unquoted url()",
      svg(`<rect style='fill:url(#a/*);mask-image:image-set("https://evil.example/m.png" 1x);stroke:url(#b*/)'/>`),
      "holds a comment delimiter or a quote",
    ],
    [
      "keyframes and an animation between comment delimiters in unquoted url()",
      svg("<style>rect{fill:url(#a/*)}@keyframes s{to{opacity:0}}rect{animation:s 1s;stroke:url(#b*/)}</style>"),
      "holds a comment delimiter or a quote",
    ],
    [
      "an image function after a quote in unquoted url()",
      svg(`<rect style='fill:url(#a"x);mask-image:image-set("https://evil.example/m.png" 1x)'/>`),
      "holds a comment delimiter or a quote",
    ],
    // U+00A0 is not CSS whitespace: CSS reads it as the start of an unquoted url(), which then ends at the first ")".
    [
      "an image function after a quote that follows a no-break space in url()",
      svg(`<rect style="fill:url(&#160;&quot;#a);mask-image:image-set('https://e.invalid/m.png' 1x);x:&quot;)"/>`),
      "through url()",
    ],
    ["a url() target that starts with a no-break space", svg('<rect fill="url(&#160;#a)"/>'), "through url()"],
    ["a quoted url() target that starts with a no-break space", svg(`<rect fill="url('&#160;#a')"/>`), "through url()"],
    // A URL parser does not strip U+00A0, so the reference resolves against another document.
    ["a link that starts with a no-break space", svg('<use href="&#160;#a"/>'), "it links to an external resource"],
    [
      "an xlink:href that starts with a no-break space",
      svg('<use xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="&#160;#a"/>'),
      "it links to an external resource",
    ],
    ["escaped embedded data", svg("<rect style='fill:url(d\\61ta:image/png;base64,AAAA)'/>"), "it uses a CSS escape"],
    [
      "a resource string in image-set()",
      svg(`<rect style='mask-image:image-set("https://evil.example/m.png" 1x)'/>`),
      "it uses a CSS image function",
    ],
    ["a resource string in src()", svg("<style>rect{mask-image:src('m.svg')}</style>"), "it uses a CSS image function"],
    [
      "a custom property passed to image-set()",
      svg(`<rect style='--u:"https://evil.example/m.png";mask-image:image-set(var(--u) 1x)'/>`),
      "it uses a CSS image function",
    ],
    [
      "a custom property passed to src()",
      svg(`<style>rect{--u:"m.svg";mask-image:src(var(--u))}</style>`),
      "it uses a CSS image function",
    ],
    [
      "a prefixed image-set() in a presentation attribute",
      svg(`<rect style='--u:"https://evil.example/m.png"' mask="-webkit-image-set(var(--u) 1x)"/>`),
      "it uses a CSS image function",
    ],
    ["image()", svg('<rect style="mask-image:image(var(--u))"/>'), "it uses a CSS image function"],
    [
      "a prefixed cross-fade()",
      svg("<style>rect{mask-image:-webkit-cross-fade(var(--a), var(--b), 50%)}</style>"),
      "it uses a CSS image function",
    ],
    ["a string @import", svg('<style>@import "https://evil.example/x.css";</style>'), "has an at-rule"],
    ["keyframes", svg("<style>@keyframes spin{to{opacity:0}}</style>"), "has an at-rule"],
    ["an animation property", svg("<style>rect{animation:spin 1s infinite}</style>"), "animation or transition"],
    ["a prefixed transition", svg('<rect style="-webkit-transition-duration:1s"/>'), "animation or transition"],
    [
      "an animation between comments that hold quotes",
      svg('<style>/* " */ rect{animation:spin 1s} /* " */</style>'),
      "animation or transition",
    ],
    [
      "an animation after an unterminated string",
      svg('<style>rect{font-family:"a\n}rect{animation:spin 1s}</style>'),
      "animation or transition",
    ],
    [
      "an xml:base that redirects a fragment",
      svg('<g xml:base="https://evil.example/"><use href="#a"/></g>'),
      "it sets xml:base",
    ],
    ["no geometry", svg("", NS), "neither a viewBox nor a positive width and height"],
    ["a viewBox with three numbers", svg("", `${NS} viewBox="0 0 10"`), "its viewBox is not four numbers"],
    ["a viewBox with zero height", svg("", `${NS} viewBox="0 0 10 0"`), "its viewBox width or height is not positive"],
    [
      "a negative width",
      svg("", `${NS} viewBox="0 0 1 1" width="-5" height="5"`),
      "its width is not a positive length",
    ],
    ["an unknown unit", svg("", `${NS} width="5furlongs" height="5"`), "its width is not a positive length"],
  ])("refuses %s", (_name, bytes, reason) => {
    const result = inspectSvg(bytes)
    expect(result.ok).toBe(false)
    expect(result.ok ? "" : result.reason).toContain(reason)
    expect(result.ok ? "" : result.reason).not.toMatch(/evil|https:|\.css|\.png/)
  })
})

// Gemini's layered SVGs embed raster layers as data URLs and can import Google Fonts. These minimized documents keep
// the structure of two real responses: a <defs> group holding an <image>, <use> references to it, a filter and text,
// and the exact two-import style sheet of one of them.
const XLINK = 'xmlns:xlink="http://www.w3.org/1999/xlink"'
// The XLink namespace is matched by URI, so an unconventional prefix bound to it counts as xlink:href.
const XLINK_Q = 'xmlns:q="http://www.w3.org/1999/xlink"'
const dataUrl = (type: string, bytes: Uint8Array) =>
  `data:image/${type};base64,${Buffer.from(bytes).toString("base64")}`
const PNG_URL = dataUrl("png", PNG_BUFFER)
const JPEG_URL = dataUrl("jpeg", JPEG_BUFFER)
const WEBP_URL = dataUrl("webp", WEBP_BUFFER)
const FONT_IMPORTS =
  "@import url('https://fonts.googleapis.com/css2?family=Jost:wght@700');" +
  "@import url('https://fonts.googleapis.com/css2?family=Poppins:wght@500');"
const fontSheet = (sheet: string) => svg(`<style>${sheet}</style><text font-family="Jost, sans-serif">A</text>`)
const LAYERED_SVG = svg(
  '<defs><filter id="shadow" filterUnits="userSpaceOnUse" x="-20%" y="-20%" width="140%" height="140%">' +
    '<feGaussianBlur in="SourceAlpha" stdDeviation="2" result="blur"/></filter>' +
    `<g id="subject"><image href="${PNG_URL}" x="4" y="2" width="4" height="3"/></g></defs>` +
    `<g id="layer-background"><image href="${JPEG_URL}" x="0" y="0" width="10" height="5"/></g>` +
    '<g style="mix-blend-mode: multiply;"><g filter="url(#shadow)"><use href="#subject"/></g></g>' +
    '<g id="layer-subject"><use href="#subject"/></g>',
)
const POSTER_SVG = svg(
  `<defs><style>${FONT_IMPORTS}</style><g id="subject"><image href="${PNG_URL}" width="10" height="5"/></g></defs>` +
    `<g id="layer-background"><image href="${JPEG_URL}" width="10" height="5"/></g>` +
    '<g transform="translate(1, 1) scale(0.8)"><use href="#subject"/></g>' +
    '<text x="1" y="2" font-family="Jost, sans-serif" font-weight="700" fill="#182E3E">PARIS JAZZ 2026</text>',
)
const images = (count: number, href = PNG_URL) => svg(`<image href="${href}"/>`.repeat(count))
// A PNG header and size followed by `extra` zero bytes, so only the decoded total differs.
const paddedPngUrl = (extra: number) => dataUrl("png", Buffer.concat([PNG_BUFFER, Buffer.alloc(extra)]))

describe("inspectSvg embedded images and font imports", () => {
  test.each([
    ["a layered document with raster layers, a filter and references", LAYERED_SVG, 2, 0],
    ["a poster with Google Fonts imports, raster layers and text", POSTER_SVG, 2, 2],
    ["a WebP layer", images(1, WEBP_URL), 1, 0],
    ["an xlink:href", svg(`<image ${XLINK} xlink:href="${JPEG_URL}"/>`), 1, 0],
    ["an XLink href under another prefix", svg(`<image ${XLINK_Q} q:href="${JPEG_URL}"/>`), 1, 0],
    ["matching href and xlink:href", svg(`<image ${XLINK} href="${PNG_URL}" xlink:href="${PNG_URL}"/>`), 1, 0],
    ["64 images", images(64), 64, 0],
    ["a layer 8192 pixels wide", images(1, dataUrl("png", solidPng(8192, 1))), 1, 0],
    ["a layer 8192 pixels tall", images(1, dataUrl("png", solidPng(1, 8192))), 1, 0],
    [
      "string, unquoted and double-quoted imports with CSS whitespace, then rules",
      fontSheet(
        '\n @import "https://fonts.googleapis.com/css2?family=Inter:wght@400;700&amp;display=swap" ;\t' +
          "@import\nurl( https://fonts.googleapis.com/css2?family=A+B:ital,wght@1,500 );" +
          '@import url("https://fonts.googleapis.com/css2");text{font-family:"Inter";fill:url(#g)}',
      ),
      0,
      3,
    ],
    ["imports in CDATA", fontSheet(`<![CDATA[${FONT_IMPORTS}]]>`), 0, 2],
  ])("accepts %s and counts what it allowed", (_name, bytes, embeddedImages, fontImports) => {
    expect(inspectSvg(bytes)).toMatchObject({ ok: true, embeddedImages, fontImports })
  })

  const tamperedJpeg = Buffer.from(JPEG_BUFFER)
  tamperedJpeg[2] = 0
  const notImage = "not a base64 PNG, JPEG or WebP data URL"
  const linked = "it links to an external resource or embedded data"
  test.each([
    // References an <image> may not hold.
    ["nested SVG", images(1, dataUrl("svg+xml", SVG_BUFFER)), notImage],
    ["a GIF", images(1, dataUrl("gif", ANIMATED_GIF_BUFFER)), notImage],
    ["uppercase DATA:", images(1, PNG_URL.replace("data:", "DATA:")), notImage],
    ["an uppercase type", images(1, PNG_URL.replace("image/png", "image/PNG")), notImage],
    ["a media type parameter", images(1, PNG_URL.replace(";base64", ";charset=utf-8;base64")), notImage],
    ["a space in the payload", images(1, `${PNG_URL.slice(0, 40)} ${PNG_URL.slice(40)}`), notImage],
    [
      "a character-reference newline in the payload",
      images(1, `${PNG_URL.slice(0, 40)}&#10;${PNG_URL.slice(40)}`),
      notImage,
    ],
    ["a leading space", images(1, ` ${PNG_URL}`), notImage],
    ["a leading character-reference tab", images(1, `&#9;${PNG_URL}`), notImage],
    ["percent-encoding", images(1, `${PNG_URL.slice(0, 40)}%2B${PNG_URL.slice(41)}`), notImage],
    ["an empty payload", images(1, "data:image/png;base64,"), notImage],
    ["padding only", images(1, "data:image/png;base64,===="), notImage],
    ["a payload without its padding", images(1, PNG_URL.replace(/=+$/, "")), notImage],
    ["an external URL", images(1, "https://evil.example/a.png"), notImage],
    ["a same-document fragment", svg('<image href="#a"/><rect id="a"/>'), notImage],
    [
      "an external xlink:href beside an embedded href",
      svg(`<image ${XLINK} href="${PNG_URL}" xlink:href="https://evil.example/a.png"/>`),
      notImage,
    ],
    [
      "an external XLink href under another prefix beside an embedded href",
      svg(`<image ${XLINK_Q} href="${PNG_URL}" q:href="https://evil.example/a.png"/>`),
      notImage,
    ],
    [
      "an external XLink href under another prefix on <use>",
      svg(`<use ${XLINK_Q} q:href="https://evil.example/a.svg#a"/>`),
      linked,
    ],
    [
      "an external href beside an embedded xlink:href",
      svg(`<image ${XLINK} href="https://evil.example/a.png" xlink:href="${PNG_URL}"/>`),
      notImage,
    ],
    ["no reference", svg('<image width="1" height="1"/>'), "without an embedded image"],
    // Bytes that do not match the declared type or exceed the caps.
    ["PNG declared over JPEG bytes", images(1, dataUrl("png", JPEG_BUFFER)), "do not match its declared type"],
    ["JPEG declared over PNG bytes", images(1, dataUrl("jpeg", PNG_BUFFER)), "do not match its declared type"],
    ["WebP declared over PNG bytes", images(1, dataUrl("webp", PNG_BUFFER)), "do not match its declared type"],
    ["a broken JPEG signature", images(1, dataUrl("jpeg", tamperedJpeg)), "do not match its declared type"],
    ["a truncated PNG header", images(1, dataUrl("png", PNG_BUFFER.subarray(0, 18))), "unreadable dimensions"],
    ["a layer 8193 pixels wide", images(1, dataUrl("png", solidPng(8193, 1))), "wider or taller than 8192 pixels"],
    ["a layer 8193 pixels tall", images(1, dataUrl("png", solidPng(1, 8193))), "wider or taller than 8192 pixels"],
    ["65 images", images(65), "it embeds more than 64 images"],
    // Embedded data on any other element, or in CSS, stays refused.
    ["embedded data on <use>", svg(`<use href="${PNG_URL}"/>`), linked],
    ["embedded data on <a>", svg(`<a href="${PNG_URL}"><rect/></a>`), linked],
    ["embedded data on <pattern>", svg(`<pattern href="${PNG_URL}"/>`), linked],
    [
      "embedded data on <feImage>",
      svg(`<filter><feImage href="${PNG_URL}"/></filter>`),
      "contains a <feImage> element",
    ],
    ["embedded data in CSS url()", svg(`<rect style="fill:url('${PNG_URL}')"/>`), "through url()"],
    ["an event handler on <image>", svg(`<image href="${PNG_URL}" onload="x()"/>`), "event handler"],
  ])("refuses %s as embedded image data", (_name, bytes, reason) => {
    const result = inspectSvg(bytes)
    expect(result.ok ? "" : result.reason).toContain(reason)
    expect(result.ok ? "" : result.reason).not.toMatch(/evil|https:|base64,|iVBOR/)
  })

  // 64 MiB of decoded bytes is the most a document may embed; each image decodes to a valid 1x1 PNG.
  test("refuses embedded images over 64 MiB in total and accepts exactly 64 MiB", () => {
    const half = 32 * 1024 * 1024 - PNG_BUFFER.length
    expect(inspectSvg(svg(`<image href="${paddedPngUrl(half)}"/>`.repeat(2)))).toMatchObject({ embeddedImages: 2 })
    const over = inspectSvg(svg(`<image href="${paddedPngUrl(half)}"/><image href="${paddedPngUrl(half + 1)}"/>`))
    expect(over).toEqual({ ok: false, reason: "its embedded images exceed 64 MiB in total" })
  })

  const fontUrl = "https://fonts.googleapis.com/css2?family=Jost:wght@700"
  test.each([
    ["an import from another host", "@import url(https://evil.example/x.css);"],
    ["an import from a look-alike host", "@import url(https://fonts.googleapis.com.evil.example/css2);"],
    ["an import over http", "@import url(http://fonts.googleapis.com/css2?family=a);"],
    ["an import of the css path", "@import url('https://fonts.googleapis.com/css?family=a');"],
    ["an import with a path after css2", "@import url('https://fonts.googleapis.com/css2/x?family=a');"],
    ["an import with a fragment", `@import url('${fontUrl}#x');`],
    ["an import with a quote in its query", `@import url("${fontUrl}'x");`],
    ["mismatched quotes", `@import url('${fontUrl}");`],
    ["a media query", `@import url(${fontUrl}) screen;`],
    ["a media query after a string", `@import "${fontUrl}" screen;`],
    ["layer()", `@import url('${fontUrl}') layer(base);`],
    ["supports()", `@import url('${fontUrl}') supports(display: grid);`],
    ["a missing final semicolon", `${FONT_IMPORTS}@import url('${fontUrl}')`],
    ["a comment between imports", `@import url('${fontUrl}');/* x */@import url('${fontUrl}');`],
    ["a comment inside an import", `@import /* x */ url('${fontUrl}');`],
    ["a comment before the first import", `/* x */@import url('${fontUrl}');`],
    ["an uppercase @IMPORT", `@IMPORT url('${fontUrl}');`],
    ["an uppercase URL(", `@import URL('${fontUrl}');`],
    ["@charset", `@charset "utf-8";@import url('${fontUrl}');`],
    ["an import after a rule", `text{fill:red}@import url('${fontUrl}');`],
    ["a no-break space before the import", `\u00a0@import url('${fontUrl}');`],
    ["@font-face after the imports", `${FONT_IMPORTS}@font-face{font-family:x}`],
    ["a hidden second at-rule", `${FONT_IMPORTS}text{fill:red}/* */@import url(https://evil.example/x.css);`],
    ["a backslash after the imports", `${FONT_IMPORTS}text{fill:re\\64}`],
    ["a backslash in an import", `@import url('${fontUrl}\\');`],
  ])("refuses a style sheet with %s", (_name, sheet) => {
    const result = inspectSvg(fontSheet(sheet))
    expect(result.ok).toBe(false)
    expect(result.ok ? "" : result.reason).not.toMatch(/evil|https:|Jost|\.css/)
  })

  test.each([
    ["url()", `@import url('${fontUrl}');fill:red`, "through url()"],
    ["a string", `@import '${fontUrl}';fill:red`, "its style attribute has an at-rule"],
  ])("refuses a Google Fonts import written as %s in a style attribute", (_name, style, reason) => {
    const result = inspectSvg(svg(`<text style="${style}">A</text>`))
    expect(result.ok ? "" : result.reason).toContain(reason)
    expect(result.ok ? "" : result.reason).not.toMatch(/https:|Jost/)
  })

  // A browser takes a <style> element's own text as its sheet; text inside a child element is not part of it, so a
  // child could hide a comment delimiter or a quote that would make this check skip a real @import.
  const evilImport = '@import "https://evil.example/x.css";'
  const allowedImport = `@import url('${fontUrl}');`
  test.each([
    ["an empty element inside a comment", `/*<style/>'*/${evilImport}`],
    ["a nested style sheet inside a comment", `/*<style>${evilImport}</style>*/`],
    ["an element whose text holds a quote", `/*<t>*/"</t>'*/${evilImport}`],
    ["an empty element after an allowed import", `${allowedImport}/*<style/>'*/${evilImport}`],
    ["an element whose text holds a quote after an allowed import", `${allowedImport}/*<t>*/"</t>'*/${evilImport}`],
    ["an element in another namespace", `<m:x xmlns:m="urn:x"/>${evilImport}`],
  ])("refuses a <style> element holding %s", (_name, sheet) => {
    const result = inspectSvg(svg(`<style>${sheet}</style>`))
    expect(result.ok).toBe(false)
    expect(result.ok ? "" : result.reason).toBe("it contains an element inside a <style> element")
  })
})

describe("saving an SVG with embedded images and font imports", () => {
  test("saves the bytes unchanged and says what the document embeds and imports, without provider text", async () => {
    const saved = await saveGeneratedImage("poster.svg", dir, POSTER_SVG, ["png", "svg"])

    expect(await readFile(saved.savedPath)).toEqual(POSTER_SVG)
    expect(saved.message).toContain(
      "The image is SVG, a vector document with viewBox 0 0 10 5 (vector units, not pixels). It embeds 2 raster images as " +
        "base64 data and imports 2 Google Fonts style sheets: a browser that opens the file directly fetches fonts " +
        "from Google (fonts.googleapis.com and fonts.gstatic.com).",
    )
    expect(saved.message).not.toMatch(/Jost|Poppins|base64,|iVBOR|\/9j/)
  })

  test("names one embedded image in the singular and no fonts when none are imported", async () => {
    const saved = await saveGeneratedImage("layer.svg", dir, images(1), ["svg"])

    expect(saved.message).toContain("(vector units, not pixels). It embeds 1 raster image as base64 data.")
    expect(saved.message).not.toContain("Google")
  })
})
