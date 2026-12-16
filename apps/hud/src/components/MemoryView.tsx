import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Brain, Download, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import type { MemoryRecord } from "@openedith/contracts";
import { apiRequest, describeError, downloadApiJson } from "../lib/api";
import { formatDateTime, humanizeToken } from "../lib/format";
import type { ToastItem, ViewId } from "../lib/ui";

interface MemoryViewProps {
  onToast: (toast: Omit<ToastItem, "id">) => void;
  onNavigate: (view: ViewId) => void;
}

const KINDS = ["fact", "preference", "task_context", "summary"] as const;

export function MemoryView({ onToast, onNavigate }: MemoryViewProps) {
  const [memories, setMemories] = useState<MemoryRecord[]>([]);
  const [memoryEnabled, setMemoryEnabled] = useState<boolean | null>(null);
  const [appliedQuery, setAppliedQuery] = useState("");
  const [queryInput, setQueryInput] = useState("");
  const [kindFilter, setKindFilter] = useState("");
  const [newContent, setNewContent] = useState("");
  const [newKind, setNewKind] = useState<(typeof KINDS)[number]>("fact");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (appliedQuery.trim()) params.set("q", appliedQuery.trim());
      if (kindFilter) params.set("kind", kindFilter);
      const data = await apiRequest<{ memories: MemoryRecord[]; enabled: boolean }>(`/api/memory${params.size ? `?${params.toString()}` : ""}`);
      setMemories(data.memories);
      setMemoryEnabled(data.enabled);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setLoading(false);
    }
  }, [appliedQuery, kindFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function addMemory(event: FormEvent) {
    event.preventDefault();
    if (!newContent.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await apiRequest<{ memory: MemoryRecord }>("/api/memory", {
        method: "POST",
        body: { content: newContent.trim(), kind: newKind },
      });
      setNewContent("");
      onToast({ kind: "success", title: "Memory saved", message: "The fact is stored in your local OpenEdith database." });
      await load();
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setSaving(false);
    }
  }

  async function deleteMemory(memory: MemoryRecord) {
    setError(null);
    try {
      await apiRequest<{ deleted: boolean }>(`/api/memory/${encodeURIComponent(memory.id)}`, { method: "DELETE" });
      setMemories((current) => current.filter((item) => item.id !== memory.id));
      onToast({ kind: "success", title: "Memory deleted", message: "The record was removed from the local store." });
    } catch (caught) {
      setError(describeError(caught));
    }
  }

  async function clearAll() {
    if (!window.confirm("Delete every saved OpenEdith memory? This cannot be undone.")) return;
    setError(null);
    try {
      const data = await apiRequest<{ deleted: number }>("/api/memory", { method: "DELETE" });
      onToast({ kind: "success", title: "Memories cleared", message: `${data.deleted} record${data.deleted === 1 ? "" : "s"} deleted.` });
      await load();
    } catch (caught) {
      setError(describeError(caught));
    }
  }

  async function exportMemories() {
    try {
      await downloadApiJson("/api/memory/export", `openedith-memories-${new Date().toISOString().slice(0, 10)}.json`);
      onToast({ kind: "info", title: "Memory export prepared", message: "Check your downloads folder." });
    } catch (caught) {
      setError(describeError(caught));
    }
  }

  return (
    <div className="view-scroll">
      <div className="view-head">
        <div>
          <p className="eyebrow">PERSONAL CONTEXT</p>
          <h1>Memory</h1>
          <p className="view-lead">Saved facts, preferences, and task context. Retrieval is selective; every record can be deleted or exported.</p>
        </div>
        <div className="view-actions">
          <button className="btn btn--ghost" type="button" onClick={() => void exportMemories()}>
            <Download size={15} aria-hidden="true" /> Export JSON
          </button>
          <button className="btn btn--ghost" type="button" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={15} aria-hidden="true" className={loading ? "spin" : ""} /> Refresh
          </button>
        </div>
      </div>

      {memoryEnabled === false && (
        <div className="banner banner--warn" role="status">
          <Brain size={16} aria-hidden="true" />
          <div>
            <strong>Persistent memory is disabled.</strong> Existing records remain visible and deletable, but EDITH will not store new
            memories. You can change this in Settings → Memory &amp; privacy.
            <button className="link-btn" type="button" onClick={() => onNavigate("settings")}>
              Open settings
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="banner banner--error" role="alert">
          {error}
        </div>
      )}

      <div className="memory-layout">
        <section className="panel memory-add-panel" aria-labelledby="memory-add-title">
          <div className="panel-head">
            <h2 id="memory-add-title">Add a fact</h2>
            <span className="panel-tag">LOCAL ONLY</span>
          </div>
          <form className="form-stack" onSubmit={addMemory}>
            <label htmlFor="memory-content">What should EDITH remember?</label>
            <textarea
              id="memory-content"
              value={newContent}
              onChange={(event) => setNewContent(event.target.value)}
              placeholder="Example: I prefer concise answers and use metric units."
              rows={4}
              maxLength={2000}
              required
            />
            <div className="field-row">
              <div className="field">
                <label htmlFor="memory-kind">Kind</label>
                <select id="memory-kind" value={newKind} onChange={(event) => setNewKind(event.target.value as (typeof KINDS)[number])}>
                  {KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {humanizeToken(kind)}
                    </option>
                  ))}
                </select>
              </div>
              <button className="btn btn--primary align-end" type="submit" disabled={saving || !newContent.trim()}>
                <Plus size={15} aria-hidden="true" /> {saving ? "Saving…" : "Save memory"}
              </button>
            </div>
            <p className="field-hint">Do not store passwords, API keys, or other secrets in memory.</p>
          </form>
        </section>

        <section className="panel memory-list-panel" aria-labelledby="memory-list-title">
          <div className="panel-head">
            <h2 id="memory-list-title">Stored memories</h2>
            <span className="panel-count">{memories.length}</span>
          </div>
          <form
            className="memory-filters"
            onSubmit={(event) => {
              event.preventDefault();
              setAppliedQuery(queryInput);
            }}
          >
            <div className="input-with-icon grow">
              <Search size={15} aria-hidden="true" />
              <input
                type="search"
                aria-label="Search memories"
                placeholder="Search saved memories"
                value={queryInput}
                onChange={(event) => setQueryInput(event.target.value)}
              />
            </div>
            <select aria-label="Filter memory kind" value={kindFilter} onChange={(event) => setKindFilter(event.target.value)}>
              <option value="">All kinds</option>
              {KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {humanizeToken(kind)}
                </option>
              ))}
            </select>
            <button className="btn btn--ghost" type="submit">
              Search
            </button>
          </form>

          {loading ? (
            <p className="empty-state">Loading memories…</p>
          ) : memories.length === 0 ? (
            <div className="empty-state">
              <Brain size={26} aria-hidden="true" />
              <strong>{appliedQuery || kindFilter ? "No memories match this filter." : "No memories saved yet."}</strong>
              <p>Use “Remember this…” in chat or add a fact here. Only relevant memories are retrieved for a request.</p>
            </div>
          ) : (
            <ul className="memory-list">
              {memories.map((memory) => (
                <li key={memory.id} className="memory-item">
                  <div className="memory-item-head">
                    <span className={`kind-badge kind-badge--${memory.kind}`}>{humanizeToken(memory.kind)}</span>
                    <span className="muted-small">{humanizeToken(memory.source)} · {formatDateTime(memory.updatedAt)}</span>
                    <button
                      className="icon-btn icon-btn--danger"
                      type="button"
                      aria-label={`Delete memory: ${memory.content.slice(0, 60)}`}
                      onClick={() => void deleteMemory(memory)}
                    >
                      <Trash2 size={15} aria-hidden="true" />
                    </button>
                  </div>
                  <p className="memory-content">{memory.content}</p>
                  {memory.sensitive && <span className="sensitive-tag">Marked sensitive</span>}
                </li>
              ))}
            </ul>
          )}

          <div className="danger-zone">
            <div>
              <strong>Delete all memories</strong>
              <p className="field-hint">Removes all local records and clears the retrieval source. External provider logs or backups are outside OpenEdith’s control.</p>
            </div>
            <button className="btn btn--danger-ghost" type="button" onClick={() => void clearAll()} disabled={memories.length === 0 && !appliedQuery}>
              <Trash2 size={15} aria-hidden="true" /> Clear all
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
