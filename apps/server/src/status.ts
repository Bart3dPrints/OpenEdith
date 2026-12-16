import { arch as osArch, platform as osPlatform, release as osRelease } from "node:os";
import type {
  ConnectionHealth,
  DiagnosticReport,
  ProviderHealth,
  ServiceDiagnostics,
  StatusSnapshot,
} from "@openedith/contracts";
import type { ConversationService } from "./conversation/service";
import type { ConversationMachine } from "./conversation/machine";
import type { AudioGuardStatus } from "./voice/guard";
import type { AppConfig } from "./config";
import type { ToolExecutor } from "./agent/executor";
import type { ProviderRegistry } from "./providers/registry";
import type { PermissionManager } from "./security/permissions";
import type { SettingsService } from "./settings/service";
import type { SpeechProviderStatus, SpeechToTextService } from "./voice/stt";
import type { TextToSpeechService } from "./voice/tts";
import type { NoiseAnalysis } from "./voice/noise";
import type { AudioOutputGuard } from "./voice/guard";

export interface StatusDeps {
  config: AppConfig;
  machine: ConversationMachine;
  conversation: ConversationService;
  settings: SettingsService;
  permissions: PermissionManager;
  providerRegistry: ProviderRegistry;
  guard: AudioOutputGuard;
  stt: SpeechToTextService;
  tts: TextToSpeechService;
  executor: ToolExecutor;
}

export interface StatusBundle {
  snapshot: StatusSnapshot;
  providers: ProviderHealth[];
  sttStatus: SpeechProviderStatus;
  ttsStatus: SpeechProviderStatus;
  audioGuard: AudioGuardStatus;
  noise: NoiseAnalysis;
  warnings: string[];
}

function resolveAiGateway(providers: ProviderHealth[]): ConnectionHealth["aiGateway"] {
  if (providers.some((provider) => provider.status === "online")) return "online";
  const configured = providers.filter((provider) => provider.configured);
  if (configured.length === 0) return "unconfigured";
  return "degraded";
}

export async function computeStatus(deps: StatusDeps): Promise<StatusBundle> {
  const settings = deps.settings.get();
  const [providers, sttStatus, ttsStatus] = await Promise.all([
    deps.providerRegistry.getHealth(false),
    deps.stt.status(),
    deps.tts.status(),
  ]);
  const conversation = deps.machine.snapshot();
  const audioGuard = deps.guard.status();
  const noise = deps.conversation.getNoise();
  const activeTools = deps.executor.getActiveTools();
  const warnings: string[] = [...deps.settings.getWarnings()];

  if (!sttStatus.configured) warnings.push(`Speech recognition is not configured: ${sttStatus.detail}`);
  else if (sttStatus.detail.startsWith("Last error:")) warnings.push(`Speech recognition: ${sttStatus.detail}`);
  if (!ttsStatus.configured) warnings.push(`Speech synthesis is not configured: ${ttsStatus.detail}`);
  if (settings.speakerMode === "enrolled_only" && !settings.guestMode) {
    warnings.push("Enrolled-speaker-only activation is selected, but no cloud speaker-verification provider is configured. Voice activation is blocked; choose “Anyone” or enable Guest mode.");
  }
  const omni = providers.find((provider) => provider.id === "omniroute");
  if (omni && omni.status !== "online") warnings.push(`OmniRoute gateway: ${omni.detail}`);
  const online = providers.filter((provider) => provider.status === "online");
  if (online.length === 0) {
    warnings.push("No free cloud chat provider is currently online. Configure a provider key or start OmniRoute. Local AI models are never used.");
  }

  const microphone: ConnectionHealth["microphone"] =
    conversation.state === "disabled"
      ? "off"
      : conversation.state === "transcribing"
        ? "transcribing"
        : conversation.state === "listening" || conversation.state === "followup_listening" || conversation.state === "wake_detected"
          ? "active"
          : "ready";
  const speechProvider: ConnectionHealth["speechProvider"] = !sttStatus.configured
    ? "unconfigured"
    : sttStatus.detail.startsWith("Last error:")
      ? "error"
      : "ready";

  const connections: ConnectionHealth = {
    backend: "online",
    aiGateway: resolveAiGateway(providers),
    microphone,
    speechProvider,
    activeTools,
  };

  const diagnostics: ServiceDiagnostics = {
    audioGuard,
    stt: { provider: sttStatus.provider, configured: sttStatus.configured, detail: sttStatus.detail },
    tts: { provider: ttsStatus.provider, configured: ttsStatus.configured, detail: ttsStatus.detail },
    noise: {
      condition: noise.condition,
      rms: noise.rms,
      noiseFloor: noise.noiseFloor,
      speechThreshold: noise.speechThreshold,
    },
    providers,
    warnings,
  };

  const snapshot: StatusSnapshot = {
    app: {
      name: "OpenEdith",
      version: deps.config.version,
      apiVersion: deps.config.apiVersion,
      platform: process.platform,
      devMode: deps.config.devMode,
    },
    conversation: {
      state: conversation.state,
      conversationId: conversation.conversationId,
      followUpDeadline: conversation.followUpDeadline,
      followUpMs: conversation.followUpMs,
      endOfSpeechMs: conversation.endOfSpeechMs,
      unlimitedConversation: conversation.unlimitedConversation,
    },
    activeModel: deps.conversation.getActiveModel(),
    connections,
    diagnostics,
    activeTools,
    pendingApprovals: deps.permissions.approvals.pending().length,
    settings: {
      theme: settings.theme,
      reducedMotion: settings.reducedMotion,
      compactMode: settings.compactMode,
      voiceOutputEnabled: settings.voiceOutputEnabled,
    },
    audioGuard,
    pairingRequired: true,
  };

  return { snapshot, providers, sttStatus, ttsStatus, audioGuard, noise, warnings };
}

