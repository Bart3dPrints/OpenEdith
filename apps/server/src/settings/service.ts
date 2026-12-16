import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from "node:fs";
import { dirname } from "node:path";
import {
  DEFAULT_SETTINGS,
  SETTINGS_VERSION,
  SettingsPatchSchema,
  SettingsSchema,
  type Settings,
  type SettingsPatch,
} from "@openedith/contracts";
import { AppError } from "../core/errors";
import type { EventBus } from "../core/events";
import type { Logger } from "../core/logger";

interface SettingsFile {
  version: number;
  updatedAt: string;
  settings: unknown;
}

export class SettingsService {
  private current: Settings = { ...DEFAULT_SETTINGS };
  private updatedAt = new Date(0).toISOString();
  private loadWarnings: string[] = [];

  constructor(
    private readonly filePath: string,
    private readonly events: EventBus,
    private readonly logger?: Logger,
  ) {}

  load(): Settings {
    this.loadWarnings = [];
    if (!existsSync(this.filePath)) {
      this.current = structuredClone(DEFAULT_SETTINGS);
      this.updatedAt = new Date().toISOString();
      this.persist();
      return this.get();
    }

    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.filePath, "utf8"));
    } catch (error) {
      this.loadWarnings.push(`settings.json could not be parsed: ${(error as Error).message}. Defaults loaded.`);
      this.logger?.warn("settings parse failure; using defaults");
      this.current = structuredClone(DEFAULT_SETTINGS);
      this.persist();
      return this.get();
    }

    const migrated = this.migrate(raw);
    const parsed = SettingsSchema.safeParse(migrated.settings);
    if (parsed.success) {
      this.current = parsed.data;
      this.updatedAt = migrated.updatedAt;
    } else {
      const recovered = this.recoverPerField(migrated.settings);
      this.loadWarnings.push(
        `settings.json had invalid fields (${parsed.error.issues.map((i) => i.path.join(".") || "root").join(", ")}). Invalid fields were reset to defaults.`,
      );
      this.current = recovered;
      this.updatedAt = new Date().toISOString();
      this.persist();
    }
    return this.get();
  }

  get(): Settings {
    return structuredClone(this.current);
  }

  getUpdatedAt(): string {
    return this.updatedAt;
  }

  getWarnings(): string[] {
    return [...this.loadWarnings];
  }

  update(patch: unknown): Settings {
    const parsedPatch = SettingsPatchSchema.safeParse(patch);
    if (!parsedPatch.success) {
      throw new AppError(
        "invalid_settings",
        "One or more settings are invalid.",
        422,
        parsedPatch.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      );
    }
    const candidate = { ...this.current, ...parsedPatch.data } as Settings;
    const validated = SettingsSchema.safeParse(candidate);
    if (!validated.success) {
      throw new AppError(
        "invalid_settings",
        "The combined settings are invalid.",
        422,
        validated.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      );
    }
    const previous = this.current;
    const changedKeys = (Object.keys(parsedPatch.data) as Array<keyof Settings>).filter(
      (key) => JSON.stringify(previous[key]) !== JSON.stringify(validated.data[key]),
    );
    if (changedKeys.length === 0) return this.get();
    this.current = validated.data;
    this.updatedAt = new Date().toISOString();
    this.persist();
    const changed: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of changedKeys) changed[key] = { from: previous[key], to: validated.data[key] };
    this.events.emit("settings.changed", { changedKeys, changed, updatedAt: this.updatedAt });
    this.logger?.info("settings updated", { changedKeys });
    return this.get();
  }

  replace(settings: unknown): Settings {
    const parsed = SettingsSchema.safeParse(settings);
    if (!parsed.success) {
      throw new AppError("invalid_settings", "Settings document is invalid.", 422, parsed.error.issues);
    }
    return this.update(parsed.data);
  }

  reset(): Settings {
    const previous = this.current;
    this.current = structuredClone(DEFAULT_SETTINGS);
    this.updatedAt = new Date().toISOString();
    this.persist();
    this.events.emit("settings.changed", { changedKeys: Object.keys(previous), reset: true, updatedAt: this.updatedAt });
    return this.get();
  }

  exportDocument() {
    return {
      app: "OpenEdith",
      exportedAt: new Date().toISOString(),
      settingsVersion: SETTINGS_VERSION,
      settings: this.get(),
    };
  }

  private migrate(raw: unknown): { settings: Record<string, unknown>; updatedAt: string } {
    if (!raw || typeof raw !== "object") {
      this.loadWarnings.push("settings.json root was not an object. Defaults loaded.");
      return { settings: {}, updatedAt: new Date().toISOString() };
    }
    const record = raw as Record<string, unknown>;
    // Version 0 (legacy/unversioned) was a direct settings object.
    if (typeof record.version !== "number") {
      this.loadWarnings.push("Migrated unversioned settings to version 1.");
      return { settings: record, updatedAt: new Date().toISOString() };
    }
    if (record.version > SETTINGS_VERSION) {
      this.loadWarnings.push(`settings.json version ${record.version} is newer than supported version ${SETTINGS_VERSION}.`);
    }
    const settings = record.settings && typeof record.settings === "object" ? (record.settings as Record<string, unknown>) : {};
    return { settings, updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : new Date().toISOString() };
  }

  private recoverPerField(raw: unknown): Settings {
    const recovered: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    if (!raw || typeof raw !== "object") return recovered as unknown as Settings;
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (!(key in (raw as Record<string, unknown>))) continue;
      const single = SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, [key]: (raw as Record<string, unknown>)[key] });
      if (single.success) recovered[key] = single.data[key as keyof Settings];
    }
    const final = SettingsSchema.safeParse(recovered);
    return final.success ? final.data : structuredClone(DEFAULT_SETTINGS);
  }

  private persist(): void {
    const dir = dirname(this.filePath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const document: SettingsFile = { version: SETTINGS_VERSION, updatedAt: this.updatedAt, settings: this.current };
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(document, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, this.filePath);
    try {
      chmodSync(this.filePath, 0o600);
    } catch {
      // Best effort.
    }
  }
}
