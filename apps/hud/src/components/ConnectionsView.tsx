import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import {
  Check,
  ExternalLink,
  KeyRound,
  Link2,
  Mail,
  PlugZap,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Unplug,
} from "lucide-react";
import type { EmailAccountView, EmailMessage, EmailSearchResult, ProviderModel } from "@openedith/contracts";
import { apiRequest, describeError, errorCode, openExternalUrl } from "../lib/api";
import { displayModelName, formatDateTime, formatLatency, humanizeToken, pretty, truncate } from "../lib/format";
import type { ProviderBundle, ToastItem } from "../lib/ui";

interface ConnectionsViewProps {
  version: number;
  onToast: (toast: Omit<ToastItem, "id">) => void;
  onRefreshStatus: () => Promise<void>;
}

interface ProviderTestResult {
  ok: boolean;
  verified?: boolean;
  model?: string;
  latencyMs?: number;
  textPreview?: string;
  error?: { code: string; message: string };
}

interface SecretFieldProps {
  name: string;
  label: string;
  placeholder: string;
  secret?: boolean;
  hint?: string;
  onSave: (name: string, value: string) => Promise<void>;
  onDelete: (name: string) => Promise<void>;
}

function SecretField({ name, label, placeholder, secret = false, hint, onSave, onDelete }: SecretFieldProps) {
  const inputId = useId();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);

  async function save() {
    if (!value.trim()) {
      setMessage("Enter a value first.");
      setIsError(true);
      return;
    }
    setBusy(true);
    setMessage(null);
    setIsError(false);
    try {
      await onSave(name, value.trim());
      setValue("");
      setMessage("Stored securely. The value is never displayed again.");
    } catch (caught) {
      setMessage(describeError(caught));
      setIsError(true);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setMessage(null);
    setIsError(false);
    try {
      await onDelete(name);
      setValue("");
      setMessage("Stored value removed.");
    } catch (caught) {
      setMessage(describeError(caught));
      setIsError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="secret-field">
      <label htmlFor={inputId}>{label}</label>
      <div className="secret-input-row">
        <input
          id={inputId}
          type={secret ? "password" : "text"}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void save();
            }
          }}
          disabled={busy}
        />
        <button className="btn btn--ghost btn--small" type="button" onClick={() => void save()} disabled={busy || !value.trim()}>
          {busy ? "…" : "Save"}
        </button>
        <button className="icon-btn icon-btn--danger" type="button" aria-label={`Remove ${label}`} onClick={() => void remove()} disabled={busy}>
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </div>
      {hint && <p className="field-hint">{hint}</p>}
      {message && (
        <p className={isError ? "form-error" : "field-success"} role={isError ? "alert" : "status"}>
          {message}
        </p>
      )}
    </div>
  );
}

const PROVIDER_KEY_LABELS: Record<string, { name: string; label: string; placeholder: string; hint: string }> = {
  omniroute: {
    name: "provider.omniroute.apiKey",
    label: "OmniRoute API key",
    placeholder: "Enter the gateway client key (if required)",
    hint: "The gateway at http://127.0.0.1:20128 exposes free combos. Create an OmniRoute dashboard key if its /v1 endpoint requires authentication. Runtime code accepts only free gateway combos: the existing gateway free combo now, and edith-free once you create it in OmniRoute.",
  },
  nvidia: {
    name: "provider.nvidia.apiKey",
    label: "NVIDIA API key",
    placeholder: "nvapi-…",
    hint: "Used through the free NVIDIA NIM API. Model discovery runs at runtime; paid or local models are never selected.",
  },
  openrouter: {
    name: "provider.openrouter.apiKey",
    label: "OpenRouter API key",
    placeholder: "sk-or-…",
    hint: "Only free models (zero prompt/completion price or :free suffix) are kept in the routing catalog.",
  },
  groq: {
    name: "provider.groq.apiKey",
    label: "Groq API key",
    placeholder: "gsk_…",
    hint: "Free-tier chat models. Groq is also supported for cloud Whisper speech recognition.",
  },
  "openai-compatible": {
    name: "provider.openai-compatible.apiKey",
    label: "Custom endpoint API key",
    placeholder: "Optional key for a free cloud endpoint",
    hint: "The custom endpoint must be a public HTTPS free cloud service. Loopback and private addresses are rejected to enforce the no-local-model rule.",
  },
};

