import { useCallback, useEffect, useState } from "react";
import { Check, ExternalLink, RefreshCw, Settings, ShieldCheck, Unplug } from "lucide-react";
import type { CapabilityCategory, CapabilityItem, CapabilityReport, CapabilityStatus } from "@openedith/contracts";
import { apiRequest, describeError, errorCode, openExternalUrl } from "../lib/api";
import { displayModelName, formatDateTime, formatLatency } from "../lib/format";
import type { ToastItem, ViewId } from "../lib/ui";

interface CapabilitiesViewProps {
  onNavigate: (view: ViewId) => void;
  onToast: (toast: Omit<ToastItem, "id">) => void;
}

const CATEGORY_ORDER: CapabilityCategory[] = ["voice", "ai", "productivity", "computer", "integrations", "privacy"];
const CATEGORY_LABELS: Record<CapabilityCategory, string> = {
  voice: "Voice and audio",
  ai: "Cloud AI",
  productivity: "Personal productivity",
  computer: "Computer control",
  integrations: "Accounts and integrations",
  privacy: "Privacy and security",
};

const STATUS_LABELS: Record<CapabilityStatus, string> = {
  available: "Available",
  connected: "Connected",
  permission_required: "Permission required",
  auth_required: "Authentication required",
  unavailable: "Unavailable",
  error: "Error",
  verified: "Verified",
};

const VIEW_IDS: ViewId[] = ["assistant", "memory", "activity", "connections", "capabilities", "settings", "diagnostics"];

interface CompletionTestResult {
  ok: boolean;
  verified?: boolean;
  model?: string;
  latencyMs?: number;
  textPreview?: string;
  error?: { code: string; message: string };
}

function isViewId(value: string | undefined): value is ViewId {
  return Boolean(value && (VIEW_IDS as string[]).includes(value));
}

function CapabilityRow({ item, onAction }: { item: CapabilityItem; onAction: (item: CapabilityItem) => void }) {
  const action = item.action;
  const isExternal = action?.kind === "url" && Boolean(action.target);
  return (
    <li className="capability-row">
      <div className="capability-main">
        <div className="capability-title-line">
          <strong>{item.title}</strong>
          <span className={`cap-status cap-status--${item.status}`}>{STATUS_LABELS[item.status] ?? item.status}</span>
        </div>
        <p className="capability-description">{item.description}</p>
        <p className="capability-detail">{item.detail}</p>
      </div>
      {action && (
        <button className="btn btn--ghost btn--small capability-action" type="button" onClick={() => onAction(item)}>
          {isExternal ? <ExternalLink size={13} aria-hidden="true" /> : action.kind === "settings" ? <Settings size={13} aria-hidden="true" /> : null}
          {action.label}
        </button>
      )}
    </li>
  );
}

