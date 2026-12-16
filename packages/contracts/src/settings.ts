import { z } from "zod";

export const SETTINGS_VERSION = 1;

export const THEMES = ["emerald", "ocean", "crimson", "amber", "mono"] as const;
export const NOISE_MODES = ["auto", "manual", "off"] as const;
export const STT_PROVIDERS = ["auto", "groq", "deepgram", "nvidia", "openai-compatible", "off"] as const;
export const TTS_PROVIDERS = ["auto", "nvidia", "openai-compatible", "off"] as const;
export const ROUTING_MODES = [
  "auto",
  "fast",
  "balanced",
  "reasoning",
  "tools",
  "coding",
  "manual",
] as const;
export const REASONING_EFFORTS = ["auto", "low", "medium", "high"] as const;
export const RESPONSE_LENGTHS = ["concise", "balanced", "detailed"] as const;
export const SPEAKER_MODES = ["anyone", "enrolled_only"] as const;
export const TOOL_POLICIES = ["allow", "ask", "deny"] as const;

/**
 * The single authoritative settings schema. Every field is flat so that patches,
 * persistence, event diffs, and HUD controls share the same key space.
 */
export const SettingsSchema = z
  .object({
    // Wake phrase and audio input
    wakePhrases: z
      .array(z.string().trim().min(2).max(40))
      .min(1)
      .max(5)
      .default(["Hey Edith", "Edith"]),
    wakeSensitivity: z.number().min(0).max(1).default(0.65),
    speakerMode: z.enum(SPEAKER_MODES).default("anyone"),
    speakerThreshold: z.number().min(0.5).max(0.99).default(0.82),
    guestMode: z.boolean().default(false),
    microphoneId: z.string().max(256).default("default"),
    noiseHandling: z.enum(NOISE_MODES).default("auto"),
    noiseSensitivity: z.number().min(0).max(1).default(0.5),
    micGain: z.number().min(0.5).max(2).default(1),
    sttProvider: z.enum(STT_PROVIDERS).default("auto"),
    sttLanguage: z.string().min(2).max(20).default("en"),
    sttModel: z.string().max(120).default(""),

    // Conversation timing
    endOfSpeechMs: z.number().int().min(300).max(5000).default(1200),
    followUpSeconds: z.number().int().min(5).max(300).default(30),
    unlimitedConversation: z.boolean().default(false),
    bargeIn: z.boolean().default(false),

    // Speech output
    voiceOutputEnabled: z.boolean().default(false),
    ttsProvider: z.enum(TTS_PROVIDERS).default("auto"),
    ttsModel: z.string().max(120).default(""),
    ttsVoice: z.string().min(1).max(80).default("alloy"),
    ttsSpeed: z.number().min(0.5).max(2).default(1),
    ttsPitch: z.number().min(-6).max(6).default(0),
    ttsPronunciations: z.record(z.string().max(80), z.string().max(120)).default({}),
    responseLength: z.enum(RESPONSE_LENGTHS).default("balanced"),
    preferredAddress: z.string().max(60).default(""),

    // Cloud AI routing
    aiRoutingMode: z.enum(ROUTING_MODES).default("auto"),
    manualModel: z.string().max(240).default(""),
    reasoningEffort: z.enum(REASONING_EFFORTS).default("auto"),
    multiModelCollaboration: z.boolean().default(false),
    maxAgentSteps: z.number().int().min(1).max(12).default(6),

    // Memory
    memoryEnabled: z.boolean().default(true),
    memoryShareWithCloud: z.boolean().default(true),
    memoryAutoExtract: z.boolean().default(false),

    // Permissions and integrations
    screenAwareness: z.boolean().default(false),
    autoApproveLowRisk: z.boolean().default(true),
    autoApproveMediumRisk: z.boolean().default(false),
    toolPolicies: z.record(z.string().max(80), z.enum(TOOL_POLICIES)).default({}),
    backgroundTasksEnabled: z.boolean().default(true),
    notificationsEnabled: z.boolean().default(true),
    quietHoursEnabled: z.boolean().default(false),
    quietHoursStart: z.string().regex(/^\d{2}:\d{2}$/).default("22:00"),
    quietHoursEnd: z.string().regex(/^\d{2}:\d{2}$/).default("07:00"),
    privacyAllowEmailToCloud: z.boolean().default(false),

    // Interface and lifecycle
    theme: z.enum(THEMES).default("emerald"),
    reducedMotion: z.boolean().default(false),
    compactMode: z.boolean().default(false),
    launchAtLogin: z.boolean().default(false),

    // Diagnostics
    diagnosticsVerbose: z.boolean().default(false),
  })
  .strict();

