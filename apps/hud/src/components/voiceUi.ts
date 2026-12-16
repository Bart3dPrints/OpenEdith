import type { CaptureState } from "../lib/voice";

export function captureStateLabel(state: CaptureState, micEnabled: boolean, noiseHandling: string): string {
  if (!micEnabled && state === "idle") return "Off";
  switch (state) {
    case "idle":
      return "Microphone off";
    case "requesting":
      return "Requesting microphone permission…";
    case "ready":
      return noiseHandling === "off" ? "Listening (noise handling off)" : "Listening for speech";
    case "capturing":
      return "Capturing speech…";
    case "stopping":
      return "Finishing speech segment…";
    case "transcribing":
      return "Transcribing with cloud STT…";
    case "processing":
      return "Paused while EDITH handles the turn…";
    case "denied":
      return "Microphone permission denied";
    case "unavailable":
      return "Microphone unavailable";
    case "error":
      return "Microphone error";
    default:
      return "Microphone off";
  }
}

export function microphoneHealthForDisplay(
  micEnabled: boolean,
  captureState: CaptureState,
  backendState: "off" | "ready" | "denied" | "unavailable" | "active" | "transcribing" | "error",
  errorCode?: string | null,
): { tone: "ok" | "warn" | "danger" | "muted"; label: string; value: string } {
  if (!micEnabled) {
    if (errorCode === "microphone_permission_denied") return { tone: "danger", label: "Microphone", value: "Permission denied" };
    if (errorCode && errorCode.startsWith("microphone_")) {
      return { tone: "danger", label: "Microphone", value: errorCode === "microphone_disconnected" ? "Disconnected" : "Unavailable" };
    }
    if (errorCode === "recorder_unavailable" || errorCode === "recorder_error") return { tone: "danger", label: "Microphone", value: "Recorder error" };
    // A backend voice session (for example a follow-up window after a text turn) can be
    // "active" while this window is not capturing; never show that as an active microphone.
    if (backendState === "off" || backendState === "active" || backendState === "transcribing" || backendState === "ready") {
      return { tone: "muted", label: "Microphone", value: "Off" };
    }
    return { tone: backendState === "error" || backendState === "denied" || backendState === "unavailable" ? "danger" : "muted", label: "Microphone", value: backendState };
  }
  if (captureState === "capturing") return { tone: "ok", label: "Microphone", value: "Capturing speech" };
  if (captureState === "transcribing") return { tone: "warn", label: "Microphone", value: "Transcribing" };
  if (captureState === "processing") return { tone: "warn", label: "Microphone", value: "Paused during turn" };
  if (captureState === "ready") return { tone: "ok", label: "Microphone", value: "Listening" };
  if (captureState === "requesting") return { tone: "warn", label: "Microphone", value: "Requesting permission" };
  if (captureState === "denied") return { tone: "danger", label: "Microphone", value: "Permission denied" };
  if (captureState === "unavailable") return { tone: "danger", label: "Microphone", value: "Unavailable" };
  if (captureState === "error") return { tone: "danger", label: "Microphone", value: "Error" };
  return { tone: "muted", label: "Microphone", value: captureState };
}
