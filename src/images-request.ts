import { decodeImage, type ProviderImages, providerReport } from "./provider-images"

type ImagesRequest = {
  // Names the backend in error messages.
  label: string
  url: string
  headers: Record<string, string>
  body: unknown
  signal: AbortSignal
  // Removed from an error body before it is reported.
  secret: string
  // Plugin-authored advice appended to a failure, chosen from the complete redacted body before it is cut short. It
  // must not quote the body.
  adviseOnFailure?: (body: string) => string | undefined
}

const MAX_ERROR_DETAIL = 500

// OpenAI and Codex return base64 in data[].b64_json. Nothing is retried.
export async function postImagesRequest(request: ImagesRequest): Promise<ProviderImages> {
  const res = await fetch(request.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...request.headers },
    body: JSON.stringify(request.body),
    signal: request.signal,
  })
  if (!res.ok) {
    // An unreadable error body is reported without detail, unless the call was cancelled while it was read.
    const body = await res.text().catch(() => "")
    request.signal.throwIfAborted()
    const detail = request.secret ? body.replaceAll(request.secret, "[redacted]") : body
    const advice = request.adviseOnFailure?.(detail)
    throw new Error(
      `${request.label} images request failed: ${res.status} ${detail.slice(0, MAX_ERROR_DETAIL)}${advice ? `\n${advice}` : ""}`,
    )
  }
  const text = await res.text()
  request.signal.throwIfAborted()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    // The parser's message quotes the body, so only the fact is reported.
    throw new Error(`${request.label} images endpoint returned a response that is not JSON; nothing was saved`)
  }
  const body = parsed as { data?: unknown; warnings?: unknown } | null
  const missing = `no image returned by ${request.label} images endpoint`
  const report = providerReport(body, body?.warnings, request.secret)
  if (!Array.isArray(body?.data) || !body.data.length) throw new Error(report ? `${missing}. ${report}` : missing)
  const invalid = body.data.length === 1 ? missing : "Missing or invalid b64_json."
  return {
    images: body.data.map((item) => () => decodeImage(item?.b64_json, invalid)),
    report,
  }
}
