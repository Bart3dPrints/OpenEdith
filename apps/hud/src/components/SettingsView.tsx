import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  Check,
  Download,
  Plus,
  RotateCcw,
  Save,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import {
  VOICE_PRESETS,
  type ProviderModel,
  type SettingKey,
  type SettingMeta,
  type Settings,
  type ToolDescriptor,
} from "@openedith/contracts";
import { apiRequest, describeError, tauriInvoke } from "../lib/api";
import { displayModelName, humanizeToken } from "../lib/format";
import type { SettingsEnvelope, ToastItem } from "../lib/ui";

interface SettingsViewProps {
  envelope: SettingsEnvelope | null;
  isTauri: boolean;
  onPatch: (patch: Partial<Settings>) => Promise<Settings>;
  onReset: () => Promise<Settings>;
  onExport: () => Promise<void>;
  onToast: (toast: Omit<ToastItem, "id">) => void;
}

interface ControlProps<T> {
  value: T;
  disabled: boolean;
  onCommit: (next: T) => Promise<void>;
}

function useSyncedState<T>(value: T): [T, React.Dispatch<React.SetStateAction<T>>] {
  const key = JSON.stringify(value);
  const [draft, setDraft] = useState<T>(value);
  useEffect(() => {
    setDraft(value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return [draft, setDraft];
}

function ToggleControl({ value, disabled, onCommit, labelledBy }: ControlProps<boolean> & { labelledBy: string }) {
  const [busy, setBusy] = useState(false);
  async function toggle() {
    if (busy) return;
    setBusy(true);
    try {
      await onCommit(!value);
    } catch {
      // The parent shows the server error; the switch reflects server state.
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      aria-labelledby={labelledBy}
      className={`switch ${value ? "switch--on" : ""}`}
      onClick={() => void toggle()}
      disabled={disabled || busy}
    >
      <span className="switch-knob" aria-hidden="true" />
      <span className="switch-text">{value ? "On" : "Off"}</span>
    </button>
  );
}

function SelectControl({ value, options, disabled, onCommit, labelledBy }: ControlProps<string> & { options: readonly string[]; labelledBy: string }) {
  const [busy, setBusy] = useState(false);
  async function change(next: string) {
    if (next === value) return;
    setBusy(true);
    try {
      await onCommit(next);
    } catch {
      // Parent shows the error.
    } finally {
      setBusy(false);
    }
  }
  return (
    <select aria-labelledby={labelledBy} value={value} onChange={(event) => void change(event.target.value)} disabled={disabled || busy}>
      {!options.includes(value) && <option value={value}>{humanizeToken(value)}</option>}
      {options.map((option) => (
        <option key={option} value={option}>
          {humanizeToken(option)}
        </option>
      ))}
    </select>
  );
}

function TextControl({
  value,
  disabled,
  onCommit,
  labelledBy,
  placeholder,
  maxLength,
}: ControlProps<string> & { labelledBy: string; placeholder?: string; maxLength?: number }) {
  const [draft, setDraft] = useSyncedState(value);
  const [busy, setBusy] = useState(false);
  const lastCommittedRef = useRef(value);
  useEffect(() => {
    lastCommittedRef.current = value;
  }, [value]);
  async function commit() {
    if (busy || draft === value || draft === lastCommittedRef.current) return;
    const next = draft;
    lastCommittedRef.current = next;
    setBusy(true);
    try {
      await onCommit(next);
    } catch {
      lastCommittedRef.current = value;
      setDraft(value);
    } finally {
      setBusy(false);
    }
  }
  return (
    <input
      type="text"
      aria-labelledby={labelledBy}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          void commit();
          (event.target as HTMLInputElement).blur();
        }
      }}
      placeholder={placeholder}
      maxLength={maxLength}
      disabled={disabled || busy}
    />
  );
}

function SliderControl({
  value,
  min,
  max,
  step,
  disabled,
  onCommit,
  labelledBy,
}: ControlProps<number> & { min: number; max: number; step: number; labelledBy: string }) {
  const [draft, setDraft] = useSyncedState(value);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const lastCommittedRef = useRef(value);
  useEffect(() => {
    lastCommittedRef.current = value;
  }, [value]);
  async function commit() {
    if (busyRef.current) return;
    const next = Number(draft);
    if (!Number.isFinite(next) || next === value || next === lastCommittedRef.current) return;
    const clamped = Math.min(max, Math.max(min, next));
    lastCommittedRef.current = clamped;
    busyRef.current = true;
    setBusy(true);
    try {
      await onCommit(clamped);
    } catch {
      lastCommittedRef.current = value;
      setDraft(value);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="slider-control">
      <input
        type="range"
        aria-labelledby={labelledBy}
        min={min}
        max={max}
        step={step}
        value={Number.isFinite(Number(draft)) ? Number(draft) : value}
        onChange={(event) => setDraft(Number(event.target.value))}
        onPointerUp={() => void commit()}
        onKeyUp={() => void commit()}
        onBlur={() => void commit()}
        disabled={disabled || busy}
      />
      <output className="slider-value" aria-live="off">
        {Number.isInteger(step) ? Math.round(Number(draft)) : Number(draft).toFixed(2)}
      </output>
    </div>
  );
}

function TagsControl({ value, disabled, onCommit, labelledBy }: ControlProps<string[]> & { labelledBy: string }) {
  const [tags, setTags] = useSyncedState(Array.isArray(value) ? value : []);
  const [input, setInput] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function apply(next: string[], successMessage?: string) {
    const previous = tags;
    setTags(next);
    setBusy(true);
    setLocalError(null);
    try {
      await onCommit(next);
      if (successMessage) setLocalError(null);
    } catch (caught) {
      setTags(previous);
      setLocalError(describeError(caught));
    } finally {
      setBusy(false);
    }
  }

  async function addTag() {
    const tag = input.trim();
    if (tag.length < 2) {
      setLocalError("Wake phrases must be at least 2 characters.");
      return;
    }
    if (tag.length > 40) {
      setLocalError("Wake phrases must be 40 characters or fewer.");
      return;
    }
    if (tags.some((item) => item.toLowerCase() === tag.toLowerCase())) {
      setLocalError("That wake phrase already exists.");
      return;
    }
    if (tags.length >= 5) {
      setLocalError("A maximum of 5 wake phrases is supported.");
      return;
    }
    setInput("");
    await apply([...tags, tag]);
  }

  async function removeTag(tag: string) {
    if (tags.length <= 1) {
      setLocalError("At least one wake phrase is required.");
      return;
    }
    await apply(tags.filter((item) => item !== tag));
  }

  return (
    <div className="tags-control">
      <div className="tag-editor" aria-labelledby={labelledBy}>
        {tags.map((tag) => (
          <span key={tag} className="editable-tag">
            {tag}
            <button type="button" aria-label={`Remove wake phrase ${tag}`} onClick={() => void removeTag(tag)} disabled={disabled || busy}>
              <X size={12} aria-hidden="true" />
            </button>
          </span>
        ))}
      </div>
      <div className="tag-add-row">
        <input
          type="text"
          aria-label="Add a wake phrase"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void addTag();
            }
          }}
          placeholder="Add phrase, e.g. Hello Edith"
          maxLength={40}
          disabled={disabled || busy}
        />
        <button className="btn btn--ghost btn--small" type="button" onClick={() => void addTag()} disabled={disabled || busy || !input.trim()}>
          <Plus size={14} aria-hidden="true" /> Add
        </button>
      </div>
      {localError && (
        <p className="form-error" role="alert">
          {localError}
        </p>
      )}
    </div>
  );
}

