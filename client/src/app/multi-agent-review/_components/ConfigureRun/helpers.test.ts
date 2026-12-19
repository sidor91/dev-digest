import { describe, expect, it } from "vitest";
import type { PrMeta } from "@devdigest/shared";
import { enabledAgentIds, canRun, pickablePulls, pickedPullId } from "./helpers";

function pull(id: string | null | undefined, number: number): PrMeta {
  return {
    id,
    number,
    title: `PR ${number}`,
    author: "ana",
    branch: "feature",
    base: "main",
    head_sha: "abc",
    additions: 1,
    deletions: 0,
    files_count: 1,
    status: "open",
  };
}

describe("pickablePulls", () => {
  it("keeps the pull requests that have a studio id, in the listed order", () => {
    const list = [pull("p1", 1), pull(null, 2), pull(undefined, 3), pull("p4", 4)];
    expect(pickablePulls(list).map((p) => p.number)).toEqual([1, 4]);
  });

  it("returns an empty list while the pull requests are not loaded", () => {
    expect(pickablePulls(undefined)).toEqual([]);
  });
});

describe("pickedPullId", () => {
  const pulls = pickablePulls([pull("p1", 1), pull("p2", 2)]);

  it("returns the picked id while it is in the list", () => {
    expect(pickedPullId(pulls, "p2")).toBe("p2");
  });

  it("returns null when nothing is picked or the picked pull request left the list", () => {
    expect(pickedPullId(pulls, null)).toBeNull();
    // The active repository changed after the pick, so the old id is no longer offered.
    expect(pickedPullId(pulls, "gone")).toBeNull();
  });
});

describe("enabledAgentIds", () => {
  it("selects the enabled agents only, so a disabled agent stays unchecked", () => {
    const agents = [
      { id: "a1", enabled: true },
      { id: "a2", enabled: false },
      { id: "a3", enabled: true },
    ];
    expect([...enabledAgentIds(agents)]).toEqual(["a1", "a3"]);
  });
});

describe("canRun", () => {
  it("needs a picked pull request and at least one checked agent", () => {
    expect(canRun({ prId: "p1", agentCount: 2 })).toBe(true);
    expect(canRun({ prId: null, agentCount: 2 })).toBe(false);
    expect(canRun({ prId: "p1", agentCount: 0 })).toBe(false);
  });

  it("is blocked above the 50 agents one run may start", () => {
    // 50 agents may run; 51 may not.
    expect(canRun({ prId: "p1", agentCount: 50 })).toBe(true);
    expect(canRun({ prId: "p1", agentCount: 51 })).toBe(false);
  });
});
