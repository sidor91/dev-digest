/**
 * Load a skill / agent artifact from disk as text, to inject as a system prompt. This is what
 * makes skillTask/agentTask measure the artifact's CONTENT in isolation.
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { SKILLS_DIR, AGENTS_DIR } from "./paths.js";

function stripFrontmatter(md: string): string {
  if (md.startsWith("---")) {
    const end = md.indexOf("\n---", 3);
    if (end !== -1) return md.slice(end + 4).replace(/^\n+/, "");
  }
  return md;
}

/** SKILL.md plus every references/*.md — the full payload the harness would assemble. */
export function skillContent(skillName: string): string {
  const dir = join(SKILLS_DIR, skillName);
  const skillMd = join(dir, "SKILL.md");
  if (!existsSync(skillMd)) throw new Error(`SKILL.md not found: ${skillMd}`);
  const parts = [readFileSync(skillMd, "utf8")];
  const refs = join(dir, "references");
  if (existsSync(refs)) {
    for (const f of readdirSync(refs).filter((f) => f.endsWith(".md")).sort()) {
      parts.push(`\n\n## Reference: ${f}\n\n${readFileSync(join(refs, f), "utf8")}`);
    }
  }
  return parts.join("\n");
}

function readAgent(agentName: string): { md: string; frontmatter: string } {
  const f = join(AGENTS_DIR, `${agentName}.md`);
  if (!existsSync(f)) throw new Error(`agent not found: ${f}`);
  const md = readFileSync(f, "utf8");
  const fmEnd = md.startsWith("---") ? md.indexOf("\n---", 3) : -1;
  return { md, frontmatter: fmEnd !== -1 ? md.slice(0, fmEnd) : "" };
}

/** A frontmatter list, written inline (`key: a, b`) or as `- item` lines. */
function frontmatterList(frontmatter: string, key: string): string[] {
  const match = frontmatter.match(new RegExp(`^${key}:[ \\t]*(.*)((?:\\n[ \\t]+-[ \\t]+.+)*)`, "m"));
  if (!match) return [];
  const [, inline, block] = match;
  const items = inline.trim() ? inline.split(",") : block.split("\n").map((l) => l.replace(/^\s*-/, ""));
  return items.map((i) => i.trim()).filter(Boolean);
}

/**
 * The agent's behavioral prompt, followed by the skills its frontmatter preloads, which
 * Claude Code puts in the subagent's context at launch.
 */
export function agentContent(agentName: string): string {
  const { md, frontmatter } = readAgent(agentName);
  const skills = frontmatterList(frontmatter, "skills").map(
    (skill) => `\n\n## Preloaded skill: ${skill}\n\n${stripFrontmatter(skillContent(skill))}`,
  );
  return stripFrontmatter(md) + skills.join("");
}

// Tools the eval refuses to hand a subagent: evals run against the LIVE repo (permissionMode
// "dontAsk", so only allowedTools run), and a mutating tool could take real actions. An agent that declares these still runs — it
// just runs read-only, which is all an eval ever needs.
const MUTATING_TOOLS = new Set(["Write", "Edit", "NotebookEdit", "Bash"]);
const READONLY_FALLBACK = ["Read", "Grep", "Glob"];

/**
 * The read-only part of an agent's tool set, so the eval can run a tool-using agent the way
 * production does. No `tools:` line, `*` or "All tools" means every tool in Claude Code and
 * becomes the read-only fallback. Mutating and disallowed tools are always removed.
 */
export function agentTools(agentName: string): string[] {
  const { frontmatter } = readAgent(agentName);
  const declared = frontmatterList(frontmatter, "tools");
  const all = declared.length === 0 || declared.some((t) => t === "*" || /all tools/i.test(t));
  const disallowed = new Set(frontmatterList(frontmatter, "disallowedTools"));
  return (all ? READONLY_FALLBACK : declared).filter((t) => !MUTATING_TOOLS.has(t) && !disallowed.has(t));
}
