import type { CapabilityItem, CapabilityReport, ProviderHealth } from "@openedith/contracts";
import type { Clock } from "./core/clock";
import { SystemClock } from "./core/clock";
import type { EmailService } from "./integrations/email/service";
import type { ProviderRegistry } from "./providers/registry";
import type { SecretStore } from "./security/secrets";
import type { SettingsService } from "./settings/service";
import type { ToolRegistry } from "./tools/registry";
import type { AudioOutputGuard } from "./voice/guard";
import type { SpeechToTextService } from "./voice/stt";
import type { TextToSpeechService } from "./voice/tts";

export interface CapabilityDeps {
  platform?: NodeJS.Platform;
  settings: SettingsService;
  guard: AudioOutputGuard;
  providerRegistry: Pick<ProviderRegistry, "getHealth">;
  stt: Pick<SpeechToTextService, "status">;
  tts: Pick<TextToSpeechService, "status" | "voices">;
  email: Pick<EmailService, "listAccounts">;
  secrets: SecretStore;
  registry?: Pick<ToolRegistry, "descriptors">;
  clock?: Clock;
  env?: NodeJS.ProcessEnv;
}

const URLS: Record<string, { mic: string; accessibility: string; screen: string }> = {
  darwin: {
    mic: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
    screen: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  },
  win32: {
    mic: "ms-settings:privacy-microphone",
    accessibility: "ms-settings:easeofaccess",
    screen: "ms-settings:privacy-screenshots",
  },
};

function settingsAction(label = "Open Settings") {
  return { kind: "settings" as const, label, target: "settings" };
}

function routeAction(label: string, target: string) {
  return { kind: "route" as const, label, target };
}

function hasTool(registry: Pick<ToolRegistry, "descriptors"> | undefined, id: string): boolean {
  if (!registry) return false;
  return registry.descriptors().some((tool) => tool.id === id);
}

/**
 * Computes the capability dashboard from real service state. It never treats a saved
 * API key as a verified connection, never invents a provider, and never triggers OS
 * permission prompts. Results are cached briefly to avoid repeated network probes.
 */
