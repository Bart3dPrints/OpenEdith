import { describe, expect, it } from "vitest";
import { SseParser, consumeSse, parseSseJson, type SseMessage } from "./sse";

describe("SseParser", () => {
  it("parses events split across arbitrary chunks", () => {
    const parser = new SseParser();
    const messages: SseMessage[] = [];
    messages.push(...parser.feed('data: {"event":"delta","da'));
    messages.push(...parser.feed('ta":{"text":"Hel'));
    messages.push(...parser.feed('lo"}}\n'));
    expect(messages).toEqual([]);
    messages.push(...parser.feed("\n"));
    expect(messages).toHaveLength(1);
    expect(parseSseJson<{ event: string; data: { text: string } }>(messages[0]!)).toEqual({ event: "delta", data: { text: "Hello" } });
  });

  it("handles CRLF, comments, event names, ids, and multi-line data", () => {
    const parser = new SseParser();
    const messages = parser.feed(": ping\r\nid: 42\r\nevent: custom\r\ndata: line one\r\ndata: line two\r\n\r\n");
    expect(messages).toEqual([{ id: "42", event: "custom", data: "line one\nline two" }]);
  });

  it("dispatches multiple events from one chunk and ignores empty frames", () => {
    const parser = new SseParser();
    const messages = parser.feed('data: {"n":1}\n\ndata: {"n":2}\n\n\n');
    expect(messages.map((m) => m.data)).toEqual(['{"n":1}', '{"n":2}']);
  });

  it("flushes a trailing event without a final blank line", () => {
    const parser = new SseParser();
    expect(parser.feed("data: tail")).toEqual([]);
    expect(parser.flush()).toEqual([{ event: undefined, id: undefined, data: "tail" }]);
  });

  it("returns null JSON for malformed or empty data", () => {
    expect(parseSseJson({ data: "not json" })).toBeNull();
    expect(parseSseJson({ data: "   " })).toBeNull();
    expect(parseSseJson<{ ok: boolean }>({ data: '{"ok":true}' })).toEqual({ ok: true });
  });
});

describe("consumeSse", () => {
  it("consumes a fetch stream with chunk boundaries and invokes the callback in order", async () => {
    const encoder = new TextEncoder();
    const chunks = ['data: {"n":1}\n', "\ndata: {\"n\":", '2}\n\n'];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    const response = new Response(stream, { headers: { "content-type": "text/event-stream" } });
    const seen: string[] = [];
    await consumeSse(response, (message) => seen.push(message.data));
    expect(seen).toEqual(['{"n":1}', '{"n":2}']);
  });
});
