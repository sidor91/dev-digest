import { describe, expect, it } from "vitest";
import { cluster, column, finding } from "../fixtures";
import { takeCells, visibleRows } from "./helpers";

const agree = cluster("a", [finding("fa", "r1")], { conflict: false });
const clash = cluster("b", [finding("fb", "r1")], { conflict: true });
const other = cluster("c", [finding("fc", "r2")], { conflict: true });

describe("visibleRows (AC-62)", () => {
  it("lists every cluster in order while the switch is off", () => {
    // With "Show only conflicts" off, every cluster is listed, in the order the server sent.
    expect(visibleRows([agree, clash, other], false).map((c) => c.key)).toEqual(["a", "b", "c"]);
  });

  it("lists only conflicts while the switch is on", () => {
    // With "Show only conflicts" on, a cluster the agents agree on is left out.
    expect(visibleRows([agree, clash, other], true).map((c) => c.key)).toEqual(["b", "c"]);
  });

  it("gives nothing for no clusters, on or off", () => {
    // No clusters means no rows, whatever the switch says.
    expect(visibleRows([], false)).toEqual([]);
    expect(visibleRows([], true)).toEqual([]);
  });

  it("gives nothing while on when no cluster is a conflict", () => {
    // Clusters without a conflict leave the conflicts-only list empty.
    expect(visibleRows([agree], true)).toEqual([]);
  });
});

describe("takeCells (AC-61)", () => {
  const takes = [
    { run_id: "r1", agent_id: "a1", agent_name: "Security", take: "WARNING" as const },
    { run_id: "r2", agent_id: "a2", agent_name: "Performance", take: "did_not_flag" as const },
    { run_id: "rX", agent_id: "aX", agent_name: "Architecture", take: "SUGGESTION" as const },
  ];
  const columns = [column("r2", "Performance"), column("r1", "Security")];

  it("gives one cell per column of the multi-run, in column order", () => {
    // Cells follow the multi-run columns, one per agent run.
    expect(takeCells({ takes }, columns).map((t) => t?.run_id)).toEqual(["r2", "r1"]);
  });

  it("gives no cell to an agent that is not in the multi-run", () => {
    // Architecture is not a column of this multi-run, so it gets no cell.
    expect(takeCells({ takes }, columns).map((t) => t?.agent_name)).not.toContain("Architecture");
  });

  it("gives an empty cell to a column the cluster has no take for", () => {
    // A column without a take keeps its place as an empty cell.
    expect(takeCells({ takes: [takes[0]!] }, columns)).toEqual([null, takes[0]]);
  });
});
