/** Count the public webhook's actual bytes before decoding/HMAC verification.
 * Content-Length is an early rejection hint. A stream exceeding the cap is
 * cancelled without awaiting a cloned/tee'd body's other branch. */
import { RequestBodyTooLargeError } from '@/lib/api/bounded-json'
export { RequestBodyTooLargeError } from '@/lib/api/bounded-json'

export async function readSignedDeliveryBody(request: Pick<Request, 'headers' | 'body'>, maxBytes: number): Promise<string> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError('Invalid signed delivery byte limit')
  const abandon = (stream: { cancel(): Promise<void> } | null | undefined) => {
    void stream?.cancel().catch(() => undefined)
  }
  const declared = request.headers.get('content-length')
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
    abandon(request.body)
    throw new RequestBodyTooLargeError()
  }
  const reader = request.body?.getReader()
  if (!reader) return ''
  // Request.text() replaces malformed UTF-8 and strips its BOM. Keep those
  // semantics, including multibyte code points split across stream chunks.
  const decoder = new TextDecoder('utf-8')
  let bytes = 0
  let text = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) {
        abandon(reader)
        throw new RequestBodyTooLargeError()
      }
      text += decoder.decode(value, { stream: true })
    }
    return text + decoder.decode()
  } finally {
    reader.releaseLock()
  }
}
