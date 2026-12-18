import { describe, expect, it } from "vitest";
import { MultiRunLaunchRequest } from "@devdigest/shared";
import {
  MAX_AGENTS_PER_RUN,
  checkedInListOrder,
  defaultSelection,
  exceedsAgentLimit,
  toggleAgent,
} from "./agent-selection";

const agents = [
  { id: "a1", enabled: true },
  { id: "a2", enabled: false },
  { id: "a3", enabled: true },
];

describe("defaultSelection (AC-29)", () => {
  it("checks every enabled agent and no disabled one", () => {
    // Enabled agents start checked; a disabled agent starts unchecked.
    expect([...defaultSelection(agents)].sort()).toEqual(["a1", "a3"]);
  });

  it("checks nothing when there are no agents", () => {
    // An empty workspace has nothing to check.
    expect(defaultSelection([]).size).toBe(0);
  });
});

describe("toggleAgent", () => {
  it("checks an unchecked agent without changing the given set", () => {
    const checked = new Set(["a1"]);
    // The new set holds both agents.
    expect([...toggleAgent(checked, "a2")].sort()).toEqual(["a1", "a2"]);
    // The given set is left as it was, so React sees a new value.
    expect([...checked]).toEqual(["a1"]);
  });

  it("unchecks a checked agent", () => {
    // Toggling a checked agent removes it.
    expect([...toggleAgent(new Set(["a1", "a2"]), "a1")]).toEqual(["a2"]);
  });
});

describe("checkedInListOrder (AC-31)", () => {
  it("lists the checked agents in the order of the agent list, not the order they were checked", () => {
    // The launch sends the checked agents in their listed order.
    expect(checkedInListOrder(agents, new Set(["a3", "a2"]))).toEqual(["a2", "a3"]);
  });

  it("leaves out a checked id that is no longer in the list", () => {
    // A deleted agent is not sent.
    expect(checkedInListOrder(agents, new Set(["gone", "a1"]))).toEqual(["a1"]);
  });

  it("lists nothing when nothing is checked", () => {
    // No checked agent means an empty launch list.
    expect(checkedInListOrder(agents, new Set())).toEqual([]);
  });
});

describe("exceedsAgentLimit", () => {
  it.each([
    [0, false],
    [1, false],
    [MAX_AGENTS_PER_RUN, false],
    [MAX_AGENTS_PER_RUN + 1, true],
    [200, true],
  ])("with %i checked agents the run is blocked: %s", (checkedCount, blocked) => {
    // Up to 50 checked agents may run; 51 or more may not.
    expect(exceedsAgentLimit(checkedCount)).toBe(blocked);
  });

  it("is the limit of the launch contract", () => {
    const ids = (count: number) => Array.from({ length: count }, (_, index) => `a${index}`);
    // The contract accepts exactly as many agent ids as the picker lets the user check.
    expect(MultiRunLaunchRequest.safeParse({ agent_ids: ids(MAX_AGENTS_PER_RUN) }).success).toBe(
      true,
    );
    expect(
      MultiRunLaunchRequest.safeParse({ agent_ids: ids(MAX_AGENTS_PER_RUN + 1) }).success,
    ).toBe(false);
  });
});
