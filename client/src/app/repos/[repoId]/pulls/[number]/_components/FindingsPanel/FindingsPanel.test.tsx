import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { FindingRecord } from "@devdigest/shared";
import messages from "../../../../../../../../messages/en/prReview.json";

vi.mock("../../../../../../../lib/hooks/reviews", () => ({
  useFindingAction: () => ({ mutate: vi.fn(), isPending: false }),
}));

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import { FindingsPanel } from "./FindingsPanel";

/** Stubs `fetch` so `GET /agents` answers with agents of these ids; other requests fail. */
function stubAgents(ids: string[]) {
  const fetchMock = vi.fn(async (url: string) => {
    if (new URL(url).pathname !== "/agents") throw new Error(`Unexpected request: ${url}`);
    return Response.json(ids.map((id) => ({ id, name: id })));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  stubAgents([]);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const FINDINGS: FindingRecord[] = [
  {
    id: "f1",
    severity: "CRITICAL",
    category: "security",
    title: "Hardcoded secret",
    file: "src/config.ts",
    start_line: 11,
    end_line: 11,
    rationale: "A secret is committed.",
    suggestion: null,
    confidence: 0.95,
    kind: "finding",
    trifecta_components: null,
    evidence: null,
    review_id: "r1",
    accepted_at: null,
    dismissed_at: null,
  },
];

function renderWithIntl(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" messages={{ prReview: messages }}>
        {ui}
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

describe("FindingsPanel", () => {
  it("renders the toolbar + a finding card", () => {
    renderWithIntl(<FindingsPanel findings={FINDINGS} prId="pr1" />);
    expect(screen.getByText("Hide low confidence")).toBeInTheDocument();
    expect(screen.getByText("Hardcoded secret")).toBeInTheDocument();
  });

  it("shows the empty state when nothing matches", () => {
    renderWithIntl(<FindingsPanel findings={[]} prId="pr1" />);
    expect(screen.getByText("No findings match")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /0 critical/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /0 warning/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /0 suggestion/i })).toBeInTheDocument();
  });

  it("counts findings after the confidence filter and keeps counts when selecting a severity", () => {
    const baseFinding = FINDINGS[0]!;
    const findings: FindingRecord[] = [
      baseFinding,
      { ...baseFinding, id: "f2", title: "Possible secret", confidence: 0.4 },
      { ...baseFinding, id: "f3", title: "Missing check", severity: "WARNING", confidence: 0.65 },
      { ...baseFinding, id: "f4", title: "Clarify name", severity: "SUGGESTION", confidence: 0.3 },
    ];
    renderWithIntl(<FindingsPanel findings={findings} prId="pr1" />);

    const critical = screen.getByRole("button", { name: /2 critical/i });
    const warning = screen.getByRole("button", { name: /1 warning/i });
    const suggestion = screen.getByRole("button", { name: /1 suggestion/i });
    const hideLow = screen.getByRole("switch");

    fireEvent.click(critical);
    expect(critical).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Hardcoded secret")).toBeInTheDocument();
    expect(screen.getByText("Possible secret")).toBeInTheDocument();
    expect(screen.queryByText("Missing check")).not.toBeInTheDocument();
    expect(warning).toHaveAccessibleName(/1 warning/i);
    expect(suggestion).toHaveAccessibleName(/1 suggestion/i);

    fireEvent.click(hideLow);
    expect(critical).toHaveAccessibleName(/1 critical/i);
    expect(warning).toHaveAccessibleName(/1 warning/i);
    expect(suggestion).toHaveAccessibleName(/0 suggestion/i);
    expect(screen.getByText("Hardcoded secret")).toBeInTheDocument();
    expect(screen.queryByText("Possible secret")).not.toBeInTheDocument();
    expect(screen.queryByText("Missing check")).not.toBeInTheDocument();

    fireEvent.click(warning);
    expect(warning).toHaveAttribute("aria-pressed", "true");
    expect(critical).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("Missing check")).toBeInTheDocument();
    expect(screen.queryByText("Hardcoded secret")).not.toBeInTheDocument();
    expect(critical).toHaveAccessibleName(/1 critical/i);

    fireEvent.click(suggestion);
    expect(screen.getByText("No findings match")).toBeInTheDocument();
    fireEvent.click(suggestion);
    expect(suggestion).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("Hardcoded secret")).toBeInTheDocument();
    expect(screen.getByText("Missing check")).toBeInTheDocument();
    expect(screen.queryByText("Clarify name")).not.toBeInTheDocument();

    fireEvent.click(hideLow);
    expect(critical).toHaveAccessibleName(/2 critical/i);
    expect(suggestion).toHaveAccessibleName(/1 suggestion/i);
    expect(screen.getByText("Possible secret")).toBeInTheDocument();
    expect(screen.getByText("Clarify name")).toBeInTheDocument();
  });
});

describe("FindingsPanel — Turn into eval case", () => {
  const ACCEPTED: FindingRecord = { ...FINDINGS[0]!, accepted_at: "2026-12-01T00:00:00.000Z" };
  const evalButton = () => screen.getByRole("button", { name: "Turn into eval case" });

  it("opens the case editor of the review's agent while that agent exists", async () => {
    stubAgents(["agent-1"]);
    renderWithIntl(<FindingsPanel findings={[ACCEPTED]} prId="pr1" agentId="agent-1" />);
    // The review's agent is in the agent list, so the action opens its case editor (EP AC-2).
    await waitFor(() => expect(evalButton()).toBeEnabled());
    fireEvent.click(evalButton());
    expect(router.push).toHaveBeenCalledWith("/agents/agent-1/evals/new?finding=f1");
  });

  it("disables the action once the agent list shows the review's agent is gone", async () => {
    stubAgents(["agent-2"]);
    renderWithIntl(<FindingsPanel findings={[ACCEPTED]} prId="pr1" agentId="agent-1" />);
    // EP AC-7: the agent list no longer has the review's agent.
    await waitFor(() =>
      expect(evalButton()).toHaveAccessibleDescription(
        "The agent that produced this finding was deleted",
      ),
    );
    expect(evalButton()).toBeDisabled();
  });

  it("disables the action when the review has no agent id", () => {
    renderWithIntl(<FindingsPanel findings={[ACCEPTED]} prId="pr1" agentId={null} />);
    // EP AC-7: a review whose agent was deleted keeps a null agent id.
    expect(evalButton()).toBeDisabled();
    expect(evalButton()).toHaveAccessibleDescription(
      "The agent that produced this finding was deleted",
    );
  });
});