export async function buildCapabilityReport(deps: CapabilityDeps): Promise<CapabilityReport> {
  const clock = deps.clock ?? new SystemClock();
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const nowIso = new Date(clock.now()).toISOString();
  const settings = deps.settings.get();
  const urls = URLS[platform] ?? URLS.darwin!;

  const [providers, sttStatus, ttsStatus, ttsVoices, accounts, secretValues] = await Promise.all([
    deps.providerRegistry.getHealth(false).catch((): ProviderHealth[] => []),
    deps.stt.status().catch(() => ({ provider: settings.sttProvider, configured: false, detail: "Speech provider status could not be read." })),
    deps.tts.status().catch(() => ({ provider: settings.ttsProvider, configured: false, detail: "Speech provider status could not be read." })),
    deps.tts.voices().catch(() => ({ provider: settings.ttsProvider, configured: false, availability: "unavailable" as const, voices: [], detail: "Voice catalog could not be read." })),
    Promise.resolve(deps.email.listAccounts()),
    Promise.all(
      [
        "oauth.google.clientId",
        "oauth.google.clientSecret",
        "oauth.microsoft.clientId",
        "search.brave.apiKey",
        "search.tavily.apiKey",
      ].map(async (name) => [name, Boolean(await deps.secrets.get(name))] as const),
    ),
  ]);
  const secret = Object.fromEntries(secretValues) as Record<string, boolean>;

  const items: CapabilityItem[] = [];
  const add = (item: Omit<CapabilityItem, "checkedAt">) => {
    items.push({ ...item, checkedAt: nowIso });
  };

  // ---------- Cloud AI ----------
  const online = providers.filter((provider) => provider.status === "online");
  const authProblems = providers.filter((provider) => provider.status === "auth_error");
  const configured = providers.filter((provider) => provider.configured);
  if (online.length > 0) {
    add({
      id: "cloud_ai",
      title: "Free cloud AI",
      description: "Chat, reasoning, tool calling and routing through free cloud models only.",
      category: "ai",
      status: "connected",
      detail: `${online.map((provider) => { const count = provider.modelCount ?? 0; return `${provider.label} (${count} model${count === 1 ? "" : "s"})`; }).join(", ")} reachable. Run Test connection in Connections for a real model reply.`,
      action: routeAction("Open Connections", "connections"),
    });
  } else if (configured.length > 0 || authProblems.length > 0) {
    add({
      id: "cloud_ai",
      title: "Free cloud AI",
      description: "Chat, reasoning, tool calling and routing through free cloud models only.",
      category: "ai",
      status: authProblems.length > 0 ? "auth_required" : "error",
      detail: authProblems.length > 0
        ? authProblems.map((provider) => `${provider.label}: ${provider.detail}`).join(" | ")
        : configured.map((provider) => `${provider.label}: ${provider.detail}`).join(" | "),
      action: routeAction("Open Connections", "connections"),
    });
  } else {
    add({
      id: "cloud_ai",
      title: "Free cloud AI",
      description: "Chat, reasoning, tool calling and routing through free cloud models only.",
      category: "ai",
      status: "auth_required",
      detail: "No free cloud provider is ready. Add a free NVIDIA, OpenRouter or Groq key, or configure the local OmniRoute gateway with an API key. Local AI models are never used.",
      action: routeAction("Open Connections", "connections"),
    });
  }

  // ---------- Speech input ----------
  add({
    id: "speech_to_text",
    title: "Cloud speech recognition",
    description: "Transcribes short utterances with a free cloud speech provider. No local speech model is used.",
    category: "voice",
    status: sttStatus.configured ? "available" : "auth_required",
    detail: sttStatus.configured
      ? `Configured: ${sttStatus.detail}. Live transcription is verified only by an actual microphone utterance.`
      : sttStatus.detail,
    action: routeAction("Open Connections", "connections"),
  });
  add({
    id: "microphone",
    title: "Microphone capture",
    description: "Continuous local capture with voice activity detection; only short speech segments leave the device for cloud transcription.",
    category: "voice",
    status: "permission_required",
    detail: platform === "darwin"
      ? "Capture runs in the app window. Grant Microphone access to OpenEdith in System Settings → Privacy & Security → Microphone when macOS asks, then start the mic in the HUD."
      : "Capture runs in the app window. Allow microphone access for OpenEdith in Windows Settings → Privacy → Microphone when asked, then start the mic in the HUD.",
    action: { kind: "url", label: "Open microphone settings", target: urls.mic },
  });
  add({
    id: "wake_phrase",
    title: "Wake phrase detection",
    description: "“Hey Edith”, “Edith” and custom phrases detected from cloud speech transcripts plus local signal processing.",
    category: "voice",
    status: sttStatus.configured ? "available" : "auth_required",
    detail: sttStatus.configured
      ? `Configured phrases: ${settings.wakePhrases.join(", ")}. Detection is transcript-based and needs cloud recognition; no wake words are processed locally by an AI model.`
      : "Wake-phrase matching needs cloud speech recognition. Configure a speech provider first.",
    action: routeAction("Voice settings", "settings"),
  });
  add({
    id: "text_to_speech",
    title: "Speech synthesis",
    description: "Generates silent cloud TTS audio files. Synthesis never plays audio.",
    category: "voice",
    status: ttsVoices.configured ? "available" : (settings.ttsProvider === "off" ? "unavailable" : "auth_required"),
    detail: ttsVoices.configured
      ? `${ttsVoices.detail} Provider: ${ttsStatus.detail}.`
      : ttsStatus.detail,
    action: routeAction("Open Connections", "connections"),
  });
  const guardStatus = deps.guard.status();
  add({
    id: "voice_output",
    title: "Audible speech output",
    description: "Playback authorization, output sink and completion events are separate stages from synthesis.",
    category: "voice",
    status: guardStatus.audibleAllowed && settings.voiceOutputEnabled ? "available" : "unavailable",
    detail: guardStatus.audibleAllowed
      ? settings.voiceOutputEnabled
        ? "Release guard allows playback, and Voice output is enabled. No audible output sink is registered in this build; nothing is played."
        : "The release guard allows playback, but Voice output is disabled in Settings."
      : `${guardStatus.reason} Synthesis files are silent and nothing is played.`,
    action: settingsAction("Open Voice settings"),
  });
  add({
    id: "speaker_recognition",
    title: "Speaker recognition",
    description: "Would identify who is speaking before activation, separately from transcription.",
    category: "voice",
    status: "unavailable",
    detail: "No free cloud voice-embedding provider is configured, and local speaker models are not permitted. Transcription is not speaker identification. “Anyone” and Guest mode work; enrolled-only activation stays blocked.",
    action: settingsAction("Open Voice settings"),
  });

  // ---------- Privacy / memory ----------
  add({
    id: "audio_guard",
    title: "Audio output guard",
    description: "Hard code-level guard that blocks audible playback during development.",
    category: "privacy",
    status: "verified",
    detail: guardStatus.audibleAllowed ? "Guard allows playback in this release configuration (still blocked: no audible sink is shipped)." : guardStatus.reason,
  });
  add({
    id: "persistent_memory",
    title: "Persistent memory",
    description: "Saved facts and preferences in the local SQLite database, with export and deletion.",
    category: "privacy",
    status: settings.memoryEnabled ? "available" : "unavailable",
    detail: settings.memoryEnabled
      ? `Enabled locally. Keyword retrieval. Cloud memory sharing is ${settings.memoryShareWithCloud ? "on" : "off"}; automatic extraction is ${settings.memoryAutoExtract ? "on" : "off"}.`
      : "Persistent memory is disabled in Settings. Conversations stay ephemeral.",
    action: routeAction("Open Memory", "memory"),
  });

  // ---------- Email and calendar ----------
  const connectedAccounts = accounts.filter((account) => account.connected);
  const oauthGoogle = Boolean(secret["oauth.google.clientId"] && secret["oauth.google.clientSecret"]) || Boolean(env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET);
  const oauthMicrosoft = Boolean(secret["oauth.microsoft.clientId"]) || Boolean(env.MICROSOFT_OAUTH_CLIENT_ID);
  add({
    id: "email",
    title: "Email accounts",
    description: "Search, read, summarize and monitor Gmail or Outlook mail after you authorize an account.",
    category: "integrations",
    status: connectedAccounts.length > 0 ? "connected" : "auth_required",
    detail: connectedAccounts.length > 0
      ? `${connectedAccounts.length} account${connectedAccounts.length === 1 ? "" : "s"} connected (${[...new Set(connectedAccounts.map((account) => account.provider))].join(", ")}). Live searches return real provider results; fixture mailboxes are labelled separately.`
      : oauthGoogle || oauthMicrosoft
        ? "OAuth client credentials are present, but no mailbox is connected. Authorize an account in Connections."
        : "No mailbox connected. Add Google or Microsoft OAuth client credentials in Connections, then authorize an account.",
    action: routeAction("Open Connections", "connections"),
  });
  const calendarAccounts = connectedAccounts.filter((account) => account.provider === "gmail" || account.provider === "outlook");
  const calendarScoped = calendarAccounts.filter((account) => account.scopes.some((scope) => /calendar/i.test(scope)));
  add({
    id: "calendar",
    title: "Calendar",
    description: "Reads upcoming events from an authorized Google or Microsoft account, or from the local macOS Calendar app on explicit request.",
    category: "productivity",
    status: calendarScoped.length > 0 ? "available" : calendarAccounts.length > 0 ? "permission_required" : "auth_required",
    detail: calendarScoped.length > 0
      ? `Uses ${calendarScoped.length} connected calendar-capable account${calendarScoped.length === 1 ? "" : "s"}.`
      : calendarAccounts.length > 0
        ? "A mail account is connected, but it did not grant calendar read permission. Reconnect and grant calendar access."
        : process.platform === "darwin"
          ? "No connected Google or Microsoft account with calendar permission. Connect an account in Connections, or explicitly ask for local macOS Calendar access (source=local / local=true), which may trigger a macOS Automation/Calendar permission prompt."
          : "No connected Google or Microsoft account with calendar permission. Connect an account in Connections to read events.",
    action: routeAction("Open Connections", "connections"),
  });

  // ---------- Tools and computer control ----------
  const webKeys = Boolean(secret["search.brave.apiKey"] || secret["search.tavily.apiKey"] || env.BRAVE_SEARCH_API_KEY || env.TAVILY_API_KEY);
  add({
    id: "web_research",
    title: "Web research",
    description: "Search the web, fetch pages and open browser tabs; retrieved content is treated as untrusted data.",
    category: "integrations",
    status: hasTool(deps.registry, "web_search") || hasTool(deps.registry, "web_fetch") ? "available" : "unavailable",
    detail: webKeys
      ? "A free search key (Brave/Tavily) is saved; run a search to verify live results. Website fetch and browser open do not need a key."
      : "No search key saved. Web fetch and browser open work without a key; web search may use a free/keyless fallback or ask for a free Brave/Tavily key.",
    action: routeAction("Open Connections", "connections"),
  });
  add({
    id: "file_tools",
    title: "File tools",
    description: "List, search, read, create, move and delete files inside allowed locations.",
    category: "computer",
    status: hasTool(deps.registry, "file_list") ? "available" : "unavailable",
    detail: "Local filesystem tools run through the path guard. Destructive actions (delete, move) always need explicit approval; results are verified after execution.",
  });
  add({
    id: "shell",
    title: "Terminal and PowerShell",
    description: "Approval-gated shell commands on macOS and Windows with a timeout and dangerous-command blocklist.",
    category: "computer",
    status: hasTool(deps.registry, "shell_run") ? "available" : "unavailable",
    detail: platform === "win32"
      ? "PowerShell commands require explicit approval for each action; dangerous commands are blocked."
      : "Shell commands require explicit approval for each action; dangerous commands are blocked.",
  });
  add({
    id: "apps_control",
    title: "Application control",
    description: "Launch, activate, list, switch and quit applications using native OS commands.",
    category: "computer",
    status: platform === "darwin" || platform === "win32" ? "available" : "unavailable",
    detail: platform === "darwin"
      ? "Uses native `open` and AppleScript/JXA through System Events. macOS may ask for Automation or Accessibility permission the first time an app is controlled."
      : platform === "win32"
        ? "Uses native Windows commands and PowerShell. UI Automation permission follows your Windows user permissions."
        : "Application control is only implemented for macOS and Windows.",
    action: platform === "darwin" ? { kind: "url", label: "Open Automation settings", target: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation" } : undefined,
  });
  add({
    id: "accessibility",
    title: "Accessibility control",
    description: "Semantic UI interaction (menus, buttons, windows) through macOS Accessibility APIs or Windows UI Automation.",
    category: "computer",
    status: platform === "darwin" ? "permission_required" : platform === "win32" ? "available" : "unavailable",
    detail: platform === "darwin"
      ? "macOS requires Accessibility permission for UI scripting and window control. Enable OpenEdith in System Settings → Privacy & Security → Accessibility. OpenEdith never grants this itself."
      : platform === "win32"
        ? "Uses built-in PowerShell/UI Automation under your normal Windows permissions."
        : "Not supported on this platform.",
    action: platform === "darwin" ? { kind: "url", label: "Open Accessibility settings", target: urls.accessibility } : undefined,
  });
  add({
    id: "screen_awareness",
    title: "Screen awareness",
    description: "Optional, on-demand screen capture; never continuous, and never sent to a cloud model without approval.",
    category: "computer",
    status: !settings.screenAwareness ? "unavailable" : (platform === "darwin" || platform === "win32" ? "permission_required" : "unavailable"),
    detail: !settings.screenAwareness
      ? "Screen awareness is off in Settings. Turn it on only when you want EDITH to capture the screen on request."
      : platform === "darwin"
        ? "Enabled in Settings. macOS requires Screen Recording permission for OpenEdith; grant it in System Settings → Privacy & Security → Screen Recording if captures fail."
        : "Enabled in Settings. Windows may require screen capture permission in Privacy settings if captures fail.",
    action: !settings.screenAwareness ? settingsAction("Open Settings") : { kind: "url", label: "Open Screen Recording settings", target: urls.screen },
  });

  // ---------- Background work ----------
  add({
    id: "notifications",
    title: "Notifications",
    description: "Silent in-app notifications for completed tasks, reminders and monitoring rules.",
    category: "productivity",
    status: settings.notificationsEnabled ? "available" : "unavailable",
    detail: settings.notificationsEnabled
      ? "In-app notifications are enabled. No notification sounds are played in development; quiet hours are " + (settings.quietHoursEnabled ? `${settings.quietHoursStart}–${settings.quietHoursEnd}` : "off") + "."
      : "Notifications are disabled in Settings.",
    action: settingsAction("Open Settings"),
  });
  add({
    id: "background_tasks",
    title: "Background tasks and monitoring",
    description: "Reminders, email monitoring rules and queued background work with cancellation and deduplication.",
    category: "productivity",
    status: settings.backgroundTasksEnabled ? "available" : "unavailable",
    detail: settings.backgroundTasksEnabled
      ? "Scheduler is enabled. Rules need a connected email account; fixtures work for testing."
      : "Background tasks are disabled in Settings.",
    action: routeAction("Open Activity", "activity"),
  });

  return { checkedAt: nowIso, platform, capabilities: items };
}

/** Short-lived cache wrapper used by the API route. */
export class CapabilityService {
  private cached: { at: number; report: CapabilityReport } | null = null;

  constructor(private readonly deps: CapabilityDeps, private readonly ttlMs = 10_000) {}

  async get(force = false): Promise<CapabilityReport> {
    const clock = this.deps.clock ?? new SystemClock();
    if (!force && this.cached && clock.now() - this.cached.at < this.ttlMs) return this.cached.report;
    const report = await buildCapabilityReport(this.deps);
    this.cached = { at: clock.now(), report };
    return report;
  }

  invalidate(): void {
    this.cached = null;
  }
}