function KeyValueControl({ value, disabled, onCommit }: ControlProps<Record<string, string>>) {
  const initialRows = useCallback(
    (record: Record<string, string>) => Object.entries(record ?? {}).map(([key, val]) => ({ key, value: val })),
    [],
  );
  const [rows, setRows] = useState(() => initialRows(value ?? {}));
  const valueKey = JSON.stringify(value ?? {});
  useEffect(() => {
    setRows(initialRows(value ?? {}));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valueKey]);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  function rowsToRecord(list: Array<{ key: string; value: string }>): Record<string, string> {
    const record: Record<string, string> = {};
    for (const row of list) {
      const key = row.key.trim();
      if (key) record[key] = row.value.trim();
    }
    return record;
  }

  async function saveRows(nextRows = rows) {
    setBusy(true);
    setLocalError(null);
    try {
      await onCommit(rowsToRecord(nextRows));
    } catch (caught) {
      setLocalError(describeError(caught));
    } finally {
      setBusy(false);
    }
  }

  async function removeRow(index: number) {
    const nextRows = rows.filter((_, i) => i !== index);
    setRows(nextRows);
    await saveRows(nextRows);
  }

  return (
    <div className="keyvalue-control">
      {rows.length === 0 && <p className="field-hint">No pronunciation overrides. Example: EDITH → EE-dith.</p>}
      {rows.map((row, index) => (
        <div key={index} className="keyvalue-row">
          <input
            type="text"
            aria-label={`Pronunciation word ${index + 1}`}
            value={row.key}
            placeholder="Word, e.g. EDITH"
            maxLength={80}
            onChange={(event) => setRows((current) => current.map((item, i) => (i === index ? { ...item, key: event.target.value } : item)))}
            disabled={disabled || busy}
          />
          <span className="keyvalue-arrow" aria-hidden="true">
            →
          </span>
          <input
            type="text"
            aria-label={`Pronunciation respelling ${index + 1}`}
            value={row.value}
            placeholder="Respell, e.g. EE-dith"
            maxLength={120}
            onChange={(event) => setRows((current) => current.map((item, i) => (i === index ? { ...item, value: event.target.value } : item)))}
            disabled={disabled || busy}
          />
          <button
            className="icon-btn icon-btn--danger"
            type="button"
            aria-label={`Remove pronunciation override ${row.key || index + 1}`}
            onClick={() => void removeRow(index)}
            disabled={disabled || busy}
          >
            <Trash2 size={14} aria-hidden="true" />
          </button>
        </div>
      ))}
      <div className="inline-actions">
        <button className="btn btn--ghost btn--small" type="button" onClick={() => setRows((current) => [...current, { key: "", value: "" }])} disabled={disabled || busy}>
          <Plus size={14} aria-hidden="true" /> Add override
        </button>
        <button className="btn btn--primary btn--small" type="button" onClick={() => void saveRows()} disabled={disabled || busy}>
          <Save size={14} aria-hidden="true" /> {busy ? "Saving…" : "Save pronunciations"}
        </button>
      </div>
      {localError && (
        <p className="form-error" role="alert">
          {localError}
        </p>
      )}
    </div>
  );
}

