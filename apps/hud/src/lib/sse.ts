export interface SseMessage {
  event?: string;
  id?: string;
  data: string;
}

/**
 * Incremental Server-Sent Events parser. It accepts arbitrary chunk boundaries,
 * LF or CRLF line endings, comments, multi-line data fields, and event/id fields.
 */
export class SseParser {
  private buffer = "";
  private eventName: string | undefined;
  private eventId: string | undefined;
  private dataLines: string[] = [];

  feed(chunk: string): SseMessage[] {
    this.buffer += chunk;
    const messages: SseMessage[] = [];
    let newline: number;
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, "");
      this.buffer = this.buffer.slice(newline + 1);
      const message = this.processLine(line);
      if (message) messages.push(message);
    }
    return messages;
  }

  flush(): SseMessage[] {
    const messages: SseMessage[] = [];
    if (this.buffer.length > 0) {
      const line = this.buffer.replace(/\r$/, "");
      this.buffer = "";
      const message = this.processLine(line);
      if (message) messages.push(message);
    }
    const final = this.dispatch();
    if (final) messages.push(final);
    return messages;
  }

  private processLine(line: string): SseMessage | null {
    if (line === "") return this.dispatch();
    if (line.startsWith(":")) return null;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") this.dataLines.push(value);
    else if (field === "event") this.eventName = value;
    else if (field === "id") this.eventId = value;
    // `retry` is accepted but not used by the fetch-stream consumers.
    return null;
  }

  private dispatch(): SseMessage | null {
    if (this.dataLines.length === 0 && !this.eventName && this.eventId === undefined) return null;
    const message: SseMessage = {
      data: this.dataLines.join("\n"),
      event: this.eventName,
      id: this.eventId,
    };
    this.dataLines = [];
    this.eventName = undefined;
    this.eventId = undefined;
    return message;
  }
}

export function parseSseJson<T>(message: SseMessage): T | null {
  const raw = message.data.trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function consumeSse(
  response: Response,
  onMessage: (message: SseMessage) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (!response.body) throw new Error("The server returned an empty event stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  try {
    for (;;) {
      if (signal?.aborted) break;
      const { done, value } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      for (const message of parser.feed(text)) onMessage(message);
    }
    const tail = decoder.decode();
    if (tail) for (const message of parser.feed(tail)) onMessage(message);
    for (const message of parser.flush()) onMessage(message);
  } finally {
    try {
      await reader.cancel();
    } catch {
      // The stream may already be closed.
    }
    reader.releaseLock();
  }
}
