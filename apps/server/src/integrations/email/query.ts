export const SCOUT_EXPANSIONS = ["Boy Scouts", "Scouting", "Troop 255", "Patrol", "Camping trip", "Merit badges", "Court of Honor"];

const EXPANSION_RULES: Array<{ trigger: RegExp; terms: string[] }> = [
  { trigger: /\b(scout|scouts|scouting|boy\s*scout|troop|patrol|camping|merit\s*badge|court\s*of\s*honor)\b/i, terms: SCOUT_EXPANSIONS },
  { trigger: /\b(flight|trip|travel|hotel|itinerary|vacation)\b/i, terms: ["flight", "itinerary", "boarding pass", "reservation", "hotel", "booking"] },
  { trigger: /\b(bill|bills|invoice|payment|receipt|statement)\b/i, terms: ["invoice", "receipt", "payment", "statement", "billing"] },
  { trigger: /\b(doctor|medical|clinic|appointment|dentist)\b/i, terms: ["appointment", "clinic", "medical", "doctor", "dentist"] },
  { trigger: /\b(tax|taxes|refund|irs)\b/i, terms: ["tax", "return", "refund", "1099", "IRS"] },
  { trigger: /\b(school|class|teacher|homework|assignment|grade)\b/i, terms: ["school", "teacher", "class", "assignment", "grade"] },
];

export type EmailReadState = "all" | "read" | "unread";

export interface ParsedEmailQuery {
  raw: string;
  baseTerms: string[];
  expandedTerms: string[];
  exclusions: string[];
  from?: string;
  to?: string;
  subject?: string;
  after?: string;
  before?: string;
  folder?: string;
  label?: string;
  readState: EmailReadState;
}

function stripQuotes(value: string): string {
  return value.trim().replace(/^"|"$/g, "").trim();
}

