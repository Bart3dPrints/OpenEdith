import type { MemoryRecord } from "@openedith/contracts";
import { AppError } from "../core/errors";
import type { Logger } from "../core/logger";
import type { SettingsService } from "../settings/service";
import type { AppDatabase } from "../storage/database";

const SECRET_LIKE = [
  /\b(sk-[A-Za-z0-9_-]{12,}|nvapi-[A-Za-z0-9_-]{8,}|gsk_[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{12,}|AIza[A-Za-z0-9_-]{20,})\b/,
  /\b(password|passcode|api[_-]?key|secret|token)\s*[:=]\s*\S+/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

const STOP_WORDS = new Set([
  "the", "and", "for", "that", "this", "with", "have", "from", "what", "about", "does", "did", "are", "was", "were", "you", "your", "yourself", "please", "remember", "forget", "tell", "me", "my", "mine", "our", "can", "could", "would", "should", "into", "when", "where", "which", "who", "how", "why", "not", "but", "all", "any", "his", "her", "their", "its", "it's", "i'm", "i've", "i'd", "i'll", "there", "then", "than", "them", "they", "she", "he", "him", "been", "being", "is", "am", "be", "do", "of", "to", "in", "on", "at", "by", "or", "an", "a", "is", "it",
]);

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, " ")
    .split(/\s+/)
    .map((word) => word.replace(/^['-]+|['-]+$/g, ""))
    .filter((word) => word.length >= 3 && !STOP_WORDS.has(word));
}

