import { describe, expect, it } from "vitest";
import { evalCaseAction } from "./helpers";

const UNDECIDED = { id: "f1", accepted_at: null, dismissed_at: null };
const AGENT = { id: "agent-1", exists: true };

describe("evalCaseAction", () => {
  it("is disabled until the finding is accepted or dismissed", () => {
    // EP AC-1: an undecided finding cannot become a case yet.
    expect(evalCaseAction(UNDECIDED, AGENT)).toStrictEqual({
      kind: "disabled",
      reason: "undecided",
    });
  });

  it.each([
    ["accepted", { ...UNDECIDED, accepted_at: "2026-12-01T00:00:00.000Z" }],
    ["dismissed", { ...UNDECIDED, dismissed_at: "2026-12-01T00:00:00.000Z" }],
  ])("opens the producing agent's case editor for a %s finding", (_label, finding) => {
    // EP AC-2, AC-3: a decided finding opens the editor pre-filled from it.
    expect(evalCaseAction(finding, AGENT)).toStrictEqual({
      kind: "available",
      href: "/agents/agent-1/evals/new?finding=f1",
    });
  });

  const ACCEPTED = { ...UNDECIDED, accepted_at: "2026-12-01T00:00:00.000Z" };

  it.each([
    ["the review lost its agent id", ACCEPTED, { id: null }],
    ["the agent is not in the agent list", ACCEPTED, { id: "agent-1", exists: false }],
    ["the finding is also undecided", UNDECIDED, { id: null }],
  ])("is disabled as deleted when %s", (_label, finding, agent) => {
    // EP AC-7: a deleted agent disables the action, ahead of the undecided hint (as the
    // draft API answers agent_missing before finding_undecided).
    expect(evalCaseAction(finding, agent)).toStrictEqual({
      kind: "disabled",
      reason: "agentDeleted",
    });
  });

  it("stays available while the agent list is still unknown", () => {
    // The draft API decides whether the agent exists; the editor shows its refusal.
    expect(evalCaseAction(ACCEPTED, { id: "agent-1" })).toStrictEqual({
      kind: "available",
      href: "/agents/agent-1/evals/new?finding=f1",
    });
  });

  it("encodes the ids in the editor URL", () => {
    // Ids reach the URL as single path and query values.
    expect(evalCaseAction({ ...ACCEPTED, id: "f/1&x" }, { id: "a b", exists: true })).toStrictEqual(
      { kind: "available", href: "/agents/a%20b/evals/new?finding=f%2F1%26x" },
    );
  });
});
