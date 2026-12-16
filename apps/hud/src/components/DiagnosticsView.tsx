import { useCallback, useEffect, useState } from "react";
import { Check, Clipboard, Download, KeyRound, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import type { DiagnosticReport, ServerEvent, StatusSnapshot } from "@openedith/contracts";
import { apiRequest, describeError, saveBlob } from "../lib/api";
import { formatClock, humanizeToken, pretty } from "../lib/format";
import type { ToastItem } from "../lib/ui";

interface DiagnosticsViewProps {
  status: StatusSnapshot | null;
  events: ServerEvent[];
  eventStreamConnected: boolean;
  onRefreshStatus: () => Promise<void>;
  onToast: (toast: Omit<ToastItem, "id">) => void;
}

interface DiagnosticsExtras {
  services?: {
    stt?: { provider?: string; configured?: boolean; detail?: string };
    tts?: { provider?: string; configured?: boolean; detail?: string };
    noise?: { condition?: string; rms?: number; noiseFloor?: number; speechThreshold?: number };
    warnings?: string[];
  };
  warnings?: string[];
  settingsHealth?: { valid: boolean; errors: string[] };
  audioGuard?: { devMode: boolean; audibleAllowed: boolean; reason: string };
  providers?: Array<{ id: string; label: string; status: string; detail: string }>;
}

export function DiagnosticsView({ status, events, eventStreamConnected, onRefreshStatus, onToast }: DiagnosticsViewProps) {
  const [report, setReport] = useState<DiagnosticReport | null>(null);
  const [extras, setExtras] = useState<DiagnosticsExtras | null>(null);
  const [pairingCode, setPairingCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<DiagnosticReport & DiagnosticsExtras>("/api/diagnostics");
      setReport(data);
      setExtras(data);
      await onRefreshStatus();
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setLoading(false);
    }
  }, [onRefreshStatus]);

  const loadCode = useCallback(async () => {
    setPairingError(null);
    try {
      const data = await apiRequest<{ code: string; expiresAt: string }>("/api/pairing/code");
      setPairingCode(data);
    } catch (caught) {
      setPairingError(describeError(caught));
    }
  }, []);

  useEffect(() => {
    void load();
    void loadCode();
  }, [load, loadCode]);

  async function copyCode() {
    if (!pairingCode) return;
    try {
      await navigator.clipboard.writeText(pairingCode.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      onToast({ kind: "error", title: "Copy failed", message: "Select the code and copy it manually." });
    }
  }

  function exportDiagnostics() {
    saveBlob(`openedith-diagnostics-${new Date().toISOString().replace(/[:.]/g, "-")}.json`, {
      exportedAt: new Date().toISOString(),
      report,
      status,
      recentEvents: events.slice(-50),
    });
    onToast({ kind: "info", title: "Diagnostics exported", message: "The JSON file contains status and redacted events only." });
  }

  const guard = status?.audioGuard ?? extras?.audioGuard ?? report?.audioGuard as DiagnosticsExtras["audioGuard"] | undefined;
  const warnings = [...new Set([...(extras?.warnings ?? []), ...(extras?.services?.warnings ?? []), ...(status?.diagnostics.warnings ?? [])])];
  const services = extras?.services;
  const stt = services?.stt ?? status?.diagnostics.stt;
  const tts = services?.tts ?? status?.diagnostics.tts;
  const noise = services?.noise ?? status?.diagnostics.noise;

  return (
    <div className="view-scroll">
      <div className="view-head">
        <div>
          <p className="eyebrow">SYSTEM INTROSPECTION</p>
          <h1>Diagnostics</h1>
          <p className="view-lead">Separate microphone, speech, gateway, and model failures. Logs are redacted; message contents are never recorded here.</p>
        </div>
        <div className="view-actions">
          <button className="btn btn--ghost" type="button" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={15} aria-hidden="true" className={loading ? "spin" : ""} /> Refresh
          </button>
          <button className="btn btn--ghost" type="button" onClick={exportDiagnostics} disabled={!report && !status}>
            <Download size={15} aria-hidden="true" /> Export report
          </button>
        </div>
      </div>

      {error && (
        <div className="banner banner--error" role="alert">
          {error}
        </div>
      )}

      <div className="diag-grid">
        <section className={`panel guard-panel ${guard?.audibleAllowed ? "guard-panel--released" : ""}`} aria-labelledby="guard-title">
          <div className="panel-head">
            <h2 id="guard-title">
              {guard?.audibleAllowed ? <ShieldAlert size={17} aria-hidden="true" /> : <ShieldCheck size={17} aria-hidden="true" />}
              Audio output guard
            </h2>
            <span className={`status-chip ${guard?.audibleAllowed ? "status-chip--warn" : "status-chip--ok"}`}>
              {guard ? (guard.audibleAllowed ? "RELEASED" : "BLOCKED") : "UNKNOWN"}
            </span>
          </div>
          <p className="guard-reason">{guard?.reason ?? "Guard status was not returned by the backend."}</p>
          <dl className="kv-grid">
            <div>
              <dt>Development mode</dt>
              <dd>{guard ? (guard.devMode ? "On" : "Off") : "—"}</dd>
            </div>
            <div>
              <dt>Audible playback allowed</dt>
              <dd>{guard ? (guard.audibleAllowed ? "Yes" : "No") : "—"}</dd>
            </div>
            <div>
              <dt>HUD playback code</dt>
              <dd>Not implemented — HUD never calls audio play APIs</dd>
            </div>
          </dl>
          <p className="field-hint">
            All audible user acceptance testing remains pending explicit authorization. Synthesized audio is never auto-played.
          </p>
        </section>

        <section className="panel" aria-labelledby="pairing-title">
          <div className="panel-head">
            <h2 id="pairing-title">
              <KeyRound size={17} aria-hidden="true" /> Browser pairing code
            </h2>
            <span className="panel-tag">ONE-TIME</span>
          </div>
          {pairingError ? (
            <p className="form-error" role="alert">
              {pairingError}
            </p>
          ) : pairingCode ? (
            <>
              <div className="pairing-code-display" aria-label={`Pairing code ${pairingCode.code}`}>
                {pairingCode.code.split("").map((digit, index) => (
                  <span key={`${digit}-${index}`}>{digit}</span>
                ))}
              </div>
              <p className="field-hint">
                Use this code in the browser HUD pairing screen. Valid until {formatClock(pairingCode.expiresAt)}. It becomes invalid after one
                successful pairing. The native desktop HUD uses the token file and does not need this code.
              </p>
              <div className="inline-actions">
                <button className="btn btn--ghost" type="button" onClick={() => void copyCode()}>
                  {copied ? <Check size={15} aria-hidden="true" /> : <Clipboard size={15} aria-hidden="true" />}
                  {copied ? "Copied" : "Copy code"}
                </button>
                <button className="btn btn--ghost" type="button" onClick={() => void loadCode()}>
                  <RefreshCw size={15} aria-hidden="true" /> Check code
                </button>
              </div>
            </>
          ) : (
            <p className="empty-state">Loading pairing code…</p>
          )}
        </section>

        <section className="panel" aria-labelledby="services-title">
          <div className="panel-head">
            <h2 id="services-title">Speech &amp; audio services</h2>
          </div>
          <dl className="kv-grid">
            <div>
              <dt>Speech recognition (STT)</dt>
              <dd>
                <span className={`dot ${stt?.configured ? "dot--ok" : "dot--warn"}`} /> {stt ? `${humanizeToken(stt.provider ?? "auto")} · ${stt.configured ? "configured" : "not configured"}` : "—"}
                {stt?.detail && <span className="kv-detail">{stt.detail}</span>}
              </dd>
            </div>
            <div>
              <dt>Speech synthesis (TTS)</dt>
              <dd>
                <span className={`dot ${tts?.configured ? "dot--ok" : "dot--warn"}`} /> {tts ? `${humanizeToken(tts.provider ?? "auto")} · ${tts.configured ? "configured" : "not configured"}` : "—"}
                {tts?.detail && <span className="kv-detail">{tts.detail}</span>}
              </dd>
            </div>
            <div>
              <dt>Noise estimate</dt>
              <dd>
                {noise
                  ? `${humanizeToken(noise.condition ?? "unknown")} · floor ${(noise.noiseFloor ?? 0).toFixed(4)} · RMS ${(noise.rms ?? 0).toFixed(4)} · threshold ${(noise.speechThreshold ?? 0).toFixed(4)}`
                  : "No utterance measured yet"}
              </dd>
            </div>
            <div>
              <dt>Event stream</dt>
              <dd>
                <span className={`dot ${eventStreamConnected ? "dot--ok" : "dot--warn"}`} /> {eventStreamConnected ? "Connected" : "Reconnecting"}
              </dd>
            </div>
          </dl>
          <p className="field-hint">
            Wake detection runs on cloud STT transcripts. No local speech AI model is installed or run. A missing STT provider is reported as
            <span className="mono"> stt_unconfigured</span>, never as a model failure.
          </p>
        </section>

        <section className="panel" aria-labelledby="runtime-title">
          <div className="panel-head">
            <h2 id="runtime-title">Runtime &amp; settings health</h2>
          </div>
          <dl className="kv-grid">
            <div>
              <dt>Application</dt>
              <dd>{report ? `${report.appVersion} · ${report.platform}/${report.arch}` : status ? `${status.app.version} · ${status.app.platform}` : "—"}</dd>
            </div>
            <div>
              <dt>Report generated</dt>
              <dd>{report ? formatClock(report.generatedAt) : "—"}</dd>
            </div>
            <div>
              <dt>Settings document</dt>
              <dd>
                {report?.settingsHealth ? (
                  <>
                    <span className={`dot ${report.settingsHealth.valid ? "dot--ok" : "dot--danger"}`} /> {report.settingsHealth.valid ? "Valid" : "Invalid"}
                    {report.settingsHealth.errors.length > 0 && <span className="kv-detail">{report.settingsHealth.errors.join("; ")}</span>}
                  </>
                ) : (
                  "—"
                )}
              </dd>
            </div>
            <div>
              <dt>Bun / runtime</dt>
              <dd className="mono">{report?.versions ? pretty(report.versions).replace(/\s+/g, " ") : "—"}</dd>
            </div>
          </dl>
        </section>

        <section className="panel diag-wide" aria-labelledby="warnings-title">
          <div className="panel-head">
            <h2 id="warnings-title">Warnings &amp; providers</h2>
            <span className="panel-count">{warnings.length}</span>
          </div>
          {warnings.length === 0 ? (
            <p className="empty-state">No warnings reported by the backend.</p>
          ) : (
            <ul className="warning-list">
              {warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
          <div className="provider-mini-grid">
            {(status?.diagnostics.providers ?? []).map((provider) => (
              <div key={provider.id} className="provider-mini">
                <span className={`dot dot--${provider.status === "online" ? "ok" : provider.status === "unconfigured" ? "warn" : "danger"}`} />
                <div>
                  <strong>{provider.label}</strong>
                  <span className="muted-small">{provider.detail}</span>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="panel diag-wide" aria-labelledby="events-title">
          <div className="panel-head">
            <h2 id="events-title">Recent event log</h2>
            <span className="panel-count">{Math.min(events.length, 50)} / 50</span>
          </div>
          {events.length === 0 ? (
            <p className="empty-state">No events received yet. Conversation, approval, wake, settings, and task events appear here.</p>
          ) : (
            <div className="event-table-wrap">
              <table className="event-table">
                <thead>
                  <tr>
                    <th scope="col">Time</th>
                    <th scope="col">Type</th>
                    <th scope="col">Data</th>
                  </tr>
                </thead>
                <tbody>
                  {events.slice(-50).reverse().map((event) => (
                    <tr key={event.id}>
                      <td className="mono nowrap">{formatClock(event.at)}</td>
                      <td className="mono">{event.type}</td>
                      <td>
                        <code className="event-data">{truncateJson(event.data)}</code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <details className="panel diag-wide raw-details">
          <summary>Raw diagnostic report</summary>
          <pre className="code-block">{report ? pretty(report) : "No report loaded."}</pre>
        </details>
      </div>
    </div>
  );
}

function truncateJson(value: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  return text.length > 220 ? `${text.slice(0, 219)}…` : text;
}
