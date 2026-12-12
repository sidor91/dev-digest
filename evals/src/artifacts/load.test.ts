import { describe, expect, it } from "vitest";
import { agentContent, agentTools } from "./load.js";

// Reads the real .claude/agents of this repository; no model calls.
describe("agent loading for this repository's definitions", () => {
  it("gives a read-only tool set to an agent without a tools line", () => {
    // Expected: every tool minus the mutating ones.
    expect(agentTools("architecture-reviewer")).toEqual(["Read", "Grep", "Glob"]);
  });

  it("drops mutating tools from a declared tools line", () => {
    // Expected: researcher keeps its read tools and loses Bash.
    const tools = agentTools("researcher");
    expect(tools).toContain("Read");
    expect(tools).not.toContain("Bash");
  });

  it("appends the preloaded skills to the agent prompt", () => {
    // Expected: each skill of the frontmatter list follows the prompt under its own heading.
    const content = agentContent("architecture-reviewer");
    for (const skill of ["engineering-insights", "onion-architecture", "frontend-ui-architecture"]) {
      expect(content).toContain(`## Preloaded skill: ${skill}`);
    }
    expect(content).toContain("# Onion Architecture");
  });
});