interface ModelOption {
  value: string;
  label: string;
}

function ModelControl({
  value,
  options,
  disabled,
  onCommit,
  hint,
}: ControlProps<string> & { options: ModelOption[]; hint?: string }) {
  const [customOpen, setCustomOpen] = useState(false);
  const known = options.some((option) => option.value === value);
  const [customValue, setCustomValue] = useState(known ? "" : value);
  const [localError, setLocalError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function commitValue(next: string) {
    if (!next) {
      setLocalError("Enter a value first.");
      return;
    }
    setBusy(true);
    setLocalError(null);
    try {
      await onCommit(next);
      setCustomOpen(false);
      setCustomValue("");
    } catch (caught) {
      setLocalError(describeError(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="model-control">
      <select
        aria-label="Select option"
        value={customOpen ? "__custom__" : value}
        onChange={(event) => {
          const selected = event.target.value;
          if (selected === "__custom__") {
            setCustomOpen(true);
            setCustomValue(known ? "" : value);
            setLocalError(null);
          } else {
            setCustomOpen(false);
            setLocalError(null);
            void commitValue(selected);
          }
        }}
        disabled={disabled || busy}
      >
        {!known && !customOpen && <option value={value}>{value ? `${value} (not in current catalog)` : "Not selected"}</option>}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
        <option value="__custom__">Custom value…</option>
      </select>
      {customOpen && (
        <div className="tag-add-row">
          <input
            type="text"
            aria-label="Custom value"
            value={customValue}
            onChange={(event) => setCustomValue(event.target.value)}
            placeholder="provider:model or voice id"
            maxLength={240}
            disabled={disabled || busy}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void commitValue(customValue.trim());
              }
            }}
          />
          <button className="btn btn--primary btn--small" type="button" onClick={() => void commitValue(customValue.trim())} disabled={disabled || busy || !customValue.trim()}>
            Use
          </button>
          <button className="btn btn--ghost btn--small" type="button" onClick={() => setCustomOpen(false)} disabled={busy}>
            Cancel
          </button>
        </div>
      )}
      {hint && <p className="field-hint">{hint}</p>}
      {localError && (
        <p className="form-error" role="alert">
          {localError}
        </p>
      )}
    </div>
  );
}

function SettingRow({
  meta,
  settings,
  models,
  isTauri,
  onCommit,
  onLaunchAtLogin,
}: {
  meta: SettingMeta;
  settings: Settings;
  models: ProviderModel[];
  isTauri: boolean;
  onCommit: (key: SettingKey, value: unknown) => Promise<void>;
  onLaunchAtLogin: (value: boolean) => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const value = settings[meta.key] as unknown;
  const valueKey = JSON.stringify(value);
  const labelId = `setting-label-${meta.key}`;

  async function commit(next: unknown) {
    if (JSON.stringify(next) === valueKey) return;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      if (meta.key === "launchAtLogin") {
        await onLaunchAtLogin(Boolean(next));
      } else {
        await onCommit(meta.key, next);
      }
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1800);
    } catch (caught) {
      setError(describeError(caught));
      throw caught;
    } finally {
      setSaving(false);
    }
  }

  const disabled = saving;
  let control: React.ReactNode;
  if (meta.control === "toggle") {
    const launchDisabled = meta.key === "launchAtLogin" && !isTauri;
    control = (
      <ToggleControl
        value={Boolean(value)}
        disabled={disabled || launchDisabled}
        labelledBy={labelId}
        onCommit={async (next) => {
          await commit(next);
        }}
      />
    );
  } else if (meta.control === "select") {
    control = (
      <SelectControl
        value={String(value)}
        options={meta.options ?? []}
        disabled={disabled}
        labelledBy={labelId}
        onCommit={async (next) => {
          await commit(next);
        }}
      />
    );
  } else if (meta.control === "slider") {
    control = (
      <SliderControl
        value={Number(value)}
        min={meta.min ?? 0}
        max={meta.max ?? 1}
        step={meta.step ?? 0.01}
        disabled={disabled}
        labelledBy={labelId}
        onCommit={async (next) => {
          await commit(next);
        }}
      />
    );
  } else if (meta.control === "tags") {
    control = (
      <TagsControl
        value={Array.isArray(value) ? (value as string[]) : []}
        disabled={disabled}
        labelledBy={labelId}
        onCommit={async (next) => {
          await commit(next);
        }}
      />
    );
  } else if (meta.control === "keyvalue") {
    control = (
      <KeyValueControl
        value={(value ?? {}) as Record<string, string>}
        disabled={disabled}
        onCommit={async (next) => {
          await commit(next);
        }}
      />
    );
  } else if (meta.control === "time") {
    control = (
      <input
        type="time"
        aria-labelledby={labelId}
        value={String(value)}
        disabled={disabled}
        onChange={(event) => {
          if (event.target.value) void commit(event.target.value).catch(() => undefined);
        }}
      />
    );
  } else if (meta.control === "model") {
    const options: ModelOption[] =
      meta.key === "ttsVoice"
        ? VOICE_PRESETS.map((preset) => ({ value: preset.id, label: preset.label }))
        : models.map((model) => ({
            value: `${model.providerId}:${model.id}`,
            label: `${displayModelName(`${model.providerId}:${model.id}`)} · ${humanizeToken(model.providerId)}${model.free ? " · free" : ""}`,
          }));
    const hint =
      meta.key === "manualModel"
        ? models.length === 0
          ? "No free models are currently discovered. Configure a provider in Connections, or enter provider:model manually."
          : `${models.length} free model${models.length === 1 ? "" : "s"} discovered. Used only when routing mode is Manual.`
        : "Voices depend on the configured cloud TTS provider. Custom IDs are sent as-is.";
    control = (
      <ModelControl
        value={String(value)}
        options={options}
        disabled={disabled}
        hint={hint}
        onCommit={async (next) => {
          await commit(next);
        }}
      />
    );
  } else {
    control = (
      <TextControl
        value={String(value ?? "")}
        disabled={disabled}
        labelledBy={labelId}
        maxLength={240}
        onCommit={async (next) => {
          await commit(next);
        }}
      />
    );
  }

  return (
    <div className={`setting-row ${saving ? "setting-row--saving" : ""}`}>
      <div className="setting-copy">
        <div className="setting-title-row">
          <span id={labelId} className="setting-label">
            {meta.label}
          </span>
          {meta.restartRequired && <span className="restart-tag">Restart required</span>}
          {meta.advanced && <span className="advanced-tag">Advanced</span>}
          {meta.key === "launchAtLogin" && !isTauri && <span className="advanced-tag">Desktop app only</span>}
        </div>
        <p className="setting-description">{meta.description}</p>
        {meta.key === "launchAtLogin" && !isTauri && (
          <p className="field-hint">Launch at login is applied by the native desktop shell. This browser HUD can save the preference but cannot change login items.</p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="setting-control">
        {control}
        <span className={`setting-status ${saved ? "setting-status--saved" : ""}`} aria-live="polite">
          {saving ? "Saving…" : saved ? (
            <>
              <Check size={13} aria-hidden="true" /> Saved
            </>
          ) : (
            ""
          )}
        </span>
      </div>
    </div>
  );
}

function ToolPermissionsPanel({
  settings,
  onCommit,
}: {
  settings: Settings;
  onCommit: (key: SettingKey, value: unknown) => Promise<void>;
}) {
  const [tools, setTools] = useState<ToolDescriptor[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<{ tools: ToolDescriptor[] }>("/api/tools");
      setTools(data.tools);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function changePolicy(toolId: string, policy: string) {
    setBusyId(toolId);
    setError(null);
    try {
      const next = { ...settings.toolPolicies };
      if (policy === "inherit") delete next[toolId];
      else next[toolId] = policy as "allow" | "ask" | "deny";
      await onCommit("toolPolicies", next);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusyId(null);
    }
  }

  function defaultPolicy(tool: ToolDescriptor): string {
    if (tool.risk === "high" || tool.requiresApproval) return "ask (forced)";
    if (tool.risk === "medium") return settings.autoApproveMediumRisk ? "allow" : "ask";
    return settings.autoApproveLowRisk ? "allow" : "ask";
  }

  return (
    <section className="panel settings-group" aria-labelledby="tool-policies-title">
      <div className="settings-group-head">
        <div>
          <p className="eyebrow">PERMISSION BOUNDARIES</p>
          <h2 id="tool-policies-title">Tool permissions</h2>
          <p className="panel-sub">
            Per-tool overrides sit on top of risk defaults. High-risk tools always require a one-time approval, even if “Allow” is selected.
          </p>
        </div>
        <button className="btn btn--ghost btn--small" type="button" onClick={() => void load()} disabled={loading}>
          Refresh tools
        </button>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {loading && tools.length === 0 ? (
        <p className="empty-state">Loading tool registry…</p>
      ) : tools.length === 0 ? (
        <p className="empty-state">No tools are registered.</p>
      ) : (
        <div className="tool-policy-list">
          {tools.map((tool) => {
            const current = settings.toolPolicies[tool.id] ?? "inherit";
            return (
              <div key={tool.id} className="tool-policy-row">
                <div className="tool-policy-copy">
                  <div className="record-title-row">
                    <strong>{tool.title}</strong>
                    <code className="tool-id">{tool.id}</code>
                    <span className={`risk-badge risk-badge--${tool.risk}`}>{humanizeToken(tool.risk)}</span>
                  </div>
                  <p className="setting-description">{tool.description}</p>
                  <span className="muted-small">
                    Platforms: {tool.platforms.join(", ")} · timeout {(tool.timeoutMs / 1000).toFixed(0)}s · default: {defaultPolicy(tool)}
                  </span>
                </div>
                <select
                  aria-label={`Permission policy for ${tool.title}`}
                  value={current}
                  onChange={(event) => void changePolicy(tool.id, event.target.value)}
                  disabled={busyId === tool.id}
                >
                  <option value="inherit">Inherit risk default ({defaultPolicy(tool)})</option>
                  <option value="allow">Allow</option>
                  <option value="ask">Ask every time</option>
                  <option value="deny">Deny</option>
                </select>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function VoiceTestPanel({ onToast }: { onToast: (toast: Omit<ToastItem, "id">) => void }) {
  const [text, setText] = useState("EDITH voice synthesis check. This audio is never played during development.");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    provider: string;
    voice: string;
    speed: number;
    pitch: number;
    mimeType: string;
    filePath?: string;
    audioBase64?: string;
    playbackAllowed: boolean;
    guard?: { devMode: boolean; audibleAllowed: boolean; reason: string };
  } | null>(null);

  async function synthesize(event: FormEvent) {
    event.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const data = await apiRequest<NonNullable<typeof result>>("/api/voice/synthesize", {
        method: "POST",
        body: { text: text.trim() },
      });
      setResult(data);
      onToast({ kind: "info", title: "Synthesis finished silently", message: data.playbackAllowed ? "No sound was played." : "Playback blocked by the development audio guard." });
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel settings-group voice-test-panel" aria-labelledby="voice-test-title">
      <div className="settings-group-head">
        <div>
          <p className="eyebrow">SILENT VERIFICATION</p>
          <h2 id="voice-test-title">
            <Volume2 size={17} aria-hidden="true" /> Test voice synthesis
          </h2>
          <p className="panel-sub">
            Sends the current voice, speed, pitch, and pronunciation settings to the configured cloud TTS provider. Audio is never played by this HUD.
          </p>
        </div>
      </div>
      <form className="form-stack compact-form" onSubmit={synthesize}>
        <label htmlFor="voice-test-text">Text to synthesize</label>
        <div className="field-row">
          <input id="voice-test-text" className="grow" value={text} onChange={(event) => setText(event.target.value)} maxLength={600} />
          <button className="btn btn--primary" type="submit" disabled={busy || !text.trim()}>
            {busy ? "Synthesizing…" : "Synthesize (no playback)"}
          </button>
        </div>
      </form>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div className="test-result test-result--ok" role="status">
          <div className="test-result-head">
            <Check size={16} aria-hidden="true" />
            <strong>Synthesis returned audio data</strong>
            <code>{result.provider}</code>
          </div>
          <dl className="kv-grid">
            <div>
              <dt>Voice</dt>
              <dd>{result.voice}</dd>
            </div>
            <div>
              <dt>Speed</dt>
              <dd>{result.speed}×</dd>
            </div>
            <div>
              <dt>Pitch</dt>
              <dd>{result.pitch} st</dd>
            </div>
            <div>
              <dt>Format</dt>
              <dd>{result.mimeType}</dd>
            </div>
            <div>
              <dt>Stored cache file</dt>
              <dd className="mono">{result.filePath ?? "Returned in memory only"}</dd>
            </div>
            <div>
              <dt>Playback allowed</dt>
              <dd>{result.playbackAllowed ? "Backend allows release playback, but the HUD never plays audio" : "No — blocked by audio guard"}</dd>
            </div>
          </dl>
          <p className="field-hint">
            {result.guard?.reason ?? "No audio was played. Audible user acceptance testing remains pending explicit authorization."}
            {result.audioBase64 ? ` Audio payload: ${Math.round((result.audioBase64.length * 3) / 4 / 1024)} KB.` : ""}
          </p>
        </div>
      )}
    </section>
  );
}

export function SettingsView({ envelope, isTauri, onPatch, onReset, onExport, onToast }: SettingsViewProps) {
  const [models, setModels] = useState<ProviderModel[]>([]);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const data = await apiRequest<{ models: ProviderModel[] }>("/api/providers");
        if (!cancelled) {
          setModels(data.models);
          setModelsError(null);
        }
      } catch (caught) {
        if (!cancelled) setModelsError(describeError(caught));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [envelope?.updatedAt]);

  const settings = envelope?.settings ?? null;
  const groups = useMemo(() => {
    const map = new Map<string, SettingMeta[]>();
    for (const meta of envelope?.meta ?? []) {
      const list = map.get(meta.group) ?? [];
      list.push(meta);
      map.set(meta.group, list);
    }
    return [...map.entries()];
  }, [envelope?.meta]);

  const handleCommit = useCallback(
    async (key: SettingKey, value: unknown) => {
      await onPatch({ [key]: value } as Partial<Settings>);
    },
    [onPatch],
  );

  const handleLaunchAtLogin = useCallback(
    async (value: boolean) => {
      if (!isTauri) throw new Error("Launch at login can only be changed from the desktop app.");
      await onPatch({ launchAtLogin: value });
      try {
        // The desktop command resolves to null on success and rejects on failure.
        await tauriInvoke<null>("set_launch_at_login", { enabled: value });
      } catch (caught) {
        // Roll back the setting if the native login item could not be updated.
        try {
          await onPatch({ launchAtLogin: !value });
        } catch {
          // Keep the original error for the user.
        }
        throw new Error(`The setting was reverted because the desktop shell could not update launch at login: ${describeError(caught)}`);
      }
    },
    [isTauri, onPatch],
  );

  async function resetSettings() {
    if (!window.confirm("Reset every OpenEdith setting to its default value? This does not delete memory or conversations.")) return;
    setResetting(true);
    setResetError(null);
    try {
      await onReset();
      onToast({ kind: "success", title: "Settings reset", message: "All settings are back to their defaults." });
    } catch (caught) {
      setResetError(describeError(caught));
    } finally {
      setResetting(false);
    }
  }

  async function exportSettings() {
    setExporting(true);
    setResetError(null);
    try {
      await onExport();
      onToast({ kind: "info", title: "Settings exported", message: "Check your downloads folder." });
    } catch (caught) {
      setResetError(describeError(caught));
    } finally {
      setExporting(false);
    }
  }

  if (!envelope || !settings) {
    return (
      <div className="view-scroll">
        <div className="view-head">
          <div>
            <p className="eyebrow">AUTHORITATIVE CONFIGURATION</p>
            <h1>Settings</h1>
          </div>
        </div>
        <div className="panel">
          <p className="empty-state">Loading the authoritative settings document from the backend…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="view-scroll">
      <div className="view-head">
        <div>
          <p className="eyebrow">AUTHORITATIVE CONFIGURATION · VERSION {envelope.version}</p>
          <h1>Settings</h1>
          <p className="view-lead">
            Every control reads from and writes to the backend settings service. Changes apply immediately when safe and persist across restarts.
          </p>
        </div>
        <div className="view-actions">
          <button className="btn btn--ghost" type="button" onClick={() => void exportSettings()} disabled={exporting}>
            <Download size={15} aria-hidden="true" /> {exporting ? "Exporting…" : "Export settings"}
          </button>
          <button className="btn btn--danger-ghost" type="button" onClick={() => void resetSettings()} disabled={resetting}>
            <RotateCcw size={15} aria-hidden="true" /> {resetting ? "Resetting…" : "Reset defaults"}
          </button>
        </div>
      </div>

      <div className="settings-meta-bar">
        <span>
          <SlidersHorizontal size={14} aria-hidden="true" /> Authoritative on backend
        </span>
        <span>Last saved: {new Date(envelope.updatedAt).toLocaleString()}</span>
        <span>{envelope.meta.length} settings connected</span>
      </div>

      {resetError && (
        <div className="banner banner--error" role="alert">
          {resetError}
        </div>
      )}
      {modelsError && (
        <div className="banner banner--warn" role="status">
          <AlertTriangle size={15} aria-hidden="true" /> Could not load discovered models: {modelsError}. Manual model selection still accepts a custom key.
        </div>
      )}
      {envelope.warnings.length > 0 && (
        <div className="banner banner--warn" role="status">
          <AlertTriangle size={15} aria-hidden="true" />
          <div>
            <strong>Settings recovery notes</strong>
            <ul>
              {envelope.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {groups.map(([group, metas]) => (
        <div key={group} className="settings-group-wrap">
          <section className="panel settings-group" aria-labelledby={`group-${group.replace(/\W+/g, "-")}`}>
            <div className="settings-group-head">
              <div>
                <p className="eyebrow">{group.toUpperCase()}</p>
                <h2 id={`group-${group.replace(/\W+/g, "-")}`}>{group}</h2>
              </div>
              <span className="panel-count">{metas.length}</span>
            </div>
            <div className="settings-list">
              {metas.map((meta) => (
                <SettingRow
                  key={meta.key}
                  meta={meta}
                  settings={settings}
                  models={models}
                  isTauri={isTauri}
                  onCommit={handleCommit}
                  onLaunchAtLogin={handleLaunchAtLogin}
                />
              ))}
            </div>
          </section>
          {group === "Voice output" && <VoiceTestPanel onToast={onToast} />}
          {group === "Tools & integrations" && <ToolPermissionsPanel settings={settings} onCommit={handleCommit} />}
        </div>
      ))}

      <div className="privacy-note">
        <ShieldAlert size={15} aria-hidden="true" />
        <p>
          Restart-required settings are labeled. Everything else applies immediately to the backend; the HUD shows server validation errors instead of
          silently accepting invalid values. Settings export never includes credentials.
        </p>
      </div>
    </div>
  );
}
