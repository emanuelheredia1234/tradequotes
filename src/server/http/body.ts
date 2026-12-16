import "server-only";
import { tooLarge } from "./errors";

/**
 * Reads a request body of at most `maxBytes`, failing with 413 as soon as more
 * arrives. `req.text()`, `req.arrayBuffer()` and `req.formData()` hold the
 * whole body in memory first, and a chunked request declares no length to
 * check beforehand, so one request could otherwise make the process buffer
 * as much as the client cares to send.
 */
export async function readBodyCapped(req: Request, maxBytes: number, message = "The request is too large."): Promise<Buffer> {
  if (Number(req.headers.get("content-length") ?? 0) > maxBytes) throw tooLarge(message);
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge(message);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