export function CapabilitiesView({ onNavigate, onToast }: CapabilitiesViewProps) {
  const [report, setReport] = useState<CapabilityReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<CompletionTestResult | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<CapabilityReport>("/api/capabilities");
      setReport(data);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function runCompletionTest() {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await apiRequest<CompletionTestResult>("/api/providers/test", { method: "POST", body: {} });
      setTestResult(result);
      if (result.ok && result.verified === true) onToast({ kind: "success", title: "Live completion succeeded", message: result.model ? `Model: ${displayModelName(result.model)}` : undefined });
      else if (result.ok) onToast({ kind: "info", title: "Reply received — not verified", message: "The provider replied without the exact OPENEDITH_OK marker." });
      else onToast({ kind: "error", title: "Live completion failed", message: result.error?.message ?? "The provider returned an error." });
    } catch (caught) {
      const failure = { ok: false, error: { code: errorCode(caught), message: describeError(caught) } };
      setTestResult(failure);
      onToast({ kind: "error", title: "Live completion failed", message: failure.error.message });
    } finally {
      setTesting(false);
    }
  }

  function runAction(item: CapabilityItem) {
    const action = item.action;
    if (!action) return;
    if (action.kind === "url") {
      const target = action.target ?? "";
      void openExternalUrl(target).then((opened) => {
        if (opened) return;
        if (/^https:\/\//i.test(target)) {
          onToast({ kind: "error", title: "Could not open link", message: "Open Connections or Diagnostics for the address." });
        } else {
          onToast({ kind: "error", title: "Link unavailable", message: "This action does not have a supported target URL." });
        }
      });
      return;
    }
    if (action.kind === "settings") {
      onNavigate("settings");
      return;
    }
    if (isViewId(action.target)) onNavigate(action.target);
    else onNavigate("settings");
  }

  const capabilities = report?.capabilities ?? [];
  const verifiedCount = capabilities.filter((item) => item.status === "verified" || item.status === "connected" || item.status === "available").length;
  const attentionCount = capabilities.length - verifiedCount;

  return (
    <div className="view-scroll">
      <div className="view-head">
        <div>
          <p className="eyebrow">FIRST-TIME SETUP &amp; DIAGNOSTICS</p>
          <h1>Capabilities</h1>
          <p className="view-lead">
            Each row reports the real status the backend could check on this machine. A capability is never marked working just because its tool
            exists. Use the actions to fix permissions, add credentials, or test a live free-cloud completion.
          </p>
        </div>
        <div className="view-actions">
          <button className="btn btn--ghost" type="button" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={15} aria-hidden="true" className={loading ? "spin" : ""} /> Re-run checks
          </button>
        </div>
      </div>

      {error && (
        <div className="banner banner--error" role="alert">
          <Unplug size={16} aria-hidden="true" />
          <div>
            <strong>The capability report could not be loaded.</strong>
            <p>
              {error}. Make sure the local OpenEdith backend is running and paired. Text chat and existing settings are unaffected.
            </p>
          </div>
        </div>
      )}

      <section className="panel" aria-labelledby="capabilities-ai-test-title">
        <div className="panel-head">
          <h2 id="capabilities-ai-test-title">
            <ShieldCheck size={16} aria-hidden="true" /> Live cloud completion test
          </h2>
          <span className="panel-tag">REAL REQUEST</span>
        </div>
        <p className="panel-sub">
          Sends one tiny prompt to the configured free cloud providers and reports the actual model, latency, and reply. A saved key or a loaded dashboard
          does not count as connected.
        </p>
        <div className="inline-actions">
          <button className="btn btn--primary" type="button" onClick={() => void runCompletionTest()} disabled={testing || loading}>
            {testing ? "Testing live completion…" : "Test free cloud completion"}
          </button>
          <button className="btn btn--ghost" type="button" onClick={() => onNavigate("connections")}>
            Open Connections
          </button>
        </div>
        {testResult && (() => {
          const verifiedOk = testResult.ok && testResult.verified === true;
          return (
            <div className={`test-result ${verifiedOk ? "test-result--ok" : "test-result--error"}`} role="status">
              <div className="test-result-head">
                {verifiedOk ? <Check size={16} aria-hidden="true" /> : <Unplug size={16} aria-hidden="true" />}
                <strong>{verifiedOk ? "Live completion succeeded" : testResult.ok ? "Reply received — not verified" : "Live completion failed"}</strong>
                {testResult.model && <code>{displayModelName(testResult.model)}</code>}
                {testResult.latencyMs !== undefined && <span className="muted-small">{formatLatency(testResult.latencyMs)}</span>}
              </div>
              {verifiedOk ? (
                <p className="test-preview">{testResult.textPreview || "(empty response text)"}</p>
              ) : testResult.ok ? (
                <p className="inline-error">
                  The provider replied, but not with the exact OPENEDITH_OK marker, so this connection is not verified.{" "}
                  {testResult.textPreview ? `Reply: ${testResult.textPreview}` : "The response was empty."}
                </p>
              ) : (
                <p className="inline-error">
                  {testResult.error?.code ? `${testResult.error.code}: ` : ""}
                  {testResult.error?.message ?? "The provider returned an error."}
                </p>
              )}
            </div>
          );
        })()}
      </section>

      {report && (
        <div className="capabilities-summary" role="status">
          <span>
            Checked {formatDateTime(report.checkedAt)} · {report.platform}
          </span>
          <span>
            {verifiedCount} ready · {attentionCount} need attention
          </span>
        </div>
      )}

      {loading && !report ? (
        <section className="panel">
          <p className="empty-state">Checking capability status on this machine…</p>
        </section>
      ) : capabilities.length === 0 && !error ? (
        <section className="panel">
          <div className="empty-state">
            <strong>No capability checks were returned.</strong>
            <p>Re-run the checks. If this persists, open Diagnostics and review the backend log.</p>
          </div>
        </section>
      ) : (
        CATEGORY_ORDER.map((category) => {
          const items = capabilities.filter((item) => item.category === category);
          if (items.length === 0) return null;
          return (
            <section key={category} className="panel capability-panel" aria-labelledby={`cap-${category}-title`}>
              <div className="panel-head">
                <h2 id={`cap-${category}-title`}>{CATEGORY_LABELS[category]}</h2>
                <span className="panel-count">{items.length}</span>
              </div>
              <ul className="capability-list">
                {items.map((item) => (
                  <CapabilityRow key={item.id} item={item} onAction={runAction} />
                ))}
              </ul>
            </section>
          );
        })
      )}
    </div>
  );
}
