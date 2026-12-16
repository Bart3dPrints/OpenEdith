import { useState, type FormEvent } from "react";
import { ArrowRight, KeyRound, LockKeyhole, ShieldCheck } from "lucide-react";
import { StateOrb } from "./StateOrb";
import { describeError, pairBrowserSession } from "../lib/api";

interface PairingScreenProps {
  onPaired: () => Promise<void> | void;
}

export function PairingScreen({ onPaired }: PairingScreenProps) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (code.trim().length < 4) {
      setError("Enter the 6-digit pairing code from the OpenEdith app or backend terminal.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await pairBrowserSession(code);
      setCode("");
      await onPaired();
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pairing-screen">
      <div className="pairing-grid" aria-hidden="true" />
      <section className="pairing-card" aria-labelledby="pairing-title">
        <div className="pairing-orb-row">
          <StateOrb state="standby" size="md" />
          <div>
            <p className="eyebrow">OPENEDITH · LOCAL CONSOLE</p>
            <h1 id="pairing-title">Link this browser HUD</h1>
            <p className="pairing-lead">
              The local service only trusts paired clients. Enter the one-time code shown in the desktop app or the backend terminal.
            </p>
          </div>
        </div>
        <form className="pairing-form" onSubmit={submit}>
          <label htmlFor="pairing-code">Pairing code</label>
          <div className="pairing-input-row">
            <div className="input-with-icon">
              <KeyRound size={16} aria-hidden="true" />
              <input
                id="pairing-code"
                name="pairing-code"
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/[^0-9A-Za-z]/g, "").slice(0, 8))}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="6 digits"
                aria-describedby={error ? "pairing-error" : "pairing-help"}
                aria-invalid={Boolean(error)}
                disabled={busy}
                autoFocus
              />
            </div>
            <button className="btn btn--primary" type="submit" disabled={busy || code.trim().length < 4}>
              {busy ? "Linking…" : "Link HUD"}
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          </div>
          <p id="pairing-help" className="field-hint">
            Get the code from <span className="mono">Diagnostics → Browser pairing code</span> in the desktop app, or from the server startup log.
          </p>
          {error && (
            <p id="pairing-error" className="form-error" role="alert">
              {error}
            </p>
          )}
        </form>
        <div className="pairing-foot">
          <span>
            <LockKeyhole size={14} aria-hidden="true" /> Loopback only · 127.0.0.1
          </span>
          <span>
            <ShieldCheck size={14} aria-hidden="true" /> HttpOnly session · No telemetry
          </span>
        </div>
      </section>
    </div>
  );
}