export function parseEmailQuery(raw: string, readState?: EmailReadState): ParsedEmailQuery {
  const baseTerms: string[] = [];
  const exclusions: string[] = [];
  const result: ParsedEmailQuery = { raw: raw.trim(), baseTerms, expandedTerms: [], exclusions, readState: readState ?? "all" };
  // Tokenize while preserving quoted phrases and operator values.
  const tokenPattern = /(?:from|to|subject|after|before):"[^"]+"|-?"[^"]+"|-\S+|\S+/gi;
  let match: RegExpExecArray | null;
  let plain = "";
  while ((match = tokenPattern.exec(raw.trim())) !== null) {
    const token = match[0];
    const lower = token.toLowerCase();
    if (token.startsWith("-") && token.length > 1) {
      exclusions.push(stripQuotes(token.slice(1)));
      continue;
    }
    if (lower.startsWith("from:")) { result.from = stripQuotes(token.slice(5)); continue; }
    if (lower.startsWith("to:")) { result.to = stripQuotes(token.slice(3)); continue; }
    if (lower.startsWith("subject:")) { result.subject = stripQuotes(token.slice(8)); continue; }
    if (lower.startsWith("after:")) { result.after = stripQuotes(token.slice(6)); continue; }
    if (lower.startsWith("before:")) { result.before = stripQuotes(token.slice(7)); continue; }
    if (token === "is:unread") { result.readState = "unread"; continue; }
    if (token === "is:read") { result.readState = "read"; continue; }
    if (lower.startsWith("in:")) { result.folder = stripQuotes(token.slice(3)); continue; }
    if (lower.startsWith("label:")) { result.label = stripQuotes(token.slice(6)); continue; }
    if (lower.startsWith("folder:")) { result.folder = stripQuotes(token.slice(7)); continue; }
    plain += ` ${token}`;
  }
  const cleanedPlain = plain.replace(/"/g, " ").replace(/\s+/g, " ").trim();
  if (cleanedPlain) {
    baseTerms.push(cleanedPlain);
    const lowerPlain = cleanedPlain.toLowerCase();
    if (!exclusions.some((term) => lowerPlain.includes(term.toLowerCase()))) {
      // Keep only the query phrase. Expansion happens below.
    }
  }
  const triggerText = [cleanedPlain, result.subject ?? ""].join(" ");
  const expanded: string[] = [...baseTerms];
  for (const rule of EXPANSION_RULES) {
    if (rule.trigger.test(triggerText)) {
      for (const term of rule.terms) {
        const lower = term.toLowerCase();
        if (exclusions.some((excluded) => excluded.toLowerCase() === lower || excluded.toLowerCase() === lower.split(" ")[0])) continue;
        if (!expanded.some((existing) => existing.toLowerCase() === lower)) expanded.push(term);
      }
    }
  }
  result.expandedTerms = expanded;
  return result;
}

export function buildGmailQuery(parsed: ParsedEmailQuery): string {
  const parts: string[] = [];
  if (parsed.expandedTerms.length > 0) {
    const terms = parsed.expandedTerms.map((term) => (/[\s"]/g.test(term) ? `"${term.replace(/"/g, "")}"` : term));
    parts.push(terms.length === 1 ? terms[0]! : `(${terms.join(" OR ")})`);
  }
  if (parsed.from) parts.push(`from:${parsed.from.replace(/["\s]/g, "")}`);
  if (parsed.to) parts.push(`to:${parsed.to.replace(/["\s]/g, "")}`);
  if (parsed.subject) parts.push(`subject:(${parsed.subject.replace(/"/g, "")})`);
  const normalizeDate = (value: string) => {
    const parsedDate = new Date(value);
    if (!Number.isNaN(parsedDate.getTime())) return `${parsedDate.getUTCFullYear()}/${String(parsedDate.getUTCMonth() + 1).padStart(2, "0")}/${String(parsedDate.getUTCDate()).padStart(2, "0")}`;
    return value.replace(/-/g, "/");
  };
  if (parsed.after) parts.push(`after:${normalizeDate(parsed.after)}`);
  if (parsed.before) parts.push(`before:${normalizeDate(parsed.before)}`);
  if (parsed.folder) {
    const folder = parsed.folder.replace(/["\s]/g, "").toLowerCase();
    const systemFolders = new Set(["inbox", "sent", "drafts", "spam", "trash", "starred", "important", "all", "unread"]);
    parts.push(systemFolders.has(folder) ? `in:${folder}` : `label:"${parsed.folder.replace(/"/g, "")}"`);
  }
  if (parsed.label) parts.push(`label:"${parsed.label.replace(/"/g, "")}"`);
  for (const excluded of parsed.exclusions) {
    const clean = excluded.replace(/"/g, "");
    if (/[\s]/.test(clean)) parts.push(`-"${clean}"`);
    else parts.push(`-${clean}`);
  }
  if (parsed.readState === "unread") parts.push("is:unread");
  else if (parsed.readState === "read") parts.push("is:read");
  return parts.join(" ").trim();
}

export function messageMatchesFilters(input: {
  parsed: ParsedEmailQuery;
  subject: string;
  from: string;
  to: string[];
  body: string;
  date: string;
  unread: boolean;
  labels?: string[];
  folder?: string;
}): boolean {
  const { parsed } = input;
  if (parsed.readState === "unread" && !input.unread) return false;
  if (parsed.readState === "read" && input.unread) return false;
  if (parsed.from && !input.from.toLowerCase().includes(parsed.from.toLowerCase())) return false;
  if (parsed.to && !input.to.join(" ").toLowerCase().includes(parsed.to.toLowerCase())) return false;
  if (parsed.subject && !input.subject.toLowerCase().includes(parsed.subject.toLowerCase())) return false;
  const labels = (input.labels ?? []).map((value) => value.toLowerCase());
  const folder = (input.folder ?? "").toLowerCase();
  if (parsed.folder) {
    const wanted = parsed.folder.toLowerCase();
    const systemAliases: Record<string, string[]> = { inbox: ["inbox"], sent: ["sent"], drafts: ["draft", "drafts"], spam: ["spam", "junk"], trash: ["trash", "deleted"], starred: ["starred"], important: ["important"] };
    const aliases = systemAliases[wanted] ?? [wanted];
    const matched = aliases.some((alias) => labels.includes(alias) || folder === alias);
    if (!matched) return false;
  }
  if (parsed.label) {
    const wanted = parsed.label.toLowerCase();
    if (!labels.some((label) => label === wanted || label.includes(wanted))) return false;
  }
  const time = Date.parse(input.date);
  if (parsed.after && Number.isFinite(Date.parse(parsed.after)) && time < Date.parse(parsed.after)) return false;
  if (parsed.before && Number.isFinite(Date.parse(parsed.before)) && time > Date.parse(parsed.before) + 86_400_000 - 1) return false;
  const haystack = `${input.subject}\n${input.from}\n${input.to.join(" ")}\n${input.body}`.toLowerCase();
  for (const excluded of parsed.exclusions) {
    if (excluded && haystack.includes(excluded.toLowerCase())) return false;
  }
  if (parsed.expandedTerms.length === 0) return true;
  return parsed.expandedTerms.some((term) => haystack.includes(term.toLowerCase()));
}
