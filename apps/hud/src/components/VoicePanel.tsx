import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Ear,
  Mic,
  MicOff,
  Radio,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserCheck,
  X,
} from "lucide-react";
import type { Settings, WakeEvent } from "@openedith/contracts";
import { apiRequest, describeError } from "../lib/api";
import { formatClock, humanizeToken, truncate } from "../lib/format";
import type { VoiceController } from "../hooks/useVoice";
import { classifyVoiceError } from "../lib/voice";
import type { ToastItem } from "../lib/ui";
import { captureStateLabel } from "./voiceUi";

interface VoiceProfileView {
  id: string;
  name: string;
  createdAt: string;
}

interface VoicePanelProps {
  voice: VoiceController;
  settings: Settings | null;
  wakeEvents: WakeEvent[];
  patchSettings: (patch: Partial<Settings>) => Promise<unknown>;
  onToast: (toast: Omit<ToastItem, "id">) => void;
}

export function VoicePanel({ voice, settings, wakeEvents, patchSettings, onToast }: VoicePanelProps) {
  const [calibrationOpen, setCalibrationOpen] = useState(false);
  const [profiles, setProfiles] = useState<VoiceProfileView[]>([]);
  const [profileBackend, setProfileBackend] = useState<string>("");
  const [profileError, setProfileError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [sensDraft, setSensDraft] = useState(settings?.wakeSensitivity ?? 0.65);
  const sensBusyRef = useRef(false);
  const sensCommittedRef = useRef(settings?.wakeSensitivity ?? 0.65);

  useEffect(() => {
    if (settings) {
      setSensDraft(settings.wakeSensitivity);
      sensCommittedRef.current = settings.wakeSensitivity;
    }
  }, [settings?.wakeSensitivity]);

  const loadProfiles = useCallback(async () => {
    setProfileError(null);
    try {
      const data = await apiRequest<{ profiles: VoiceProfileView[]; backend: string }>("/api/voice/profiles");
      setProfiles(data.profiles);
      setProfileBackend(data.backend);
    } catch (caught) {
      setProfileError(describeError(caught));
    }
  }, []);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  async function deleteEnrollments() {
    if (!window.confirm("Delete all enrolled voice signatures? Speaker recognition will have no profiles until you enroll again.")) return;
    setDeleting(true);
    setProfileError(null);
    try {
      const data = await apiRequest<{ deleted: number }>("/api/voice/profiles", { method: "DELETE" });
      onToast({ kind: "success", title: "Voice enrollment data deleted", message: `${data.deleted} profile${data.deleted === 1 ? "" : "s"} removed.` });
      await loadProfiles();
    } catch (caught) {
      setProfileError(describeError(caught));
    } finally {
      setDeleting(false);
    }
  }

  async function commitSensitivity() {
    if (!settings || sensBusyRef.current) return;
    const next = Math.min(1, Math.max(0, Number(sensDraft)));
    if (next === settings.wakeSensitivity || next === sensCommittedRef.current) return;
    sensCommittedRef.current = next;
    sensBusyRef.current = true;
    try {
      await patchSettings({ wakeSensitivity: next });
    } catch (caught) {
      onToast({ kind: "error", title: "Could not save wake sensitivity", message: describeError(caught) });
      sensCommittedRef.current = settings.wakeSensitivity;
      setSensDraft(settings.wakeSensitivity);
    } finally {
      sensBusyRef.current = false;
    }
  }

  async function changeDevice(deviceId: string) {
    await voice.changeDevice(deviceId);
  }

  const level = voice.level;
  const levelPercent = Math.round(level.meter * 100);
  const thresholdPercent = Math.min(100, Math.round(Math.sqrt(Math.max(0, level.threshold) * 14) * 100));
  const micBusy = voice.state === "requesting";
  const stateLabel = captureStateLabel(voice.state, Boolean(voice.micEnabled), settings?.noiseHandling ?? "auto");
  const errorDisplay = voice.error ? (voice.errorInfo ?? classifyVoiceError(voice.error.code, voice.error.message)) : null;
  const recentDiagnostics = [...voice.diagnostics].slice(-12).reverse();
  const currentMic = settings?.microphoneId || "default";
  const deviceOptions = voice.devices.length > 0 ? voice.devices : [{ deviceId: "default", label: "System default microphone" }];
  const hasCurrent = deviceOptions.some((device) => device.deviceId === currentMic);

  return (
    <section className="voice-dock" aria-label="Voice input and microphone calibration">
      <div className="voice-main-row">
        <button
          type="button"
          className={`mic-button ${voice.micEnabled ? "mic-button--on" : ""} ${voice.error ? "mic-button--error" : ""}`}
          onClick={() => {
            if (micBusy) return;
            if (voice.micEnabled) voice.stop();
            else void voice.start();
          }}
          aria-pressed={voice.micEnabled}
          aria-label={voice.micEnabled ? "Turn microphone off" : "Enable microphone"}
          title={voice.micEnabled ? "Turn microphone off" : "Enable microphone"}
          disabled={micBusy}
        >
          {voice.micEnabled ? <Mic size={19} aria-hidden="true" /> : <MicOff size={19} aria-hidden="true" />}
        </button>

        <div className="voice-status-block">
          <div className="voice-status-top">
            <span className="voice-state-label">
              <span className={`dot ${voice.micEnabled ? "dot--live" : "dot--muted"}`} />
              {voice.micEnabled ? (voice.level.speaking ? "Speech detected — capturing" : stateLabel) : "Microphone off"}
            </span>
            <span className="voice-engine-tag">
              <Radio size={12} aria-hidden="true" /> PREROLL PCM · CLOUD STT
            </span>
          </div>
          <div
            className="level-meter"
            role="meter"
            aria-label="Microphone input level"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={levelPercent}
            aria-valuetext={`${levelPercent} percent`}
          >
            <div className="level-fill" style={{ width: `${levelPercent}%` }} />
            <div className="level-threshold" style={{ left: `${thresholdPercent}%` }} title={`Speech threshold at ${thresholdPercent}% of meter`} />
          </div>
          <div className="voice-readouts">
            <span>Noise: {humanizeToken(level.condition)}</span>
            <span>Floor {level.noiseFloor.toFixed(4)}</span>
            <span>Threshold {level.threshold.toFixed(4)}</span>
            <span>Pre-roll 0.75 s</span>
            <span>Wake sensitivity {(settings?.wakeSensitivity ?? 0.65).toFixed(2)}</span>
          </div>
        </div>

        <button
          type="button"
          className="btn btn--ghost btn--small voice-cal-toggle"
          aria-expanded={calibrationOpen}
          aria-controls="voice-calibration"
          onClick={() => setCalibrationOpen((open) => !open)}
        >
          {calibrationOpen ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
          Calibration
        </button>
      </div>

      {voice.error && errorDisplay && (
        <div className="voice-error" role="alert">
          <AlertCircle size={15} aria-hidden="true" />
          <div className="voice-error-copy">
            <strong>{errorDisplay.title}</strong>
            <p>{errorDisplay.message}</p>
            {errorDisplay.hint && errorDisplay.hint !== errorDisplay.message && <p className="field-hint">{errorDisplay.hint}</p>}
          </div>
          <button className="icon-btn icon-btn--small" type="button" aria-label="Dismiss voice error" onClick={voice.clearError}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {calibrationOpen && (
        <div id="voice-calibration" className="voice-calibration">
          <div className="calibration-grid">
            <div className="calibration-card">
              <h3>
                <Ear size={15} aria-hidden="true" /> Input &amp; detection
              </h3>
              <div className="field">
                <label htmlFor="voice-device">Input microphone</label>
                <div className="tag-add-row">
                  <select id="voice-device" value={hasCurrent ? currentMic : (deviceOptions[0]?.deviceId ?? "default")} onChange={(event) => void changeDevice(event.target.value)}>
                    {!hasCurrent && <option value={currentMic}>{currentMic} (not currently detected)</option>}
                    {deviceOptions.map((device) => (
                      <option key={device.deviceId} value={device.deviceId}>
                        {device.label}
                      </option>
                    ))}
                  </select>
                  <button className="icon-btn" type="button" aria-label="Scan audio input devices" title="Scan audio input devices" onClick={() => void voice.refreshDevices()}>
                    <RefreshCw size={15} aria-hidden="true" />
                  </button>
                </div>
                <p className="field-hint">Microphone audio is captured as continuous PCM in memory with a 0.75 s pre-roll so sentence starts are not cut off. Only the short WAV utterance is uploaded after local voice-activity detection; ambient audio is never saved.</p>
              </div>

              <div className="slider-control">
                <label htmlFor="wake-sensitivity-cal">Wake sensitivity</label>
                <input
                  id="wake-sensitivity-cal"
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={sensDraft}
                  onChange={(event) => setSensDraft(Number(event.target.value))}
                  onPointerUp={() => void commitSensitivity()}
                  onKeyUp={() => void commitSensitivity()}
                  onBlur={() => void commitSensitivity()}
                />
                <output className="slider-value">{Number(sensDraft).toFixed(2)}</output>
              </div>
              <dl className="kv-grid kv-grid--compact">
                <div>
                  <dt>Noise handling</dt>
                  <dd>{humanizeToken(settings?.noiseHandling ?? "auto")}</dd>
                </div>
                <div>
                  <dt>End-of-speech pause</dt>
                  <dd>{settings?.endOfSpeechMs ?? 1200} ms</dd>
                </div>
                <div>
                  <dt>Zero-crossing rate</dt>
                  <dd>{level.zeroCrossingRate.toFixed(3)}</dd>
                </div>
                <div>
                  <dt>Detector</dt>
                  <dd>Transcript match (cloud STT)</dd>
                </div>
                <div>
                  <dt>Capture format</dt>
                  <dd>16-bit PCM WAV</dd>
                </div>
                <div>
                  <dt>Pre-roll buffer</dt>
                  <dd>750 ms</dd>
                </div>
              </dl>
              {voice.lastHeard && (
                <p className="last-heard">
                  <span className="meta-label">Last transcript</span> “{truncate(voice.lastHeard, 160)}”
                </p>
              )}
              {voice.lastWake && (
                <p className={`last-heard ${voice.lastWake.detected ? "last-heard--ok" : ""}`}>
                  <span className="meta-label">Last wake check</span> {voice.lastWake.detected ? `Accepted “${voice.lastWake.matchedPhrase ?? "wake phrase"}”` : "Not a wake phrase"}
                  {voice.lastWake.confidence ? ` · confidence ${voice.lastWake.confidence.toFixed(2)}` : ""}
                </p>
              )}
              <div className="diagnostics-inline">
                <div className="diagnostics-inline-head">
                  <span className="meta-label">Recent voice diagnostics</span>
                  {voice.diagnostics.length > 0 && (
                    <button className="link-btn" type="button" onClick={voice.clearDiagnostics}>
                      Clear
                    </button>
                  )}
                </div>
                {recentDiagnostics.length === 0 ? (
                  <p className="field-hint">Capture, wake, transcription and error events appear here with timestamps. Audio itself is never stored.</p>
                ) : (
                  <ul className="wake-history">
                    {recentDiagnostics.map((entry, index) => (
                      <li key={`${entry.at}-${index}`} className={entry.kind === "error" ? "wake-item" : "wake-item wake-item--accepted"}>
                        <div className="wake-item-top">
                          <span className={`status-badge status-badge--${entry.kind === "error" ? "cancelled" : "completed"}`}>{humanizeToken(entry.kind)}</span>
                          <span className="mono muted-small">{formatClock(entry.at)}</span>
                        </div>
                        <p className="wake-transcript">{truncate(entry.message, 200)}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="calibration-card">
              <h3>
                <ShieldCheck size={15} aria-hidden="true" /> Wake event history
              </h3>
              {wakeEvents.length === 0 ? (
                <p className="empty-state empty-state--tight">No wake events received in this session. Accepted and rejected wake checks appear here with confidence and reason.</p>
              ) : (
                <ul className="wake-history">
                  {[...wakeEvents].slice(-20).reverse().map((event) => (
                    <li key={event.id} className={event.accepted ? "wake-item wake-item--accepted" : "wake-item"}>
                      <div className="wake-item-top">
                        <span className={`status-badge status-badge--${event.accepted ? "completed" : "cancelled"}`}>{event.accepted ? "Accepted" : "Rejected"}</span>
                        <span className="mono muted-small">{formatClock(event.at)}</span>
                        <span className="muted-small">confidence {event.confidence.toFixed(2)}</span>
                      </div>
                      <p className="wake-transcript">“{truncate(event.transcript, 140)}”</p>
                      <span className="muted-small">
                        {event.matchedPhrase ? `Phrase: ${event.matchedPhrase} · ` : ""}
                        {event.reason}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="field-hint">History is in memory only, capped at 20 entries, and is not persisted as ambient audio.</p>
            </div>

            <div className="calibration-card">
              <h3>
                <UserCheck size={15} aria-hidden="true" /> Speaker recognition
              </h3>
              <p className="field-hint">
                Optional convenience only — never authentication for sensitive actions. Mode: {humanizeToken(settings?.speakerMode ?? "anyone")}
                {settings?.guestMode ? " · guest mode on" : ""}.
              </p>
              {profileError && (
                <p className="form-error" role="alert">
                  {profileError}
                </p>
              )}
              {profiles.length === 0 ? (
                <p className="empty-state empty-state--tight">
                  <strong>No voice profiles enrolled.</strong>
                  {profileBackend ? ` Enrollment backend: ${profileBackend}.` : ""} Speaker recognition is unavailable until profiles exist and a cloud
                  voice-signature provider is configured.
                </p>
              ) : (
                <ul className="profile-list">
                  {profiles.map((profile) => (
                    <li key={profile.id}>
                      <strong>{profile.name}</strong>
                      <span className="muted-small">enrolled {formatClock(profile.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              )}
              {settings?.speakerMode === "enrolled_only" && profiles.length === 0 && !settings.guestMode && (
                <p className="inline-error">Enrolled-only mode is selected, but no voice profiles are enrolled. Wake activation may be blocked; text chat remains available.</p>
              )}
              <button className="btn btn--danger-ghost btn--small" type="button" onClick={() => void deleteEnrollments()} disabled={deleting || profiles.length === 0}>
                <Trash2 size={14} aria-hidden="true" /> {deleting ? "Deleting…" : "Delete voice enrollment data"}
              </button>
              {profileBackend && <p className="field-hint">Storage: {profileBackend}. This is a convenience feature, not sufficient authentication.</p>}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
