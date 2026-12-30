import { t } from "../i18n";
import { isWebAvailableCommand } from "../lib/utils";
import type { CommandInfo } from "../rpc/types";

export const MENTION_LIMIT = 12;
export const SKILL_LIMIT = 12;
const SKILL_COMMAND_PREFIX = "skill:";
const MENTIONABLE_SKILL_NAME_RE = /^[A-Za-z0-9_-]+$/;

export interface MentionToken {
  start: number;
  end: number;
  query: string;
}

export interface SkillCandidate {
  name: string;
  description: string;
}

export function findActiveMention(value: string, caret: number): MentionToken | null {
  const before = value.slice(0, caret);
  const quotedMatch = /(^|[\s(])@"((?:[^"\\]|\\.)*)$/.exec(before);
  if (quotedMatch) {
    const rawQuery = quotedMatch[2] ?? "";
    const query = rawQuery.replace(/\\(["\\])/g, "$1");
    const atIndex = caret - rawQuery.length - 2;
    return { start: atIndex, end: caret, query };
  }
  const match = /(^|[\s(])@([^\s@]*)$/.exec(before);
  if (!match) return null;
  const query = match[2] ?? "";
  const atIndex = caret - query.length - 1;
  return { start: atIndex, end: caret, query };
}

export function formatMentionInsertion(path: string): string {
  const isDir = path.endsWith("/");
  if (/[\s"]/.test(path)) {
    const escaped = path.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return isDir ? `@"${escaped}` : `@"${escaped}" `;
  }
  return isDir ? `@${path}` : `@${path} `;
}

export function findActiveSkillMention(value: string, caret: number): MentionToken | null {
  const before = value.slice(0, caret);
  const match = /(^|\s)\$([A-Za-z0-9_-]*)$/.exec(before);
  if (!match) return null;
  const query = match[2] ?? "";
  const start = caret - query.length - 1;
  return { start, end: caret, query };
}

export function formatSkillInsertion(
  name: string,
  trailing: string,
): { insertion: string; caretAdvance: number } {
  const hasTrailingSpace = /^[ \t]/.test(trailing);
  const hasTrailingWhitespace = /^\s/.test(trailing);
  const insertion = hasTrailingWhitespace ? `$${name}` : `$${name} `;
  return {
    insertion,
    caretAdvance: insertion.length + (hasTrailingSpace ? 1 : 0),
  };
}

export interface TokenPopupItem {
  text: string;
  detail: string;
}

export interface TokenPopupDescriptor {
  component: "mention-popup" | "skill-popup";
  label: string;
  idPrefix: "mention-file" | "skill-item";
  sigil: "@" | "$";
  items: TokenPopupItem[];
}

export function mentionPopupDescriptor(files: readonly string[]): TokenPopupDescriptor {
  return {
    component: "mention-popup",
    label: t("composer.workspaceFilesAria"),
    idPrefix: "mention-file",
    sigil: "@",
    items: files.map((p) => ({
      text: p,
      detail: p.endsWith("/") ? t("composer.detailDirectory") : t("composer.detailFile"),
    })),
  };
}

export function skillPopupDescriptor(skills: readonly SkillCandidate[]): TokenPopupDescriptor {
  return {
    component: "skill-popup",
    label: t("composer.skillsAria"),
    idPrefix: "skill-item",
    sigil: "$",
    items: skills.map((s) => ({ text: s.name, detail: s.description })),
  };
}

export function replaceToken(
  value: string,
  token: MentionToken,
  insertion: string,
  caretAdvance = insertion.length,
): { value: string; caret: number } {
  return {
    value: value.slice(0, token.start) + insertion + value.slice(token.end),
    caret: token.start + caretAdvance,
  };
}

export function slashCandidates(
  commands: readonly CommandInfo[],
  prefix: string,
  limit = MENTION_LIMIT,
): CommandInfo[] {
  const matches = commands.filter(
    (c) => isWebAvailableCommand(c) && c.name.toLowerCase().includes(prefix),
  );
  if (!prefix) return matches.slice(0, limit);
  return matches
    .map((cmd, idx) => {
      const lower = cmd.name.toLowerCase();
      return { cmd, rank: lower === prefix ? 0 : lower.startsWith(prefix) ? 1 : 2, idx };
    })
    .sort((a, b) => a.rank - b.rank || a.idx - b.idx)
    .slice(0, limit)
    .map((entry) => entry.cmd);
}

export function skillCandidates(
  commands: readonly CommandInfo[],
  query: string,
  limit = SKILL_LIMIT,
): SkillCandidate[] {
  const q = query.toLowerCase();
  const entries: Array<{ candidate: SkillCandidate; rank: number; idx: number }> = [];
  for (let idx = 0; idx < commands.length; idx += 1) {
    const cmd = commands[idx]!;
    if (!isWebAvailableCommand(cmd) || !cmd.name.startsWith(SKILL_COMMAND_PREFIX)) continue;
    const name = cmd.name.slice(SKILL_COMMAND_PREFIX.length);
    if (!MENTIONABLE_SKILL_NAME_RE.test(name)) continue;
    const lower = name.toLowerCase();
    if (q && !lower.includes(q)) continue;
    const rank = !q ? 0 : lower === q ? 0 : lower.startsWith(q) ? 1 : 2;
    entries.push({
      candidate: { name, description: cmd.description ?? "" },
      rank,
      idx,
    });
  }
  if (!q) return entries.slice(0, limit).map((e) => e.candidate);
  return entries
    .sort((a, b) => a.rank - b.rank || a.idx - b.idx)
    .slice(0, limit)
    .map((e) => e.candidate);
}