function looksLikeSecret(text: string): boolean {
  return SECRET_LIKE.some((pattern) => pattern.test(text));
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface MemoryCommandResult {
  handled: boolean;
  response: string;
}

export class MemoryService {
  constructor(
    private readonly db: AppDatabase,
    private readonly settings: SettingsService,
    private readonly logger?: Logger,
  ) {}

  isEnabled(): boolean {
    return this.settings.get().memoryEnabled;
  }

  remember(content: string, kind: MemoryRecord["kind"] = "fact", source: MemoryRecord["source"] = "explicit"): MemoryRecord {
    const clean = content.trim().replace(/\s+/g, " ");
    if (clean.length < 2) throw new AppError("empty_memory", "There is nothing to remember.", 422);
    if (clean.length > 2000) throw new AppError("memory_too_long", "That memory is too long. Keep it under 2000 characters.", 422);
    if (looksLikeSecret(clean)) {
      throw new AppError("sensitive_memory_rejected", "I will not store passwords, API keys, tokens, or private keys in memory.", 422);
    }
    if (!this.isEnabled()) {
      throw new AppError("memory_disabled", "Persistent memory is disabled in settings.", 409);
    }
    const record = this.db.addMemory({ kind, content: clean, source, sensitive: false });
    this.logger?.info("memory saved", { id: record.id, kind });
    return record;
  }

  list(options: { q?: string; kind?: string; limit?: number } = {}): MemoryRecord[] {
    return this.db.listMemories(options);
  }

  delete(id: string): boolean {
    return this.db.deleteMemory(id);
  }

  clear(): number {
    return this.db.clearMemories();
  }

  export(): { exportedAt: string; memories: MemoryRecord[] } {
    return { exportedAt: new Date().toISOString(), memories: this.db.listMemories({ limit: 500 }) };
  }

  /** Lightweight keyword retrieval. Only relevant saved memories are passed to models. */
  retrieve(query: string, limit = 6): MemoryRecord[] {
    if (!this.settings.get().memoryEnabled) return [];
    const all = this.db.listMemories({ limit: 500 });
    if (all.length === 0) return [];
    const queryTokens = tokens(query);
    const now = Date.now();
    const scored = all
      .map((memory) => {
        const haystack = memory.content.toLowerCase();
        const memoryTokens = new Set(tokens(memory.content));
        let score = 0;
        for (const token of queryTokens) {
          if (memoryTokens.has(token)) score += 4;
          else if (haystack.includes(token)) score += 2;
          else if (token.length >= 5) {
            for (const candidate of memoryTokens) {
              if (candidate.length >= 5 && (candidate.startsWith(token.slice(0, 4)) || token.startsWith(candidate.slice(0, 4)))) {
                score += 1;
                break;
              }
            }
          }
        }
        // Preference and recency boosts only break ties between relevant memories; they never make an unrelated memory relevant.
        if (score > 0) {
          if (memory.kind === "preference") score += 0.25;
          const ageDays = Math.max(0, (now - Date.parse(memory.updatedAt)) / 86_400_000);
          score += Math.max(0, 1 - ageDays / 365) * 0.25;
        }
        return { memory, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || b.memory.updatedAt.localeCompare(a.memory.updatedAt));
    return scored.slice(0, limit).map((item) => item.memory);
  }

  formatForPrompt(memories: MemoryRecord[]): string {
    if (memories.length === 0) return "";
    return memories.map((memory, index) => `${index + 1}. [${memory.kind}] ${memory.content}`).join("\n");
  }

  /** Handles explicit memory commands before a model call, so they work even when cloud AI is offline. */
  handleCommand(text: string): MemoryCommandResult {
    const raw = text.trim();
    const lower = raw.toLowerCase();

    const rememberMatch = raw.match(/^(?:please\s+)?remember(?:\s*[:,]\s*|\s+)(?:this|that)?\s*[:,]?\s*(.+)$/i);
    if (rememberMatch && !/^remember\s+(?:this|that)\??$/i.test(raw)) {
      const content = rememberMatch[1]!.trim();
      const kind: MemoryRecord["kind"] = /\b(prefer|preference|favorite|favourite|like|dislike|call me|my name)\b/i.test(content) ? "preference" : "fact";
      if (!this.isEnabled()) {
        return { handled: true, response: "Persistent memory is disabled in settings. Enable “Persistent memory” to let me save that." };
      }
      if (looksLikeSecret(content)) {
        return { handled: true, response: "I will not store passwords, API keys, tokens, or private keys in memory." };
      }
      try {
        const saved = this.remember(content, kind);
        return { handled: true, response: `Saved to memory (${saved.kind}): ${saved.content}` };
      } catch (error) {
        return { handled: true, response: error instanceof Error ? error.message : "I could not save that memory." };
      }
    }
    if (/^(?:please\s+)?remember\s+(?:this|that)\??[.!]?$/i.test(raw)) {
      return { handled: true, response: "Tell me what to remember, for example: “Remember this: I prefer tea.”" };
    }

    if (/^(?:what do you remember(?: about me)?|what have you remembered|list (?:my )?memories)\??[.!]?$/i.test(raw)) {
      if (!this.isEnabled()) return { handled: true, response: "Persistent memory is disabled in settings, so I am not keeping saved facts." };
      const memories = this.list({ limit: 20 });
      if (memories.length === 0) return { handled: true, response: "I do not have any saved memories yet. Say “Remember this: …” to add one." };
      const lines = memories.map((memory) => `• ${memory.content}`).join("\n");
      return { handled: true, response: `Here is what I remember:\n${lines}` };
    }

    const dontMatch = raw.match(/^(?:do not|don't|never)\s+remember(?:\s*[:,]\s*|\s+)(?:this|that)?\s*[:,]?\s*(.*)$/i);
    if (dontMatch) {
      const content = (dontMatch[1] ?? "").trim();
      if (looksLikeSecret(raw)) return { handled: true, response: "I will not store that, and I have nothing to forget." };
      if (!this.isEnabled()) return { handled: true, response: "Persistent memory is already disabled. I will not remember that." };
      if (content) {
        const removed = this.db.deleteMemoriesMatching(content);
        return {
          handled: true,
          response: removed > 0 ? `Forgotten. I deleted ${removed} matching memor${removed === 1 ? "y" : "ies"}.` : "I will not remember that. No matching saved memory was found.",
        };
      }
      const recent = this.list({ limit: 1 });
      if (recent[0]) {
        this.delete(recent[0].id);
        return { handled: true, response: `Forgotten: “${recent[0].content}”.` };
      }
      return { handled: true, response: "I will not remember that. There are no saved memories to delete." };
    }

    const forgetMatch = raw.match(/^(?:please\s+)?(?:forget|delete)(?:\s*[:,]\s*|\s+)(?:this|that|the memory about)?\s*[:,]?\s*(.+)$/i);
    if (forgetMatch) {
      if (!this.isEnabled()) return { handled: true, response: "Persistent memory is disabled, so there is nothing to forget." };
      const content = forgetMatch[1]!.trim().replace(/^["']|["']$/g, "");
      if (/^this\??[.!]?$/i.test(content) || /^that\??[.!]?$/i.test(content)) {
        const recent = this.list({ limit: 1 });
        if (!recent[0]) return { handled: true, response: "There are no saved memories to forget." };
        this.delete(recent[0].id);
        return { handled: true, response: `Forgotten: “${recent[0].content}”.` };
      }
      const matches = this.list({ q: content, limit: 20 });
      let removed = 0;
      for (const match of matches) if (this.delete(match.id)) removed++;
      if (removed === 0) {
        const terms = tokens(content);
        if (terms.length > 0) {
          const recent = this.list({ limit: 100 }).filter((memory) => terms.some((term) => new RegExp(escapeRegex(term), "i").test(memory.content)));
          for (const match of recent) if (this.delete(match.id)) removed++;
        }
      }
      return {
        handled: true,
        response: removed > 0 ? `Forgotten. I deleted ${removed} matching memor${removed === 1 ? "y" : "ies"}.` : `I could not find a saved memory containing “${content}”. Nothing was deleted.`,
      };
    }

    if (lower === "memory status" || lower === "what are your memory settings") {
      const s = this.settings.get();
      return { handled: true, response: `Persistent memory is ${s.memoryEnabled ? "enabled" : "disabled"}. Relevant memories shared with cloud models: ${s.memoryShareWithCloud ? "on" : "off"}. Automatic fact extraction: ${s.memoryAutoExtract ? "on" : "off"}. Saved memories: ${this.list({ limit: 500 }).length}.` };
    }

    return { handled: false, response: "" };
  }
}
