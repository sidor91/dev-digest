import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it } from "vitest";
import type { MultiRunCluster, MultiRunColumn, MultiRunTake } from "@devdigest/shared";
import runs from "../../../../../../messages/en/runs.json";
import { cluster, column, finding } from "../fixtures";
import { DisagreeBlock } from "./DisagreeBlock";

afterEach(cleanup);

const COLUMNS: MultiRunColumn[] = [
  column("r1", "Security"),
  column("r2", "Performance"),
  column("r3", "Style", { status: "running", score: null }),
  column("r4", "Mentor", { status: "failed", score: null, error: "Review failed" }),
];

function take(runId: string, name: string, value: MultiRunTake["take"]): MultiRunTake {
  return { run_id: runId, agent_id: `agent-${runId}`, agent_name: name, take: value };
}

function takes(
  security: MultiRunTake["take"],
  performance: MultiRunTake["take"],
  style: MultiRunTake["take"],
  mentor: MultiRunTake["take"],
): MultiRunTake[] {
  return [
    take("r1", "Security", security),
    take("r2", "Performance", performance),
    take("r3", "Style", style),
    take("r4", "Mentor", mentor),
  ];
}

const magicNumber = cluster(
  "m",
  [
    finding("f1", "r2", {
      severity: "SUGGESTION",
      title: "Magic number 3600",
      file: "src/middleware/ratelimit.ts",
      start_line: 28,
      end_line: 29,
    }),
  ],
  { takes: takes("did_not_flag", "SUGGESTION", "pending", "failed"), conflict: true },
);
const sameTake = cluster(
  "s",
  [
    finding("f2", "r1", { severity: "CRITICAL", title: "Hardcoded key", file: "src/config.ts" }),
    finding("f3", "r2", { severity: "CRITICAL", title: "Hardcoded key", file: "src/config.ts" }),
  ],
  { takes: takes("CRITICAL", "CRITICAL", "pending", "failed"), conflict: false },
);

function renderBlock(columns: MultiRunColumn[], clusters: MultiRunCluster[]) {
  return render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ runs }}>
      <DisagreeBlock columns={columns} clusters={clusters} />
    </NextIntlClientProvider>,
  );
}

function rowOf(title: string) {
  return screen.getByRole("row", { name: new RegExp(title) });
}

describe("DisagreeBlock list (AC-61)", () => {
  it("lists each cluster with file and first line, title and one cell per agent take", () => {
    renderBlock(COLUMNS, [magicNumber, sameTake]);

    // The block is headed "Where agents disagree".
    expect(screen.getByRole("heading", { name: "Where agents disagree" })).toBeInTheDocument();
    // One column per agent of the multi-run, in the multi-run order.
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Cluster",
      "Security",
      "Performance",
      "Style",
      "Mentor",
    ]);
    // A cluster row shows its file and first line, and its title.
    const row = rowOf("Magic number 3600");
    expect(within(row).getByRole("rowheader")).toHaveTextContent(
      "src/middleware/ratelimit.ts:28Magic number 3600",
    );
    // Each cell shows the agent's take: did not flag, a severity, pending, failed, and no more.
    expect(
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["did not flag", "Suggestion", "pending", "failed"]);
    // A severity take shows the severity in every cell that has one.
    expect(
      within(rowOf("Hardcoded key"))
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["Critical", "Critical", "pending", "failed"]);
  });

  it("gives a cell only to agents of the multi-run", () => {
    // The cluster carries a take of an agent that is not a column of this multi-run.
    const stray = [
      ...takes("WARNING", "did_not_flag", "pending", "failed"),
      take("rX", "Arch", "SUGGESTION"),
    ];
    renderBlock(COLUMNS, [{ ...magicNumber, takes: stray }]);

    // Only the four agents of the multi-run have a header and a cell; the stray agent has none.
    expect(screen.queryByRole("columnheader", { name: "Arch" })).toBeNull();
    expect(within(rowOf("Magic number 3600")).getAllByRole("cell")).toHaveLength(4);
  });
});

describe("DisagreeBlock switch (AC-62)", () => {
  it("is off when the block opens and lists only conflicts once it is on", () => {
    renderBlock(COLUMNS, [magicNumber, sameTake]);
    const toggle = screen.getByRole("switch", { name: "Show only conflicts" });

    // The switch is a native checkbox, and it is off when the page opens.
    expect(toggle).toHaveAttribute("type", "checkbox");
    expect(toggle).not.toBeChecked();
    // While it is off, every cluster is listed.
    expect(screen.getAllByRole("row")).toHaveLength(3);

    fireEvent.click(toggle);

    // While it is on, only the conflict is listed.
    expect(toggle).toBeChecked();
    expect(screen.getAllByRole("row")).toHaveLength(2);
    expect(rowOf("Magic number 3600")).toBeInTheDocument();
    expect(screen.queryByRole("row", { name: /Hardcoded key/ })).toBeNull();

    fireEvent.click(toggle);

    // Turning it off lists every cluster again.
    expect(screen.getAllByRole("row")).toHaveLength(3);
  });
});

describe("DisagreeBlock empty states (AC-63)", () => {
  it("shows No disagreements while the switch is on and no cluster is a conflict", () => {
    renderBlock(COLUMNS, [sameTake]);
    fireEvent.click(screen.getByRole("switch", { name: "Show only conflicts" }));

    // Nothing to list with the switch on reads "No disagreements".
    expect(screen.getByText("No disagreements")).toBeInTheDocument();
    expect(screen.queryByText("No findings")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("shows No findings while the switch is off and there is no cluster", () => {
    renderBlock(COLUMNS, []);

    // Nothing to list with the switch off reads "No findings".
    expect(screen.getByText("No findings")).toBeInTheDocument();
    expect(screen.queryByText("No disagreements")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("shows No disagreements, not No findings, when the switch is on and there is no cluster", () => {
    renderBlock(COLUMNS, []);
    fireEvent.click(screen.getByRole("switch", { name: "Show only conflicts" }));

    // The switch decides the wording, not the reason for the empty list.
    expect(screen.getByText("No disagreements")).toBeInTheDocument();
  });

  it("shows No findings when every agent run failed", () => {
    const failed = COLUMNS.map((c) => ({ ...c, status: "failed" as const, findings: [] }));
    renderBlock(failed, []);

    // Every column failed, so there are no clusters and the block reads "No findings".
    expect(screen.getByText("No findings")).toBeInTheDocument();
  });
});