function CapabilityChips({ model }: { model: ProviderModel }) {
  return (
    <div className="cap-row">
      <span className={`cap-chip ${model.capabilities.tools ? "cap-chip--on" : ""}`}>Tools</span>
      <span className={`cap-chip ${model.capabilities.reasoning ? "cap-chip--on" : ""}`}>Reasoning</span>
      <span className="cap-chip cap-chip--info">{humanizeToken(model.capabilities.speed)}</span>
      {model.capabilities.coding === "strong" && <span className="cap-chip cap-chip--on">Coding</span>}
      <span className="cap-chip cap-chip--free">FREE</span>
    </div>
  );
}

export function ConnectionsView({ version, onToast, onRefreshStatus }: ConnectionsViewProps) {
  const [bundle, setBundle] = useState<ProviderBundle | null>(null);
  const [accounts, setAccounts] = useState<EmailAccountView[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    model?: string;
    latencyMs?: number;
    textPreview?: string;
    error?: { code: string; message: string };
  } | null>(null);

  const [providerTesting, setProviderTesting] = useState<string | null>(null);
  const [providerResults, setProviderResults] = useState<Record<string, ProviderTestResult>>({});

  const [oauthBusy, setOauthBusy] = useState<string | null>(null);
  const [oauthInfo, setOauthInfo] = useState<{ provider: string; authUrl?: string; error?: string } | null>(null);
  const [accountBusy, setAccountBusy] = useState<string | null>(null);

  const [emailAccount, setEmailAccount] = useState("");
  const [emailQuery, setEmailQuery] = useState("");
  const [emailReadState, setEmailReadState] = useState<"all" | "read" | "unread">("all");
  const [emailLimit, setEmailLimit] = useState(25);
  const [emailSearching, setEmailSearching] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailResult, setEmailResult] = useState<EmailSearchResult | null>(null);
  const [readBusyId, setReadBusyId] = useState<string | null>(null);
  const [readMessage, setReadMessage] = useState<EmailMessage | null>(null);
  const [readError, setReadError] = useState<string | null>(null);

  const loadProviders = useCallback(async (force = false) => {
    setError(null);
    if (force) setRefreshing(true);
    else setLoading(true);
    try {
      const data = force
        ? await apiRequest<ProviderBundle>("/api/providers/refresh", { method: "POST" })
        : await apiRequest<ProviderBundle>("/api/providers");
      setBundle(data);
      await onRefreshStatus();
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [onRefreshStatus]);

  const loadAccounts = useCallback(async () => {
    try {
      const data = await apiRequest<{ accounts: EmailAccountView[] }>("/api/email/accounts");
      setAccounts(data.accounts);
      setEmailAccount((current) => (current && data.accounts.some((account) => account.id === current) ? current : ""));
    } catch (caught) {
      setError(describeError(caught));
    }
  }, []);

  useEffect(() => {
    void loadProviders(false);
    void loadAccounts();
  }, [loadProviders, loadAccounts, version]);

  async function saveSecret(name: string, value: string) {
    await apiRequest<{ ok: true; name: string; configured: boolean }>("/api/providers/keys", {
      method: "POST",
      body: { name, value },
    });
    onToast({ kind: "success", title: "Credential saved", message: `${name} was written to secure storage.` });
    await loadProviders(false);
  }

  async function deleteSecret(name: string) {
    await apiRequest<{ ok: boolean; configured: boolean }>("/api/providers/keys/delete", {
      method: "POST",
      body: { name },
    });
    onToast({ kind: "info", title: "Credential removed", message: `${name} was removed from secure storage. Environment variables, if set, may still provide a value.` });
    await loadProviders(false);
  }

  async function runProviderTest() {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await apiRequest<{
        ok: boolean;
        verified?: boolean;
        model?: string;
        latencyMs?: number;
        textPreview?: string;
        error?: { code: string; message: string };
      }>("/api/providers/test", { method: "POST", body: {} });
      setTestResult(result);
      if (result.ok && result.verified === true) onToast({ kind: "success", title: "Live completion succeeded", message: result.model ? `Model: ${displayModelName(result.model)}` : undefined });
      else if (result.ok) onToast({ kind: "info", title: "Reply received — not verified", message: "The provider replied without the exact OPENEDITH_OK marker." });
      else onToast({ kind: "error", title: "Live completion failed", message: result.error?.message ?? "The provider returned an error." });
      await loadProviders(false);
    } catch (caught) {
      const failure = { ok: false, error: { code: errorCode(caught), message: describeError(caught) } };
      setTestResult(failure);
      onToast({ kind: "error", title: "Live completion failed", message: failure.error.message });
    } finally {
      setTesting(false);
    }
  }

  async function runProviderTestFor(providerId: string) {
    setProviderTesting(providerId);
    setProviderResults((current) => {
      const next = { ...current };
      delete next[providerId];
      return next;
    });
    try {
      const result = await apiRequest<ProviderTestResult>("/api/providers/test", { method: "POST", body: { providerId } });
      setProviderResults((current) => ({ ...current, [providerId]: result }));
      if (result.ok) {
        onToast({ kind: "success", title: "Live completion succeeded", message: result.model ? `${providerId} → ${result.model}` : providerId });
      } else {
        onToast({ kind: "error", title: "Live completion failed", message: result.error?.message ?? "The provider returned an error." });
      }
      await loadProviders(false);
    } catch (caught) {
      const failure: ProviderTestResult = { ok: false, error: { code: errorCode(caught), message: describeError(caught) } };
      setProviderResults((current) => ({ ...current, [providerId]: failure }));
      onToast({ kind: "error", title: "Live completion failed", message: failure.error?.message ?? "The provider test failed." });
    } finally {
      setProviderTesting(null);
    }
  }

  async function connectEmail(provider: "gmail" | "outlook") {
    setOauthBusy(provider);
    setOauthInfo(null);
    try {
      const data = await apiRequest<{ authUrl?: string }>(`/api/email/oauth/${provider}/start`);
      if (!data.authUrl) throw new Error("The backend did not return an authorization URL.");
      if (!/^https:\/\//i.test(data.authUrl)) throw new Error("The authorization URL did not use HTTPS and was rejected.");
      setOauthInfo({ provider, authUrl: data.authUrl });
    } catch (caught) {
      setOauthInfo({ provider, error: describeError(caught) });
    } finally {
      setOauthBusy(null);
    }
  }

  async function disconnectAccount(account: EmailAccountView) {
    if (!window.confirm(`Disconnect ${account.email} from OpenEdith? Stored tokens for this account will be removed.`)) return;
    setAccountBusy(account.id);
    setError(null);
    try {
      await apiRequest<{ deleted: boolean }>(`/api/email/accounts/${encodeURIComponent(account.id)}`, { method: "DELETE" });
      onToast({ kind: "info", title: "Account disconnected", message: account.email });
      await loadAccounts();
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setAccountBusy(null);
    }
  }

  async function searchEmail(event: FormEvent) {
    event.preventDefault();
    if (!emailQuery.trim()) {
      setEmailError("Enter a search query.");
      return;
    }
    setEmailSearching(true);
    setEmailError(null);
    setReadMessage(null);
    setReadError(null);
    try {
      const body: Record<string, unknown> = {
        query: emailQuery.trim(),
        readState: emailReadState,
        limit: Math.max(1, Math.min(Math.round(emailLimit) || 25, 100)),
      };
      if (emailAccount) body.accountId = emailAccount;
      const result = await apiRequest<EmailSearchResult>("/api/email/search", { method: "POST", body });
      setEmailResult(result);
    } catch (caught) {
      setEmailResult(null);
      setEmailError(describeError(caught));
    } finally {
      setEmailSearching(false);
    }
  }

  async function openMessage(message: EmailMessage) {
    setReadBusyId(message.id);
    setReadError(null);
    try {
      const data = await apiRequest<{ message: EmailMessage }>("/api/email/read", {
        method: "POST",
        body: { accountId: message.accountId, messageId: message.id },
      });
      setReadMessage(data.message);
    } catch (caught) {
      setReadError(describeError(caught));
    } finally {
      setReadBusyId(null);
    }
  }

  const models = bundle?.models ?? [];
  const providers = bundle?.providers ?? [];

  return (
    <div className="view-scroll">
      <div className="view-head">
        <div>
          <p className="eyebrow">EXTERNAL CONNECTIONS</p>
          <h1>Connections</h1>
          <p className="view-lead">Free cloud AI, speech providers, and authorized email accounts. Keys are write-only and stored in OS-protected storage.</p>
        </div>
        <div className="view-actions">
          <button className="btn btn--ghost" type="button" onClick={() => void loadProviders(true)} disabled={refreshing || loading}>
            <RefreshCw size={15} aria-hidden="true" className={refreshing ? "spin" : ""} /> Refresh providers
          </button>
        </div>
      </div>

      {error && (
        <div className="banner banner--error" role="alert">
          {error}
        </div>
      )}

      <section className="panel" aria-labelledby="providers-title">
        <div className="panel-head">
          <h2 id="providers-title">
            <PlugZap size={17} aria-hidden="true" /> Free cloud AI providers
          </h2>
          <span className="panel-tag">FREE-ONLY POLICY</span>
        </div>
        <div className="provider-banner">
          <div>
            <strong>Live gateway gate</strong>
            <p>
              A running dashboard does not prove a model works. Use the live test below to check model discovery, authentication, streaming, and a real
              completion. Paid models and local models are never selected as fallbacks.
            </p>
          </div>
          <button className="btn btn--primary" type="button" onClick={() => void runProviderTest()} disabled={testing || loading}>
            {testing ? "Testing completion…" : "Test free cloud completion"}
          </button>
        </div>
        {testResult && (
          <div className={`test-result ${testResult.ok ? "test-result--ok" : "test-result--error"}`} role="status">
            <div className="test-result-head">
              {testResult.ok ? <Check size={16} aria-hidden="true" /> : <Unplug size={16} aria-hidden="true" />}
              <strong>{testResult.ok ? "Live completion succeeded" : "Live completion failed"}</strong>
              {testResult.model && <code>{testResult.model}</code>}
              {testResult.latencyMs !== undefined && <span className="muted-small">{formatLatency(testResult.latencyMs)}</span>}
            </div>
            {testResult.ok ? (
              <p className="test-preview">{testResult.textPreview || "(empty response text — check the model output)"}</p>
            ) : (
              <p className="inline-error">
                {testResult.error?.code ? `${testResult.error.code}: ` : ""}
                {testResult.error?.message ?? "Unknown provider error"}
              </p>
            )}
          </div>
        )}
        {bundle && <p className="field-hint">Secret storage backend: {bundle.secretsBackend}</p>}

        {loading && providers.length === 0 ? (
          <p className="empty-state">Checking providers and model catalogs…</p>
        ) : (
          <div className="provider-grid">
            {providers.map((provider) => {
              const keyInfo = PROVIDER_KEY_LABELS[provider.id];
              return (
                <article key={provider.id} className="provider-card">
                  <header className="provider-card-head">
                    <div>
                      <span className={`status-pill status-pill--${provider.status}`}>{humanizeToken(provider.status)}</span>
                      <h3>{provider.label}</h3>
                      <code className="provider-base">{provider.baseUrl || "No base URL configured"}</code>
                    </div>
                    <div className="provider-stats">
                      {provider.latencyMs !== undefined && <span>{formatLatency(provider.latencyMs)}</span>}
                      {provider.modelCount !== undefined && <span>{provider.modelCount} visible</span>}
                    </div>
                  </header>
                  <p className="provider-detail">{provider.detail}</p>
                  <dl className="provider-meta">
                    <div>
                      <dt>Type</dt>
                      <dd>{provider.kind === "gateway" ? "Local gateway to cloud" : "Direct cloud API"}</dd>
                    </div>
                    <div>
                      <dt>Configured</dt>
                      <dd>{provider.configured ? "Yes" : "No"}</dd>
                    </div>
                    <div>
                      <dt>Last check</dt>
                      <dd>{formatDateTime(provider.lastCheckedAt)}</dd>
                    </div>
                  </dl>
                  <div className="provider-test-row">
                    <button
                      className="btn btn--ghost btn--small"
                      type="button"
                      onClick={() => void runProviderTestFor(provider.id)}
                      disabled={providerTesting === provider.id || testing || loading}
                    >
                      {providerTesting === provider.id ? "Testing…" : "Test connection"}
                    </button>
                    <span className="field-hint">Sends one tiny live completion to a free model on this provider.</span>
                  </div>
                  {providerResults[provider.id] && (() => {
                    const r = providerResults[provider.id]!;
                    const verifiedOk = r.ok && r.verified === true;
                    return (
                      <div className={`test-result ${verifiedOk ? "test-result--ok" : "test-result--error"}`} role="status">
                        <div className="test-result-head">
                          {verifiedOk ? <Check size={15} aria-hidden="true" /> : <Unplug size={15} aria-hidden="true" />}
                          <strong>{verifiedOk ? "Live completion succeeded" : r.ok ? "Reply received — not verified" : "Live completion failed"}</strong>
                          {r.model && <code>{displayModelName(r.model)}</code>}
                          {r.latencyMs !== undefined && <span className="muted-small">{formatLatency(r.latencyMs)}</span>}
                        </div>
                        {verifiedOk ? (
                          <p className="test-preview">{r.textPreview || "(empty response text — check the model output)"}</p>
                        ) : r.ok ? (
                          <p className="inline-error">
                            The provider replied, but not with the exact OPENEDITH_OK marker, so this connection is not verified.{" "}
                            {r.textPreview ? `Reply: ${r.textPreview}` : "The response was empty."}
                          </p>
                        ) : (
                          <p className="inline-error">
                            {r.error?.code ? `${r.error.code}: ` : ""}
                            {r.error?.message ?? "Unknown provider error"}
                          </p>
                        )}
                      </div>
                    );
                  })()}
                  {keyInfo && (
                    <SecretField
                      name={keyInfo.name}
                      label={keyInfo.label}
                      placeholder={keyInfo.placeholder}
                      secret
                      hint={keyInfo.hint}
                      onSave={saveSecret}
                      onDelete={deleteSecret}
                    />
                  )}
                  {provider.id === "openai-compatible" && (
                    <SecretField
                      name="provider.openai-compatible.baseUrl"
                      label="Custom free cloud base URL"
                      placeholder="https://free-cloud.example.com/v1"
                      hint="Public HTTPS endpoint only. Private, loopback, and link-local targets are rejected."
                      onSave={saveSecret}
                      onDelete={deleteSecret}
                    />
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="panel" aria-labelledby="speech-keys-title">
        <div className="panel-head">
          <h2 id="speech-keys-title">
            <KeyRound size={17} aria-hidden="true" /> Speech &amp; OAuth credentials
          </h2>
          <span className="panel-tag">WRITE-ONLY</span>
        </div>
        <p className="panel-sub">
          Cloud speech recognition is required for voice input and wake phrases. No local speech AI model is installed. OAuth client credentials
          are required before connecting Gmail or Outlook.
        </p>
        <div className="secret-columns">
          <div className="secret-group">
            <h3>Speech</h3>
            <SecretField
              name="provider.deepgram.apiKey"
              label="Deepgram API key (STT, free tier)"
              placeholder="Enter Deepgram key"
              secret
              hint="Used for cloud speech-to-text when selected or when STT provider is auto."
              onSave={saveSecret}
              onDelete={deleteSecret}
            />
            <SecretField
              name="provider.nvidia.sttBaseUrl"
              label="NVIDIA STT base URL (optional)"
              placeholder="https://…/v1"
              hint="OpenAI-compatible cloud transcription endpoint override for NVIDIA."
              onSave={saveSecret}
              onDelete={deleteSecret}
            />
            <SecretField
              name="provider.nvidia.ttsBaseUrl"
              label="NVIDIA TTS base URL (optional)"
              placeholder="https://…/v1"
              hint="OpenAI-compatible cloud speech synthesis endpoint override for NVIDIA."
              onSave={saveSecret}
              onDelete={deleteSecret}
            />
            <SecretField
              name="provider.openai-compatible.sttBaseUrl"
              label="Custom cloud STT base URL (optional)"
              placeholder="https://…/v1"
              hint="Public HTTPS endpoint for cloud transcription. Groq automatically uses https://api.groq.com/openai/v1/audio/transcriptions."
              onSave={saveSecret}
              onDelete={deleteSecret}
            />
            <SecretField
              name="provider.openai-compatible.ttsBaseUrl"
              label="Custom cloud TTS base URL (optional)"
              placeholder="https://…/v1"
              hint="Public HTTPS endpoint for cloud speech synthesis."
              onSave={saveSecret}
              onDelete={deleteSecret}
            />
          </div>
          <div className="secret-group">
            <h3>Email OAuth clients</h3>
            <SecretField
              name="oauth.google.clientId"
              label="Google OAuth client ID"
              placeholder="…apps.googleusercontent.com"
              onSave={saveSecret}
              onDelete={deleteSecret}
            />
            <SecretField
              name="oauth.google.clientSecret"
              label="Google OAuth client secret"
              placeholder="Enter Google client secret"
              secret
              hint="Use a desktop OAuth client with the loopback redirect URI http://127.0.0.1:21420/api/oauth/callback."
              onSave={saveSecret}
              onDelete={deleteSecret}
            />
            <SecretField
              name="oauth.microsoft.clientId"
              label="Microsoft OAuth client ID"
              placeholder="Application (client) ID"
              onSave={saveSecret}
              onDelete={deleteSecret}
            />
            <SecretField
              name="oauth.microsoft.clientSecret"
              label="Microsoft OAuth client secret"
              placeholder="Enter Microsoft client secret"
              secret
              hint="Use the same loopback redirect URI http://127.0.0.1:21420/api/oauth/callback."
              onSave={saveSecret}
              onDelete={deleteSecret}
            />
            <SecretField
              name="provider.groq.apiKey"
              label="Groq API key (also used for cloud Whisper STT and TTS when supported)"
              placeholder="gsk_…"
              secret
              onSave={saveSecret}
              onDelete={deleteSecret}
            />
          </div>
        </div>
      </section>

      <section className="panel" aria-labelledby="models-title">
        <div className="panel-head">
          <h2 id="models-title">Free model catalog</h2>
          <span className="panel-count">{models.length} eligible</span>
        </div>
        <p className="panel-sub">
          Discovered at runtime. Routing evaluates tool calling, reasoning, coding, speed, and provider health rather than parameter count alone.
        </p>
        {models.length === 0 ? (
          <div className="empty-state">
            <strong>No free models discovered yet.</strong>
            <p>Configure a provider key or start OmniRoute, then refresh providers. Nothing will be guessed or silently routed to a paid model.</p>
          </div>
        ) : (
          <div className="model-table-wrap">
            <table className="model-table">
              <thead>
                <tr>
                  <th scope="col">Model</th>
                  <th scope="col">Provider</th>
                  <th scope="col">Capabilities</th>
                  <th scope="col">Context</th>
                </tr>
              </thead>
              <tbody>
                {models.map((model) => (
                  <tr key={`${model.providerId}:${model.id}`}>
                    <td>
                      <code>{displayModelName(`${model.providerId}:${model.id}`)}</code>
                    </td>
                    <td>{humanizeToken(model.providerId)}</td>
                    <td>
                      <CapabilityChips model={model} />
                    </td>
                    <td className="mono nowrap">{model.contextLength ? `${Math.round(model.contextLength / 1000)}k` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel" aria-labelledby="email-title">
        <div className="panel-head">
          <h2 id="email-title">
            <Mail size={17} aria-hidden="true" /> Email accounts &amp; search
          </h2>
          <span className="panel-count">{accounts.length} account{accounts.length === 1 ? "" : "s"}</span>
        </div>
        <p className="panel-sub">
          Real authorized search with keyword expansion and pagination. Email content stays local unless “Share email content with cloud models” is
          enabled in Settings. Never enter raw account passwords here.
        </p>
        <div className="email-connect-row">
          <div className="inline-actions">
            <button className="btn btn--ghost" type="button" onClick={() => void connectEmail("gmail")} disabled={oauthBusy !== null}>
              <Link2 size={15} aria-hidden="true" /> {oauthBusy === "gmail" ? "Preparing…" : "Connect Gmail"}
            </button>
            <button className="btn btn--ghost" type="button" onClick={() => void connectEmail("outlook")} disabled={oauthBusy !== null}>
              <Link2 size={15} aria-hidden="true" /> {oauthBusy === "outlook" ? "Preparing…" : "Connect Outlook"}
            </button>
            <button className="btn btn--ghost" type="button" onClick={() => void loadAccounts()}>
              <RefreshCw size={15} aria-hidden="true" /> Refresh accounts
            </button>
          </div>
          {oauthInfo && (
            <div className={`oauth-box ${oauthInfo.error ? "oauth-box--error" : ""}`} role="status">
              {oauthInfo.error ? (
                <p className="inline-error">
                  <strong>{humanizeToken(oauthInfo.provider)} OAuth unavailable:</strong> {oauthInfo.error}
                </p>
              ) : (
                <>
                  <p>
                    <strong>Authorization URL ready for {humanizeToken(oauthInfo.provider)}.</strong> Complete the sign-in in your browser, then
                    refresh accounts. The provider redirects to the local loopback callback.
                  </p>
                  <div className="inline-actions">
                    <button
                      className="btn btn--primary btn--small"
                      type="button"
                      onClick={() => {
                        void openExternalUrl(oauthInfo.authUrl ?? "").then((opened) => {
                          if (!opened) onToast({ kind: "error", title: "Could not open authorization page", message: "The authorization URL was rejected or the browser could not be opened." });
                        });
                      }}
                    >
                      Open authorization page <ExternalLink size={14} aria-hidden="true" />
                    </button>
                    <code className="oauth-url">{truncate(oauthInfo.authUrl ?? "", 120)}</code>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {accounts.length === 0 ? (
          <p className="empty-state">No email accounts connected. Add OAuth client credentials above, then connect Gmail or Outlook.</p>
        ) : (
          <ul className="account-list">
            {accounts.map((account) => (
              <li key={account.id} className="account-item">
                <div>
                  <div className="record-title-row">
                    <strong>{account.email}</strong>
                    <span className={`status-badge status-badge--${account.connected ? "completed" : "paused"}`}>
                      {account.connected ? humanizeToken(account.provider) : "Disconnected"}
                    </span>
                    {account.provider === "fixture" && <span className="kind-badge">TEST FIXTURE</span>}
                  </div>
                  <span className="muted-small">
                    {account.label} · added {formatDateTime(account.createdAt)} · last sync {account.lastSyncAt ? formatDateTime(account.lastSyncAt) : "never"}
                  </span>
                </div>
                <button
                  className="icon-btn icon-btn--danger"
                  type="button"
                  aria-label={`Disconnect ${account.email}`}
                  onClick={() => void disconnectAccount(account)}
                  disabled={accountBusy === account.id}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}

        <form className="email-search-form" onSubmit={searchEmail}>
          <div className="field-row">
            <div className="field">
              <label htmlFor="email-account">Account</label>
              <select id="email-account" value={emailAccount} onChange={(event) => setEmailAccount(event.target.value)}>
                <option value="">Resolve automatically</option>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.email}
                  </option>
                ))}
              </select>
            </div>
            <div className="field grow">
              <label htmlFor="email-query">Search query</label>
              <input
                id="email-query"
                value={emailQuery}
                onChange={(event) => setEmailQuery(event.target.value)}
                placeholder="e.g. scout emails, from:leader@example.org, merit badges"
              />
            </div>
            <div className="field">
              <label htmlFor="email-read-state">Messages</label>
              <select id="email-read-state" value={emailReadState} onChange={(event) => setEmailReadState(event.target.value as "all" | "read" | "unread")}>
                <option value="all">Read &amp; unread</option>
                <option value="unread">Unread only</option>
                <option value="read">Read only</option>
              </select>
            </div>
            <div className="field field--narrow">
              <label htmlFor="email-limit">Limit</label>
              <input
                id="email-limit"
                type="number"
                min={1}
                max={100}
                value={emailLimit}
                onChange={(event) => setEmailLimit(Number(event.target.value))}
              />
            </div>
            <button className="btn btn--primary align-end" type="submit" disabled={emailSearching || !emailQuery.trim()}>
              <Search size={15} aria-hidden="true" /> {emailSearching ? "Searching…" : "Search mail"}
            </button>
          </div>
        </form>
        {emailError && (
          <p className="form-error" role="alert">
            {emailError}
          </p>
        )}
        {emailResult && (
          <div className="email-results">
            <div className="email-result-head">
              <span className={`status-pill status-pill--${emailResult.status}`}>{humanizeToken(emailResult.status)}</span>
              <span className="muted-small">
                {emailResult.accountEmail ? `${emailResult.accountEmail} · ` : ""}
                {emailResult.messages.length} shown · {emailResult.scanned} scanned
                {emailResult.truncated ? " · results truncated" : ""}
              </span>
            </div>
            <p className="email-detail">{emailResult.detail}</p>
            {emailResult.expandedTerms.length > 0 && (
              <div className="tag-row">
                <span className="meta-label">Expanded terms</span>
                {emailResult.expandedTerms.map((term) => (
                  <span key={term} className="mini-tag">
                    {term}
                  </span>
                ))}
              </div>
            )}
            {emailResult.messages.length === 0 ? (
              <p className="empty-state">
                {emailResult.status === "no_results"
                  ? "No messages matched the completed search."
                  : "No messages available — see the status and detail above; this is not proof that no mail exists."}
              </p>
            ) : (
              <ul className="email-list">
                {emailResult.messages.map((message) => (
                  <li key={message.id} className={`email-item ${message.unread ? "email-item--unread" : ""}`}>
                    <div className="email-item-main">
                      <div className="email-item-top">
                        <strong>{message.subject || "(no subject)"}</strong>
                        {message.unread && <span className="unread-dot" aria-label="Unread" />}
                        <span className="muted-small nowrap">{formatDateTime(message.date)}</span>
                      </div>
                      <span className="email-from">From: {message.from}</span>
                      <p className="email-snippet">{message.snippet || "(no snippet)"}</p>
                      <div className="tag-row">
                        {message.labels.slice(0, 5).map((label) => (
                          <span key={label} className="mini-tag">
                            {label}
                          </span>
                        ))}
                        {message.hasAttachments && <span className="mini-tag mini-tag--alt">Attachment</span>}
                      </div>
                    </div>
                    <button className="btn btn--ghost btn--small" type="button" onClick={() => void openMessage(message)} disabled={readBusyId === message.id}>
                      {readBusyId === message.id ? "Loading…" : "Read"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {readError && (
              <p className="form-error" role="alert">
                {readError}
              </p>
            )}
            {readMessage && (
              <article className="email-reader" aria-label={`Message: ${readMessage.subject}`}>
                <header>
                  <p className="eyebrow">FULL MESSAGE</p>
                  <h3>{readMessage.subject || "(no subject)"}</h3>
                  <p className="muted-small">
                    From {readMessage.from} · To {readMessage.to.join(", ") || "—"} · {formatDateTime(readMessage.date)}
                  </p>
                </header>
                <pre className="email-body">{readMessage.bodyText || readMessage.snippet || "(no readable body returned)"}</pre>
              </article>
            )}
          </div>
        )}
        <details className="raw-details">
          <summary>Raw provider bundle JSON (for debugging)</summary>
          <pre className="code-block">{bundle ? pretty(bundle) : "Not loaded."}</pre>
        </details>
      </section>

      <div className="privacy-note">
        <ShieldCheck size={15} aria-hidden="true" />
        <p>
          OpenEdith never sends credentials to the HUD after storage. Provider keys go directly to the local backend over loopback and are kept in
          Keychain on macOS or DPAPI on Windows.
        </p>
      </div>
    </div>
  );
}
