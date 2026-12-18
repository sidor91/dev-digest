import { afterEach, describe, expect, it, vi } from "vitest";
import { cluster, column, finding } from "./fixtures";
import {
  VIEW_MODE_STORAGE_KEY,
  alsoFoundBy,
  clusterAgents,
  clusterStatus,
  doneScore,
  failureReasonOf,
  findingActionStatus,
  formatRunDuration,
  hasActiveRun,
  readViewMode,
  writeViewMode,
} from "./helpers";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("readViewMode and writeViewMode (AC-76)", () => {
  it("opens in Columns when the user has not chosen a mode yet", () => {
    // No stored choice in this browser gives the Columns mode.
    expect(readViewMode()).toBe("columns");
  });

  it.each([
    ["tabs", "tabs"],
    ["columns", "columns"],
  ] as const)("opens in the stored mode %s", (stored, mode) => {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, stored);
    // The page opens in the mode the user last chose in this browser.
    expect(readViewMode()).toBe(mode);
  });

  it.each(["", "grid", "TABS"])("opens in Columns when the stored value %j is not a mode", (v) => {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, v);
    // An empty or unknown stored value falls back to Columns.
    expect(readViewMode()).toBe("columns");
  });

  it("opens in Columns when the browser storage cannot be read", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    // Blocked storage does not break the page; it opens in Columns.
    expect(readViewMode()).toBe("columns");
  });

  it("remembers the chosen mode for the next visit", () => {
    writeViewMode("tabs");
    // The choice is stored under the page's key and read back on the next open.
    expect(localStorage.getItem(VIEW_MODE_STORAGE_KEY)).toBe("tabs");
    expect(readViewMode()).toBe("tabs");
  });

  it("ignores a storage that cannot be written", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    // A failed write keeps the page working without an error.
    expect(() => writeViewMode("tabs")).not.toThrow();
  });
});

describe("alsoFoundBy (AC-51)", () => {
  const takes = [
    { run_id: "r1", agent_id: "a1", agent_name: "Security", take: "WARNING" as const },
    { run_id: "r2", agent_id: "a2", agent_name: "Performance", take: "WARNING" as const },
    { run_id: "r3", agent_id: null, agent_name: "Deleted agent", take: "CRITICAL" as const },
  ];

  it("names no agent for a finding that is in no cluster", () => {
    // A finding outside every cluster shares nothing with another agent.
    expect(alsoFoundBy([], finding("f1", "r1"))).toEqual([]);
  });

  it("names no agent when the cluster holds only the same agent's findings", () => {
    const own = cluster("f1", [finding("f1", "r1"), finding("f2", "r1")], { takes });
    // Two findings of the same agent in one cluster are not "found by" another agent.
    expect(alsoFoundBy([own], finding("f1", "r1"))).toEqual([]);
  });

  it("names every other agent of the cluster once, in the multi-run order", () => {
    const shared = cluster(
      "f1",
      [finding("f4", "r3"), finding("f1", "r1"), finding("f2", "r2"), finding("f3", "r2")],
      { takes },
    );
    // Other agents are listed once each, in takes order, and the finding's own agent is left out.
    expect(alsoFoundBy([shared], finding("f1", "r1"))).toEqual(["Performance", "Deleted agent"]);
  });

  it("looks only at the cluster that holds the finding", () => {
    const mine = cluster("f1", [finding("f1", "r1"), finding("f2", "r2")], { takes });
    const other = cluster("f5", [finding("f5", "r1"), finding("f6", "r3")], { takes });
    // An agent that shares only another cluster is not named.
    expect(alsoFoundBy([other, mine], finding("f1", "r1"))).toEqual(["Performance"]);
  });
});

describe("formatRunDuration (AC-47)", () => {
  it("shows no duration while the run has none", () => {
    // A run that has not ended has no duration yet.
    expect(formatRunDuration(null)).toBeNull();
  });

  it.each([
    [0, "0.0s"],
    [8_200, "8.2s"],
    [59_949, "59.9s"],
    [59_950, "1m"],
    [65_000, "1m 5s"],
    [120_000, "2m"],
  ])("formats %i ms as %s", (ms, label) => {
    // Seconds with one decimal under a minute, then whole minutes and seconds.
    expect(formatRunDuration(ms)).toBe(label);
  });
});

describe("failureReasonOf (AC-73)", () => {
  it("shows the saved reason of a failed run", () => {
    const failed = column("r1", "Security", {
      status: "failed",
      error: "Insufficient provider credit (HTTP 402)",
    });
    // A failed column shows the reason the server saved.
    expect(failureReasonOf(failed, "Review failed")).toBe(
      "Insufficient provider credit (HTTP 402)",
    );
  });

  it("shows the fallback when a failed run has no saved reason", () => {
    const failed = column("r1", "Security", { status: "failed", error: null });
    // A failed run without a reason still says it failed.
    expect(failureReasonOf(failed, "Review failed")).toBe("Review failed");
  });

  it.each(["queued", "running", "done", "cancelled"] as const)(
    "shows no reason for a %s run",
    (status) => {
      // Only a failed run has a failure reason.
      expect(failureReasonOf(column("r1", "Security", { status, error: "x" }), "f")).toBeNull();
    },
  );
});

