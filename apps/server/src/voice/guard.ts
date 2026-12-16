export interface AudioGuardStatus {
  devMode: boolean;
  audibleAllowed: boolean;
  reason: string;
}

/**
 * Hard code-level guard. Playback is possible only in a non-development build with an
 * explicit release opt-in. Both conditions are false in the current mission.
 */
export class AudioOutputGuard {
  constructor(
    private readonly devMode: boolean,
    private readonly allowAudibleEnv: boolean,
  ) {}

  status(): AudioGuardStatus {
    if (this.devMode) {
      return {
        devMode: true,
        audibleAllowed: false,
        reason: "Development audio guard is active. Audible output is blocked for the entire build mission.",
      };
    }
    if (!this.allowAudibleOutputAllowed()) {
      return {
        devMode: false,
        audibleAllowed: false,
        reason: "Audible output requires explicit release opt-in (EDITH_ALLOW_AUDIBLE_OUTPUT=1 with EDITH_DEV_MODE=0).",
      };
    }
    return {
      devMode: false,
      audibleAllowed: true,
      reason: "Release mode with explicit audible output opt-in. Playback still requires user setting voiceOutputEnabled and a separate user approval.",
    };
  }

  private allowAudibleOutputAllowed(): boolean {
    return this.allowAudibleEnv === true;
  }

  canPlay(): boolean {
    return this.status().audibleAllowed;
  }

  assertPlaybackAllowed(): void {
    const status = this.status();
    if (!status.audibleAllowed) {
      const error = new Error(status.reason);
      (error as Error & { code?: string }).code = "audio_guard_active";
      throw error;
    }
  }

  /** All TTS playback paths must call this, regardless of what a caller claims about the environment. */
  play(_audio: unknown): never {
    this.assertPlaybackAllowed();
    throw new Error("Audio playback is not implemented in this build. The HUD never plays audio.");
  }
}
