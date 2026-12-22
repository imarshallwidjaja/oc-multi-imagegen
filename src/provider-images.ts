// Load one item at a time so a bad entry cannot discard its siblings or start concurrent downloads.
export type ProviderImages = {
  images: Array<() => Uint8Array | Promise<Uint8Array>>
  report: string
  // A text file the provider requires to be kept with the images, such as Gemini's Search Suggestions. It is saved
  // unmodified beside the first saved image, named after it with `suffix`, and `describe` adds the saved path and the
  // display obligation to the message. It is not an image and is not listed in outputs.
  companion?: Companion
}

export type Companion = { suffix: ".search.html"; text: string; describe: (savedPath: string) => string }

// Buffer.from accepts non-string objects and silently ignores malformed base64, even after padding.
export function decodeImage(value: unknown, missing: string): Uint8Array {
  if (typeof value !== "string" || !value) throw new Error(missing)
  const text = value.replace(/\s/g, "")
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0
  const length = text.length - padding
  if (!length || length % 4 === 1 || (padding && text.length % 4) || /[^A-Za-z0-9+/]/.test(text.slice(0, length))) {
    throw new Error("Invalid base64 image data.")
  }
  return Buffer.from(text, "base64")
}

// Plain provider prose for a message: short, from a restricted character set without slashes, quotes or markup, and
// without anything that looks like a credential or opaque token. Text that fails is dropped, never cut.
export function isPlainText(text: unknown, maxLength: number, secret?: string): text is string {
  return (
    typeof text === "string" &&
    text.length <= maxLength &&
    /^[A-Za-z0-9 ,.'():;-]+$/.test(text) &&
    !/(?:\S{32}|bearer|sk-|token|password|secret|api[ -]?key)/i.test(text) &&
    !(secret && text.includes(secret))
  )
}

// Report only known settings with constrained values. Never serialize native records, IDs or URLs.
export function providerReport(settings: unknown, warnings: unknown, secret?: string): string {
  const notes: string[] = []
  if (settings && typeof settings === "object" && !Array.isArray(settings)) {
    const fields = settings as Record<string, unknown>
    const values: string[] = []
    const add = (key: string, value: unknown, allowed: RegExp) => {
      if (typeof value === "string" && allowed.test(value)) values.push(`${key} ${value}`)
    }
    add("size", fields.size, /^(?:[1-9]\d{0,5}x[1-9]\d{0,5}|auto)$/)
    add("quality", fields.quality, /^(?:auto|low|medium|high|xhigh|standard|hd)$/)
    add("background", fields.background, /^(?:opaque|transparent|auto)$/)
    add("format", fields.outputFormat ?? fields.output_format, /^(?:png|jpeg|webp|gif|svg)$/)
    if (values.length) notes.push(`Provider reported: ${values.join(", ")}.`)
  }
  if (Array.isArray(warnings)) {
    // Keep short plain-language warnings. Drop links, credentials, opaque tokens and structured payloads.
    for (const text of warnings.slice(0, 4)) {
      if (isPlainText(text, 160, secret)) {
        notes.push(`Provider warning: ${JSON.stringify(text)}`)
      } else notes.push("Provider warning omitted.")
    }
    if (warnings.length > 4) notes.push(`${warnings.length - 4} more provider warnings omitted.`)
  }
  return notes.join(" ")
}
