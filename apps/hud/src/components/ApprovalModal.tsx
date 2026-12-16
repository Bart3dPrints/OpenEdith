import { useEffect, useRef } from "react";
import { AlertTriangle, Check, Clock3, ShieldAlert, X } from "lucide-react";
import type { ApprovalRecord } from "@openedith/contracts";
import { formatCountdown, formatDateTime, humanizeToken, pretty } from "../lib/format";

interface ApprovalModalProps {
  approval: ApprovalRecord;
  now: number;
  busy: boolean;
  error: string | null;
  onDecide: (approve: boolean) => Promise<void>;
}

export function ApprovalModal({ approval, now, busy, error, onDecide }: ApprovalModalProps) {
  const denyRef = useRef<HTMLButtonElement>(null);
  const expiresAt = Date.parse(approval.expiresAt);
  const remaining = Number.isFinite(expiresAt) ? Math.max(0, expiresAt - now) : 0;
  const expired = remaining <= 0;

  useEffect(() => {
    denyRef.current?.focus();
  }, [approval.id]);

  return (
    <div className="modal-backdrop" role="presentation">
      <section className="approval-modal" role="alertdialog" aria-modal="true" aria-labelledby="approval-title" aria-describedby="approval-summary">
        <header className="approval-head">
          <div className="approval-mark" aria-hidden="true">
            <ShieldAlert size={22} />
          </div>
          <div>
            <p className="eyebrow">ONE-TIME ACTION APPROVAL</p>
            <h2 id="approval-title">{approval.title}</h2>
          </div>
          <span className={`risk-badge risk-badge--${approval.risk}`}>{humanizeToken(approval.risk)}</span>
        </header>

        <p id="approval-summary" className="approval-summary">
          {approval.summary}
        </p>

        <div className="approval-meta">
          <span>
            <span className="meta-label">Tool</span>
            <code>{approval.tool}</code>
          </span>
          <span>
            <span className="meta-label">Requested</span>
            {formatDateTime(approval.createdAt)}
          </span>
          <span className={expired ? "text-danger" : remaining < 30_000 ? "text-warn" : ""}>
            <Clock3 size={13} aria-hidden="true" />
            {expired ? "Expired — deny or retry the task" : `Expires in ${formatCountdown(remaining)}`}
          </span>
        </div>

        <div className="approval-args">
          <div className="section-label-row">
            <span className="meta-label">Exact arguments</span>
            <span className="muted-small">Sensitive keys are redacted before display</span>
          </div>
          <pre>{pretty(approval.arguments)}</pre>
        </div>

        <div className="approval-notice">
          <AlertTriangle size={15} aria-hidden="true" />
          <p>
            Approval applies only to this exact action and argument set. It cannot be reused for future actions. A previous “yes” never
            authorizes this request.
          </p>
        </div>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        <footer className="approval-actions">
          <button ref={denyRef} className="btn btn--ghost" type="button" onClick={() => void onDecide(false)} disabled={busy}>
            <X size={16} aria-hidden="true" />
            Deny action
          </button>
          <button className="btn btn--approve" type="button" onClick={() => void onDecide(true)} disabled={busy}>
            <Check size={16} aria-hidden="true" />
            {busy ? "Submitting…" : "Approve once"}
          </button>
        </footer>
      </section>
    </div>
  );
}