export type Settings = z.infer<typeof SettingsSchema>;
export type SettingsPatch = Partial<Settings>;
export const SettingsPatchSchema = SettingsSchema.partial().strict();

export const DEFAULT_SETTINGS: Settings = SettingsSchema.parse({});

export type SettingKey = keyof Settings;
export type SettingControl =
  | "toggle"
  | "slider"
  | "select"
  | "text"
  | "tags"
  | "time"
  | "model"
  | "keyvalue";

export interface SettingMeta {
  key: SettingKey;
  label: string;
  group: string;
  control: SettingControl;
  description: string;
  options?: readonly string[];
  min?: number;
  max?: number;
  step?: number;
  restartRequired?: boolean;
  advanced?: boolean;
}

export const VOICE_PRESETS = [
  { id: "alloy", label: "Alloy · balanced neutral" },
  { id: "ash", label: "Ash · clear male" },
  { id: "ballad", label: "Ballad · warm British-style male" },
  { id: "cedar", label: "Cedar · grounded male" },
  { id: "coral", label: "Coral · warm female" },
  { id: "echo", label: "Echo · crisp male" },
  { id: "fable", label: "Fable · expressive British-style narrator" },
  { id: "nova", label: "Nova · bright female" },
  { id: "onyx", label: "Onyx · deep male" },
  { id: "sage", label: "Sage · calm female" },
  { id: "shimmer", label: "Shimmer · soft female" },
  { id: "verse", label: "Verse · expressive neutral" },
  { id: "bm_george", label: "George · British male (Kokoro-compatible clouds)" },
  { id: "bf_emma", label: "Emma · British female (Kokoro-compatible clouds)" },
  { id: "am_michael", label: "Michael · natural male (Kokoro-compatible clouds)" },
  { id: "af_bella", label: "Bella · natural female (Kokoro-compatible clouds)" },
  { id: "robotic", label: "EDITH synthetic · processed preset" },
] as const;

/**
 * Metadata drives the HUD settings screen. A setting is never rendered unless it
 * exists in SettingsSchema and has a connected backend implementation.
 */
