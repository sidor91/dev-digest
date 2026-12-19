import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { RunTrace } from "@devdigest/shared";
import messages from "../../../../../../messages/en/runs.json";
import prReview from "../../../../../../messages/en/prReview.json";
import { TraceBody } from "./TraceBody";

const ARCH_TEXT =
  '<untrusted source="docs/architecture.md">\napi/ does not import db/\n</untrusted>';
const API_TEXT =
  '<untrusted source="specs/public-api.md">\nKeep the public API stable.\n</untrusted>';
const BLOCK = `## Project context\nThese documents come from this repository.\n\n${ARCH_TEXT}\n\n${API_TEXT}`;

const BASE: RunTrace = {
  config: {
    agent: "Security",
    version: "1",
    provider: "openai",
    model: "gpt-4.1",
    pr: 482,
    source: "local",
    skills: [],
  },
  stats: {
    duration_ms: 8200,
    tokens_in: 12000,
    tokens_out: 1500,
    cost_usd: 0.004,
    cost_source: "reported",
    findings: 0,
    grounding: "0/0 passed",
  },
  prompt_assembly: {
    system: "You are a reviewer.",
    skills: "## Skills / rules\n### Coverage",
    skills_tokens: 7,
    memory: null,
    repo_map: "## Repo skeleton\nsrc/index.ts",
    specs: BLOCK,
    user: "Review PR #482",
  },
  tool_calls: [],
  raw_output: "{}",
  memory_pulled: [],
  specs_read: ["docs/architecture.md", "specs/public-api.md"],
  log: [],
};

const WITH_CONTEXT: RunTrace = {
  ...BASE,
  project_context: {
    limit_tokens: 16000,
    total_tokens: 1530,
    documents: [
      {
        path: "docs/architecture.md",
        origin: "agent",
        status: "read",
        version: "head",
        tokens: 1200,
        text: ARCH_TEXT,
      },
      {
        path: "docs/gone.md",
        origin: "agent",
        status: "missing",
        version: null,
        tokens: null,
        text: null,
      },
      {
        path: "specs/public-api.md",
        origin: { skill_id: "s1", skill_name: "API" },
        status: "read",
        version: "working_copy",
        tokens: 330,
        text: API_TEXT,
      },
      {
        path: "docs/empty.md",
        origin: { skill_id: "s1", skill_name: "API" },
        status: "unreadable",
        version: "head",
        tokens: null,
        text: null,
      },
      {
        path: "docs/huge.md",
        origin: "agent",
        status: "over_limit",
        version: "head",
        tokens: 20000,
        text: null,
      },
    ],
  },
};

function renderTrace(trace: RunTrace) {
  return render(
    <NextIntlClientProvider locale="en" messages={{ runs: messages, prReview }}>
      <TraceBody trace={trace} findings={[]} />
    </NextIntlClientProvider>,
  );
}

function specsReadRow() {
  return screen.getByText("Specs read").parentElement!;
}

afterEach(cleanup);