export interface DiagnosticsExtras {
  generatedAt: string;
  appVersion: string;
  platform: string;
  arch: string;
  versions: Record<string, string>;
  services: {
    audioGuard: AudioGuardStatus;
    stt: SpeechProviderStatus;
    tts: SpeechProviderStatus;
    noise: { condition: string; rms: number; noiseFloor: number; speechThreshold: number };
    warnings: string[];
  };
  providers: ProviderHealth[];
  settingsHealth: { valid: boolean; errors: string[] };
  audioGuard: AudioGuardStatus;
  warnings: string[];
  conversation: StatusSnapshot["conversation"];
  runtime: { devMode: boolean; port: number; fixtureMode: boolean; dataDir: string };
}

export function buildDiagnosticReport(deps: StatusDeps, bundle: StatusBundle): DiagnosticReport & DiagnosticsExtras {
  const settingsWarnings = deps.settings.getWarnings();
  const generatedAt = new Date().toISOString();
  return {
    generatedAt,
    appVersion: deps.config.version,
    platform: process.platform,
    arch: osArch(),
    versions: {
      bun: typeof Bun !== "undefined" ? Bun.version : "unknown",
      node: process.version,
      os: `${osPlatform()} ${osRelease()}`,
      api: deps.config.apiVersion,
    },
    services: {
      audioGuard: bundle.audioGuard,
      stt: bundle.sttStatus,
      tts: bundle.ttsStatus,
      noise: {
        condition: bundle.noise.condition,
        rms: bundle.noise.rms,
        noiseFloor: bundle.noise.noiseFloor,
        speechThreshold: bundle.noise.speechThreshold,
      },
      warnings: bundle.warnings,
    },
    providers: bundle.providers,
    settingsHealth: { valid: settingsWarnings.length === 0, errors: settingsWarnings },
    audioGuard: bundle.audioGuard,
    warnings: bundle.warnings,
    conversation: bundle.snapshot.conversation,
    runtime: { devMode: deps.config.devMode, port: deps.config.port, fixtureMode: deps.config.fixtureMode, dataDir: deps.config.dataDir },
  };
}