export const SETTINGS_META: readonly SettingMeta[] = [
  { key: "wakePhrases", label: "Wake phrases", group: "Wake & audio", control: "tags", description: "Phrases that activate EDITH. Defaults: Hey Edith, Edith. Matching runs on cloud STT transcripts." },
  { key: "wakeSensitivity", label: "Wake sensitivity", group: "Wake & audio", control: "slider", min: 0, max: 1, step: 0.01, description: "Higher values accept more pronunciation variants and need a cleaner transcript." },
  { key: "speakerMode", label: "Speaker recognition", group: "Wake & audio", control: "select", options: SPEAKER_MODES, description: "Anyone can activate, or only enrolled speakers. No free cloud voice-verification provider is available, so Enrolled speakers only is blocked with an explanation. This is a convenience feature, never authentication." },
  { key: "speakerThreshold", label: "Speaker confidence threshold", group: "Wake & audio", control: "slider", min: 0.5, max: 0.99, step: 0.01, description: "Minimum voice-signature similarity for enrolled-only mode. Stored for future cloud enrollment; not active while speaker verification is unavailable." },
  { key: "guestMode", label: "Guest mode", group: "Wake & audio", control: "toggle", description: "Temporarily allow anyone to activate EDITH even when enrolled-only mode is set." },
  { key: "microphoneId", label: "Input microphone", group: "Wake & audio", control: "text", description: "Browser audio device ID, or 'default'. The HUD lists detected devices." },
  { key: "noiseHandling", label: "Noise handling", group: "Wake & audio", control: "select", options: NOISE_MODES, description: "Auto uses the measured noise floor; manual uses the sensitivity slider; off disables adaptive behavior." },
  { key: "noiseSensitivity", label: "Manual noise sensitivity", group: "Wake & audio", control: "slider", min: 0, max: 1, step: 0.01, description: "Higher values require louder speech to start and stop an utterance." },
  { key: "micGain", label: "Microphone gain", group: "Wake & audio", control: "slider", min: 0.5, max: 2, step: 0.05, description: "In-app analysis gain only. Global microphone settings are never changed." },
  { key: "sttProvider", label: "Speech recognition provider", group: "Wake & audio", control: "select", options: STT_PROVIDERS, description: "Cloud transcription provider. 'auto' uses the first configured free provider." },
  { key: "sttLanguage", label: "Speech recognition language", group: "Wake & audio", control: "text", description: "BCP-47 language code such as en or en-GB." },
  { key: "sttModel", label: "Speech recognition model", group: "Wake & audio", control: "text", description: "Optional provider model override; empty uses the provider default.", advanced: true },

  { key: "endOfSpeechMs", label: "End-of-speech pause (ms)", group: "Conversation", control: "slider", min: 300, max: 5000, step: 50, description: "Silence needed to decide that your sentence is finished." },
  { key: "followUpSeconds", label: "Follow-up listening (seconds)", group: "Conversation", control: "slider", min: 5, max: 300, step: 1, description: "How long EDITH waits after a completed reply before returning to wake-word standby." },
  { key: "unlimitedConversation", label: "Unlimited conversation", group: "Conversation", control: "toggle", description: "Keep follow-up listening active until you cancel or say goodbye." },
  { key: "bargeIn", label: "Allow interruption while speaking", group: "Conversation", control: "toggle", description: "When voice output is audible (release mode only), speech can interrupt the reply." },
  { key: "maxAgentSteps", label: "Maximum agent steps", group: "Conversation", control: "slider", min: 1, max: 12, step: 1, description: "Upper bound on model/tool loop iterations for one request." },

  { key: "voiceOutputEnabled", label: "Voice output enabled", group: "Voice output", control: "toggle", description: "Request cloud speech synthesis. Audible playback stays blocked while the development audio guard is active." },
  { key: "ttsProvider", label: "Voice provider", group: "Voice output", control: "select", options: TTS_PROVIDERS, description: "Cloud text-to-speech provider." },
  { key: "ttsModel", label: "Speech synthesis model", group: "Voice output", control: "text", description: "Optional provider model name for cloud TTS. Empty uses the provider default.", advanced: true },
  { key: "ttsVoice", label: "Voice", group: "Voice output", control: "model", description: "Voice ID sent to the configured cloud TTS provider. Availability depends on that provider." },
  { key: "ttsSpeed", label: "Speaking speed", group: "Voice output", control: "slider", min: 0.5, max: 2, step: 0.05, description: "Synthesis speed multiplier sent to the provider." },
  { key: "ttsPitch", label: "Pitch (semitones)", group: "Voice output", control: "slider", min: -6, max: 6, step: 1, description: "Pitch adjustment sent to providers that support pitch. 0 is neutral." },
  { key: "ttsPronunciations", label: "Pronunciation preferences", group: "Voice output", control: "keyvalue", description: "Words to respell before synthesis, for example EDITH: EE-dith.", advanced: true },
  { key: "responseLength", label: "Response length", group: "Voice output", control: "select", options: RESPONSE_LENGTHS, description: "Controls reply detail and verbosity." },
  { key: "preferredAddress", label: "Preferred form of address", group: "Voice output", control: "text", description: "How EDITH addresses you. Leave empty for neutral replies." },

  { key: "aiRoutingMode", label: "AI routing mode", group: "Cloud AI", control: "select", options: ROUTING_MODES, description: "Automatic routing by task, or a fixed strategy. Only free cloud models are eligible." },
  { key: "manualModel", label: "Manual model", group: "Cloud AI", control: "model", description: "Provider:model selection used when routing mode is manual." },
  { key: "reasoningEffort", label: "Reasoning effort", group: "Cloud AI", control: "select", options: REASONING_EFFORTS, description: "Adaptive reasoning effort for providers that accept it." },
  { key: "multiModelCollaboration", label: "Multi-model collaboration", group: "Cloud AI", control: "toggle", description: "Use bounded planner and verifier passes for complex requests." },

  { key: "memoryEnabled", label: "Persistent memory", group: "Memory & privacy", control: "toggle", description: "Store conversations, saved facts, and preferences in the local database." },
  { key: "memoryShareWithCloud", label: "Share relevant memories with cloud models", group: "Memory & privacy", control: "toggle", description: "Include only retrieved, relevant memories in model requests. When off, memory stays local." },
  { key: "memoryAutoExtract", label: "Automatic fact extraction", group: "Memory & privacy", control: "toggle", description: "Allow automatic extraction of durable facts from replies. Explicit 'remember this' commands always work." },
  { key: "privacyAllowEmailToCloud", label: "Share email content with cloud models", group: "Memory & privacy", control: "toggle", description: "Permit email excerpts to be included in cloud model prompts. Off by default." },

  { key: "screenAwareness", label: "Screen awareness", group: "Tools & integrations", control: "toggle", description: "Allow screen-capture tools. Captures are never continuous and never sent to a cloud model without a separate approval." },
  { key: "autoApproveLowRisk", label: "Auto-approve low-risk tools", group: "Tools & integrations", control: "toggle", description: "Run read-only and harmless tools without asking." },
  { key: "autoApproveMediumRisk", label: "Auto-approve medium-risk tools", group: "Tools & integrations", control: "toggle", description: "Run modifying tools such as file creation without asking. High-risk actions always require approval." },
  { key: "backgroundTasksEnabled", label: "Background tasks", group: "Tools & integrations", control: "toggle", description: "Run monitoring rules, reminders, and queued tasks in the background." },
  { key: "notificationsEnabled", label: "Notifications", group: "Tools & integrations", control: "toggle", description: "Show silent in-app notifications for completed tasks and monitoring rules. No notification sounds are played in development." },
  { key: "quietHoursEnabled", label: "Quiet hours", group: "Tools & integrations", control: "toggle", description: "Suppress notifications during the configured quiet period." },
  { key: "quietHoursStart", label: "Quiet hours start", group: "Tools & integrations", control: "time", description: "Local time when quiet hours begin." },
  { key: "quietHoursEnd", label: "Quiet hours end", group: "Tools & integrations", control: "time", description: "Local time when quiet hours end." },

  { key: "theme", label: "Theme", group: "Interface", control: "select", options: THEMES, description: "HUD accent theme." },
  { key: "reducedMotion", label: "Reduced motion", group: "Interface", control: "toggle", description: "Disable nonessential animation and state-orbit motion." },
  { key: "compactMode", label: "Compact mode", group: "Interface", control: "toggle", description: "Collapse secondary HUD panels into a smaller workspace." },
  { key: "launchAtLogin", label: "Launch at login", group: "Interface", control: "toggle", description: "Ask the desktop shell to start OpenEdith at login. Off by default." },

  { key: "diagnosticsVerbose", label: "Verbose diagnostics", group: "Diagnostics", control: "toggle", description: "Include extra timing and service details in the diagnostics panel. Message contents are never logged." },
];

export const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as SettingKey[];

export function getSettingMeta(key: SettingKey): SettingMeta | undefined {
  return SETTINGS_META.find((item) => item.key === key);
}

export function describeSettingsForPrompt(settings: Settings): string {
  return [
    `Preferred form of address: ${settings.preferredAddress || "not specified; use neutral wording"}.`,
    `Response length: ${settings.responseLength}.`,
    `Persistent memory: ${settings.memoryEnabled ? "enabled" : "disabled"}.`,
    `Routing mode: ${settings.aiRoutingMode}.`,
    `Reasoning effort: ${settings.reasoningEffort}.`,
  ].join(" ");
}
