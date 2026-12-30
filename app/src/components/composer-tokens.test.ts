import { describe, expect, test } from "bun:test";
import type { CommandInfo } from "../rpc/types";
import {
  findActiveMention,
  findActiveSkillMention,
  formatMentionInsertion,
  formatSkillInsertion,
  replaceToken,
  skillCandidates,
  slashCandidates,
} from "./composer-tokens";

describe("composer-tokens", () => {
  test("findActiveMention detects unquoted and quoted @ mentions", () => {
    expect(findActiveMention("@src/a", 6)).toEqual({ start: 0, end: 6, query: "src/a" });
    expect(findActiveMention("see (@app/b", 11)).toEqual({ start: 5, end: 11, query: "app/b" });
    expect(findActiveMention('open @"my \\"file\\"', 18)).toEqual({
      start: 5,
      end: 18,
      query: 'my "file"',
    });
    expect(findActiveMention("email@host", 10)).toBeNull();
  });

  test("formatMentionInsertion quotes spaces and omits trailing space for dirs", () => {
    expect(formatMentionInsertion("src/app.ts")).toBe("@src/app.ts ");
    expect(formatMentionInsertion("src/")).toBe("@src/");
    expect(formatMentionInsertion("my file.txt")).toBe('@"my file.txt" ');
    expect(formatMentionInsertion("my dir/")).toBe('@"my dir/');
  });

  test("findActiveSkillMention requires start or whitespace and stops at non-name chars", () => {
    expect(findActiveSkillMention("$", 1)).toEqual({ start: 0, end: 1, query: "" });
    expect(findActiveSkillMention("$release-notes", 14)).toEqual({
      start: 0,
      end: 14,
      query: "release-notes",
    });
    expect(findActiveSkillMention("check $alpha_1", 14)).toEqual({
      start: 6,
      end: 14,
      query: "alpha_1",
    });
    expect(findActiveSkillMention("line1\n$beta", 11)).toEqual({
      start: 6,
      end: 11,
      query: "beta",
    });
    expect(findActiveSkillMention("check $alpha.md", 12)).toEqual({
      start: 6,
      end: 12,
      query: "alpha",
    });
    expect(findActiveSkillMention("check $alpha.md", 15)).toBeNull();
    expect(findActiveSkillMention("check $alpha,", 13)).toBeNull();
    expect(findActiveSkillMention("check $alpha:next", 17)).toBeNull();
    expect(findActiveSkillMention("a$release-notes", 15)).toBeNull();
    expect(findActiveSkillMention("($release-notes", 15)).toBeNull();
    expect(findActiveSkillMention("$release-notes ", 15)).toBeNull();
  });

  test("formatSkillInsertion appends one space unless whitespace already follows", () => {
    expect(formatSkillInsertion("release-notes", "")).toEqual({
      insertion: "$release-notes ",
      caretAdvance: 15,
    });
    expect(formatSkillInsertion("release-notes", ".md")).toEqual({
      insertion: "$release-notes ",
      caretAdvance: 15,
    });
    expect(formatSkillInsertion("release-notes", " next")).toEqual({
      insertion: "$release-notes",
      caretAdvance: 15,
    });
    expect(formatSkillInsertion("release-notes", "\nnext")).toEqual({
      insertion: "$release-notes",
      caretAdvance: 14,
    });
  });

  test("skillCandidates filters skill:* web-available mentionable names, ranks matches, and caps length", () => {
    const commands: CommandInfo[] = [
      { name: "help", description: "Show help" },
      { name: "skill:my-notes", description: "Contains notes" },
      { name: "skill:notes-v2", description: "Prefix match" },
      { name: "skill:notes", description: "Exact match" },
      { name: "skill:notes.bad", description: "Dot cannot be mentioned" },
      { name: "skill:notes:bad", description: "Colon cannot be mentioned" },
      { name: "skill:notes bad", description: "Space cannot be mentioned" },
      { name: "skill:tui-notes", description: "TUI only", availability: "tui" },
      { name: "skill:local-notes", description: "Local only", local_only: true },
    ];

    expect(skillCandidates(commands, "NOTES")).toEqual([
      { name: "notes", description: "Exact match" },
      { name: "notes-v2", description: "Prefix match" },
      { name: "my-notes", description: "Contains notes" },
    ]);

    const many: CommandInfo[] = Array.from({ length: 16 }, (_, i) => ({
      name: `skill:s-${i}`,
      description: `Skill ${i}`,
    }));
    expect(skillCandidates(many, "")).toHaveLength(12);
    expect(skillCandidates(many, "s-1")).toHaveLength(7);
  });

  test("replaceToken and slashCandidates preserve caret and ranking contracts", () => {
    expect(replaceToken("run $rel next", { start: 4, end: 8, query: "rel" }, "$release", 9)).toEqual({
      value: "run $release next",
      caret: 13,
    });
    const commands: CommandInfo[] = [
      { name: "my-help", description: "contains" },
      { name: "helper", description: "prefix" },
      { name: "help", description: "exact" },
      { name: "tui-help", description: "hidden", availability: "tui" },
    ];
    expect(slashCandidates(commands, "help").map((c) => c.name)).toEqual([
      "help",
      "helper",
      "my-help",
    ]);
  });
});