describe("hasActiveRun (AC-46, AC-70)", () => {
  it.each(["queued", "running"] as const)("is true with a %s run", (status) => {
    const columns = [column("r1", "A"), column("r2", "B", { status })];
    // A queued or running agent run keeps the multi-run cancellable.
    expect(hasActiveRun(columns)).toBe(true);
  });

  it("is false when every run has ended", () => {
    const columns = [
      column("r1", "A", { status: "done" }),
      column("r2", "B", { status: "failed" }),
      column("r3", "C", { status: "cancelled" }),
    ];
    // Ended runs leave nothing to cancel.
    expect(hasActiveRun(columns)).toBe(false);
  });

  it("is false with no columns", () => {
    // A multi-run whose runs were all deleted has nothing to cancel.
    expect(hasActiveRun([])).toBe(false);
  });
});

const ACCEPTED = { accepted_at: "2026-12-18T10:05:00.000Z", dismissed_at: null };
const DISMISSED = { accepted_at: null, dismissed_at: "2026-12-18T10:05:00.000Z" };
const OPEN = { accepted_at: null, dismissed_at: null };

describe("findingActionStatus (AC-55)", () => {
  it.each([
    ["accepted", ACCEPTED],
    ["dismissed", DISMISSED],
    ["open", OPEN],
  ] as const)("reads %s from the saved timestamps", (status, saved) => {
    // A finding's status is the action saved on it, or open when none is.
    expect(findingActionStatus(saved)).toBe(status);
  });
});

describe("clusterStatus (AC-55, AC-57)", () => {
  it.each([
    ["accepted", [ACCEPTED, ACCEPTED], { accepted: 2, dismissed: 0, open: 0 }],
    ["dismissed", [DISMISSED], { accepted: 0, dismissed: 1, open: 0 }],
    ["open", [OPEN, OPEN], { accepted: 0, dismissed: 0, open: 2 }],
  ] as const)("is %s when every original has that status", (status, originals, counts) => {
    // Originals that all share one status give the cluster that status.
    expect(clusterStatus([...originals])).toEqual({ status, counts });
  });

  it.each([
    [[ACCEPTED, OPEN], { accepted: 1, dismissed: 0, open: 1 }],
    [[ACCEPTED, DISMISSED], { accepted: 1, dismissed: 1, open: 0 }],
    [[DISMISSED, OPEN, OPEN, ACCEPTED], { accepted: 1, dismissed: 1, open: 2 }],
  ])("is mixed with the count per status for %j", (originals, counts) => {
    // Originals with different statuses make the cluster mixed, with a count per status.
    expect(clusterStatus(originals)).toEqual({ status: "mixed", counts });
  });
});

describe("clusterAgents (AC-53)", () => {
  const columns = [column("r1", "Security"), column("r2", "Performance"), column("r3", "Style")];

  it("gives one chip per agent with a finding, in the multi-run order", () => {
    const c = cluster("f1", [finding("f3", "r3"), finding("f1", "r1")]);
    // Each agent with a finding gets a chip, ordered as the columns are.
    expect(clusterAgents(c, columns)).toEqual([
      { runId: "r1", name: "Security" },
      { runId: "r3", name: "Style" },
    ]);
  });

  it("gives one chip for two findings of the same agent", () => {
    const c = cluster("f1", [finding("f1", "r2"), finding("f2", "r2")]);
    // Two findings of one agent in a cluster give that agent a single chip.
    expect(clusterAgents(c, columns)).toEqual([{ runId: "r2", name: "Performance" }]);
  });

  it("leaves out agents with no finding in the cluster", () => {
    const c = cluster("f1", [finding("f1", "r2")]);
    // An agent of the multi-run without a finding here gets no chip.
    expect(clusterAgents(c, columns).map((agent) => agent.name)).toEqual(["Performance"]);
  });
});

describe("doneScore (AC-47, AC-52)", () => {
  it("shows the score of a done run", () => {
    // A done run shows its score.
    expect(doneScore(column("r1", "A", { status: "done", score: 64 }))).toBe(64);
  });

  it("shows no score for a done run without one", () => {
    // A done run the server saved no score for shows none.
    expect(doneScore(column("r1", "A", { status: "done", score: null }))).toBeNull();
  });

  it.each(["queued", "running", "failed", "cancelled"] as const)(
    "shows no score for a %s run",
    (status) => {
      // Only a done run shows a score, even when another status carries one.
      expect(doneScore(column("r1", "A", { status, score: 50 }))).toBeNull();
    },
  );
});