describe("TraceBody project context", () => {
  it("lists included documents with tokens and skipped documents with their status under Specs read (AC-35)", () => {
    renderTrace(WITH_CONTEXT);
    const row = within(specsReadRow());
    expect(row.getByText("docs/architecture.md · 1,200 tokens")).toBeInTheDocument();
    expect(row.getByText("specs/public-api.md · 330 tokens")).toBeInTheDocument();
    expect(row.getByText("docs/gone.md · missing")).toBeInTheDocument();
    expect(row.getByText("docs/empty.md · unreadable")).toBeInTheDocument();
    expect(row.getByText("docs/huge.md · over limit")).toBeInTheDocument();
  });

  it("shows the attached specs row between Skills and Repo skeleton in Prompt assembly (AC-36)", () => {
    renderTrace(WITH_CONTEXT);
    fireEvent.click(screen.getByRole("button", { name: "Prompt assembly" }));

    const skills = screen.getByRole("button", { name: "Skills ~7 added tokens" });
    const context = screen.getByRole("button", {
      name: "Project context — attached specs (untrusted) ~1,530 added tokens",
    });
    const repoMap = screen.getByRole("button", { name: "Repo skeleton — repo-intel (dynamic)" });
    expect(skills.compareDocumentPosition(context) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      context.compareDocumentPosition(repoMap) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Project context (dynamic)" }),
    ).not.toBeInTheDocument();

    fireEvent.click(context);
    fireEvent.click(screen.getByRole("button", { name: "specs/public-api.md 330 tokens" }));
    expect(screen.getByText(API_TEXT, { normalizer: (text) => text })).toBeInTheDocument();
  });

  it("renders a trace saved without per-document records as before (AC-37)", () => {
    const oldBlock =
      '## Project context\n<untrusted source="spec-0">\napi/ does not import db/\n</untrusted>';
    const oldTrace: RunTrace = {
      ...BASE,
      prompt_assembly: { ...BASE.prompt_assembly, specs: oldBlock },
      specs_read: ["docs/architecture.md", "specs/public-api.md"],
    };
    renderTrace(oldTrace);

    const row = within(specsReadRow());
    expect(row.getByText("docs/architecture.md")).toBeInTheDocument();
    expect(row.getByText("specs/public-api.md")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Prompt assembly" }));
    expect(
      screen.queryByRole("button", { name: /attached specs \(untrusted\)/ }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Project context (dynamic)" }));
    expect(screen.getByText(oldBlock, { normalizer: (text) => text })).toBeInTheDocument();
  });
});

describe("TraceBody usage and removed findings", () => {
  const WITH_REMOVED: RunTrace = {
    ...BASE,
    stats: { ...BASE.stats, grounding: "2/3 passed" },
    removed_findings: [
      {
        filter: "grounding",
        file: "src/a.ts",
        start_line: 3,
        end_line: 5,
        title: "SQL injection",
        severity: "CRITICAL",
        reason: "line 3 is not in the diff",
      },
      {
        filter: "out_of_scope",
        file: "src/b.ts",
        start_line: 9,
        end_line: 9,
        title: "Unrelated rename",
        severity: "SUGGESTION",
        reason: "<script>x</script>",
      },
    ],
  };

  it("shows tokens, cost with its source, the grounding summary and the removed list by filter (AC-65)", () => {
    renderTrace(WITH_REMOVED);
    // Tokens in and out, and the grounding summary, are in the Stats section.
    expect(screen.getByText("12k→1.5k")).toBeInTheDocument();
    expect(screen.getByText("2/3 passed")).toBeInTheDocument();
    // A reported cost is shown as an exact amount, with no estimate mark.
    expect(screen.getByText("$0.004")).toBeInTheDocument();
    // The removed list is grouped by filter with the reason of each finding.
    const grounding = within(screen.getByRole("group", { name: "Grounding gate" }));
    expect(grounding.getByText("line 3 is not in the diff")).toBeInTheDocument();
    const scope = within(screen.getByRole("group", { name: "Outside the PR scope" }));
    // A reason with markup is shown as text.
    expect(scope.getByText("<script>x</script>")).toBeInTheDocument();
  });

  it("marks an estimated cost as an estimate (AC-65)", () => {
    renderTrace({ ...WITH_REMOVED, stats: { ...WITH_REMOVED.stats, cost_source: "estimated" } });
    // The cost source is visible: an estimated cost carries the "~" mark.
    expect(screen.getByText("~$0.004")).toBeInTheDocument();
  });

  it("shows 'No findings removed' when the removed list is empty (AC-65)", () => {
    renderTrace({ ...BASE, removed_findings: [] });
    // An empty list is an explicit statement, not a missing section.
    expect(screen.getByText("No findings removed")).toBeInTheDocument();
  });

  it("shows the grounding summary and no removed section for a trace without the list (AC-66)", () => {
    renderTrace({ ...BASE, stats: { ...BASE.stats, grounding: "3/3 passed" } });
    // The grounding summary is still shown.
    expect(screen.getByText("3/3 passed")).toBeInTheDocument();
    // There is no removed section and no "No findings removed" text.
    expect(screen.queryByText("Removed findings")).not.toBeInTheDocument();
    expect(screen.queryByText("No findings removed")).not.toBeInTheDocument();
  });
});
