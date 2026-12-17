import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { RemovedFinding } from "@devdigest/shared";
import messages from "../../../../../../messages/en/runs.json";
import { RemovedFindings } from "./RemovedFindings";

function removed(overrides: Partial<RemovedFinding> = {}): RemovedFinding {
  return {
    filter: "grounding",
    file: "src/a.ts",
    start_line: 3,
    end_line: 5,
    title: "SQL injection",
    severity: "CRITICAL",
    reason: "line 3 is not in the diff",
    ...overrides,
  };
}

function renderRemoved(items: RemovedFinding[]) {
  return render(
    <NextIntlClientProvider locale="en" messages={{ runs: messages }}>
      <RemovedFindings removed={items} />
    </NextIntlClientProvider>,
  );
}

afterEach(cleanup);

describe("RemovedFindings", () => {
  it("shows every removed finding under its filter with file, line range and reason (AC-65)", () => {
    renderRemoved([
      removed(),
      removed({
        filter: "out_of_scope",
        title: "Unrelated rename",
        file: "src/b.ts",
        start_line: 9,
        end_line: 9,
        severity: "SUGGESTION",
        reason: "outside the PR scope",
      }),
      removed({
        filter: "repeated_critical",
        title: "Hardcoded secret",
        severity: "CRITICAL",
        reason: "Hardcoded secret already reported",
      }),
    ]);

    const grounding = within(screen.getByRole("group", { name: "Grounding gate" }));
    // The grounding group lists its finding with location and reason.
    expect(grounding.getByText("SQL injection")).toBeInTheDocument();
    expect(grounding.getByText("src/a.ts:3-5")).toBeInTheDocument();
    expect(grounding.getByText("line 3 is not in the diff")).toBeInTheDocument();

    const scope = within(screen.getByRole("group", { name: "Outside the PR scope" }));
    // A single-line range shows one line number, not a range.
    expect(scope.getByText("src/b.ts:9")).toBeInTheDocument();
    expect(scope.getByText("outside the PR scope")).toBeInTheDocument();

    const repeated = within(screen.getByRole("group", { name: "Repeated critical" }));
    expect(repeated.getByText("Hardcoded secret")).toBeInTheDocument();
    // Findings of one filter do not leak into another group.
    expect(grounding.queryByText("Unrelated rename")).not.toBeInTheDocument();
  });

  it("does not render a group for a filter that removed nothing", () => {
    renderRemoved([removed()]);
    // Only the grounding group exists.
    expect(screen.getByRole("group", { name: "Grounding gate" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Outside the PR scope" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Repeated critical" })).not.toBeInTheDocument();
  });

  it("shows 'No findings removed' for an empty list (AC-65)", () => {
    renderRemoved([]);
    // An empty removed list says so in words.
    expect(screen.getByText("No findings removed")).toBeInTheDocument();
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
  });

  it("renders a reason with markup as plain text", () => {
    const reason = "<script>alert(1)</script> **bold**";
    const { container } = renderRemoved([removed({ reason })]);
    // The reason appears literally, with no element created from it.
    expect(screen.getByText(reason)).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("strong")).toBeNull();
  });
});
