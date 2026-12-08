import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { RunEvent, RunTrace } from "@devdigest/shared";
import messages from "../../../../../../../../messages/en/runs.json"; // apps/web/messages/en/runs.json
import prReview from "../../../../../../../../messages/en/prReview.json";

// Mock the trace hooks so the drawer renders without a query client / SSE.
const SKILL_LOG = "Loaded 1 skill (7 tokens)";
const TRACE: RunTrace = {
  config: {
    agent: "Security",
    version: "1",
    provider: "openai",
    model: "gpt-4.1",
    pr: 482,
    source: "local",
    skills: [{ id: "s1", name: "Coverage", version: 3 }],
  },
  stats: {
    duration_ms: 8200,
    tokens_in: 12000,
    tokens_out: 1500,
    cost_usd: 0.004,
    cost_source: "reported",
    findings: 2,
    grounding: "2/2 passed",
  },
  intent: {
    status: "incomplete",
    cache_hit: false,
    provider: "openrouter",
    model: "openai/gpt-4.1-mini",
    duration_ms: 800,
    tokens_in: 100,
    tokens_out: 20,
    cost_usd: 0.0001,
    cost_source: "reported",
    source_counts: { repo_file: 1 },
    source_failures: { blocked: 1 },
    error: null,
  },
  prompt_assembly: {
    system: "You are a reviewer.",
    skills: "## Skills / rules\n### Coverage",
    skills_tokens: 7,
    memory: null,
    specs: null,
    user: "Review PR #482",
  },
  tool_calls: [{ tool: "review_file", args: "src/config.ts", meta: "single-pass", ms: 1200 }],
  raw_output: '{"verdict":"request_changes"}',
  memory_pulled: [{ pr: 471, text: "rate-limit public endpoints" }],
  specs_read: [],
  log: [
    { t: "00.10", kind: "info", msg: "Starting review with agent Security" },
    { t: "00.20", kind: "info", msg: SKILL_LOG },
    { t: "00.90", kind: "result", msg: "Citation grounding: 2/2 passed" },
  ],
};

let liveEvents: RunEvent[] = [];
let traceLoading = false;

vi.mock("../../../../../../../lib/hooks/trace", () => ({
  useRunTrace: (_runId: string, enabled: boolean) => ({
    data: enabled && !traceLoading ? TRACE : undefined,
    isLoading: enabled && traceLoading,
  }),
}));
vi.mock("../../../../../../../lib/hooks/reviews", () => ({
  useRunEvents: () => ({ events: liveEvents, running: liveEvents.length > 0 }),
}));

import RunTraceDrawer from "./RunTraceDrawer";

afterEach(() => {
  cleanup();
  liveEvents = [];
  traceLoading = false;
});

function IntlWrapper({ children }: { children: React.ReactNode }) {
  return (
    <NextIntlClientProvider locale="en" messages={{ runs: messages, prReview }}>
      <div data-theme="dark">{children}</div>
    </NextIntlClientProvider>
  );
}

function renderWithIntl(ui: React.ReactElement) {
  return render(ui, { wrapper: IntlWrapper });
}

describe("A5 Run Trace drawer (smoke)", () => {
  it("renders the trace tabs and stats", () => {
    renderWithIntl(
      <RunTraceDrawer runId="r1" agentName="Security" prNumber={482} onClose={() => {}} />,
    );
    expect(screen.getByText("Configuration")).toBeInTheDocument();
    expect(screen.getByText("Stats")).toBeInTheDocument();
    expect(screen.getByText("2/2 passed")).toBeInTheDocument();
    expect(screen.getByText("Tool calls")).toBeInTheDocument();
    const cost = screen.getByText("COST").parentElement!;
    expect(cost).toHaveTextContent("$0.004");
    expect(cost.previousElementSibling).toHaveTextContent("TOKENS");
    expect(cost.nextElementSibling).toHaveTextContent("FINDINGS");
  });

  it("shows intent preparation metrics in the trace", () => {
    renderWithIntl(<RunTraceDrawer runId="r1" onClose={() => {}} />);
    expect(screen.getByText("Intent preparation")).toBeInTheDocument();
    expect(screen.getByText("blocked: 1")).toBeInTheDocument();
    expect(screen.getByText("incomplete sources")).toBeInTheDocument();
    expect(screen.getByText("openrouter / openai/gpt-4.1-mini")).toBeInTheDocument();
    expect(screen.getByText("repo file: 1")).toBeInTheDocument();
  });

  it("shows the loaded version and expands the stored Skills block", () => {
    renderWithIntl(
      <RunTraceDrawer runId="r1" agentName="Security" prNumber={482} onClose={() => {}} />,
    );
    expect(screen.getByText("Coverage (v3)")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Prompt assembly" }));
    const skills = screen.getByRole("button", { name: "Skills ~7 added tokens" });
    expect(skills).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(skills);
    expect(skills).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("## Skills / rules ### Coverage")).toBeInTheDocument();
  });

  it("switches to the live log tab", () => {
    renderWithIntl(
      <RunTraceDrawer runId="r1" agentName="Security" prNumber={482} onClose={() => {}} />,
    );
    fireEvent.click(screen.getByText("log"));
    // LiveLogStream renders its filter input
    expect(screen.getByPlaceholderText("Filter log…")).toBeInTheDocument();
    expect(screen.getByText(SKILL_LOG)).toBeInTheDocument();
  });

  it("keeps live log entries visible until the completed trace loads", () => {
    liveEvents = [{ runId: "r1", seq: 1, t: "00.20", kind: "info", msg: SKILL_LOG }];
    traceLoading = true;
    const props = { runId: "r1", agentName: "Security", onClose: () => {} };
    const { rerender } = renderWithIntl(<RunTraceDrawer {...props} running />);
    expect(screen.getByText(SKILL_LOG)).toBeInTheDocument();

    rerender(<RunTraceDrawer {...props} />);
    expect(screen.getByText(SKILL_LOG)).toBeInTheDocument();

    traceLoading = false;
    rerender(<RunTraceDrawer {...props} />);
    expect(screen.getByText(SKILL_LOG)).toBeInTheDocument();
    expect(screen.getByText("Citation grounding: 2/2 passed")).toBeInTheDocument();
  });
});
