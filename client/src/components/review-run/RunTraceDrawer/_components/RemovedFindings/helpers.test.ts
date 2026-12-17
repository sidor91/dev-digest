import { describe, it, expect } from "vitest";
import type { RemovedFinding } from "@devdigest/shared";
import { groupRemovedByFilter } from "./helpers";

function removed(filter: RemovedFinding["filter"], title: string): RemovedFinding {
  return {
    filter,
    file: "src/a.ts",
    start_line: 3,
    end_line: 5,
    title,
    severity: "WARNING",
    reason: `reason for ${title}`,
  };
}

describe("groupRemovedByFilter", () => {
  it("returns no groups for an empty list", () => {
    // No removed findings means nothing to group.
    expect(groupRemovedByFilter([])).toEqual([]);
  });

  it("groups findings by filter in the order grounding, out_of_scope, repeated_critical", () => {
    const groups = groupRemovedByFilter([
      removed("repeated_critical", "r1"),
      removed("grounding", "g1"),
      removed("out_of_scope", "o1"),
      removed("grounding", "g2"),
    ]);
    // Groups follow the fixed filter order, not the input order.
    expect(groups.map((g) => g.filter)).toEqual(["grounding", "out_of_scope", "repeated_critical"]);
    // Findings inside a group keep their input order.
    expect(groups.map((g) => g.items.map((i) => i.title))).toEqual([["g1", "g2"], ["o1"], ["r1"]]);
  });

  it("leaves out a filter that removed nothing", () => {
    const groups = groupRemovedByFilter([removed("out_of_scope", "o1")]);
    // Only the filter that removed a finding gets a group.
    expect(groups.map((g) => g.filter)).toEqual(["out_of_scope"]);
  });
});
