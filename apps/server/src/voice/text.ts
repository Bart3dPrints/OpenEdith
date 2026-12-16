/** Normalizes a transcript or wake phrase for tolerant matching. */
export function normalizeTranscript(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractBase64(input: string): { buffer: Buffer; bytes: number } {
  const comma = input.indexOf(",");
  const raw = input.startsWith("data:") && comma >= 0 ? input.slice(comma + 1) : input;
  const cleaned = raw.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 === 1) {
    throw new Error("Invalid base64 audio payload");
  }
  const buffer = Buffer.from(cleaned, "base64");
  return { buffer, bytes: buffer.byteLength };
}
