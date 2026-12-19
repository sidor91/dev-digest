/** Raised when an artifact archive is larger than the caller's byte cap. Callers match on `code`. */
export class ArtifactTooLargeError extends Error {
  readonly code = 'artifact_too_large';

  constructor(readonly maxBytes: number) {
    super(`Artifact is larger than the ${maxBytes}-byte limit`);
    this.name = 'ArtifactTooLargeError';
  }
}

/**
 * Read a response body into one buffer, stopping as soon as it is known to exceed `maxBytes`: first
 * from the declared length (the body is cancelled unread), then from the bytes received so far.
 */
export async function readCappedBody(
  body: ReadableStream<Uint8Array> | null,
  declaredLength: number | null,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!body) return new Uint8Array(0);
  if (declaredLength !== null && declaredLength > maxBytes) {
    await body.cancel();
    throw new ArtifactTooLargeError(maxBytes);
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new ArtifactTooLargeError(maxBytes);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** `Content-Length` as a non-negative integer, or `null` when absent or not a number. */
export function declaredLength(header: string | number | undefined): number | null {
  if (header === undefined) return null;
  const n = Number(header);
  return Number.isInteger(n) && n >= 0 ? n : null;
}
