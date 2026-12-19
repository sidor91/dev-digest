import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { ReviewRecord } from "@devdigest/shared";
import messages from "../../../../../../../../messages/en/prReview.json";
import { ReviewRunAccordion } from "./ReviewRunAccordion";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const REVIEW: ReviewRecord = {
  id: "r1",
  pr_id: "pr1",
  agent_id: "agent-1",
  run_id: "run-1",
  agent_name: "Security Reviewer",
  kind: "review",
  verdict: null,
  summary: null,
  score: null,
  model: null,
  created_at: "2026-12-01T00:00:00.000Z",
  findings: [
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
      accepted_at: "2026-12-01T00:00:00.000Z",
      dismissed_at: null,
    },
  ],
};

function renderAccordion(review: ReviewRecord) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (new URL(url).pathname !== "/agents") throw new Error(`Unexpected request: ${url}`);
      return Response.json([{ id: "agent-1", name: "Security Reviewer" }]);
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" messages={{ prReview: messages }}>
        <ReviewRunAccordion review={review} prId="pr1" defaultOpen />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

describe("ReviewRunAccordion — Turn into eval case", () => {
  it("builds the case for the agent that produced the review", async () => {
    renderAccordion(REVIEW);
    const evalButton = () => screen.getByRole("button", { name: "Turn into eval case" });
    await waitFor(() => expect(evalButton()).toBeEnabled());
    fireEvent.click(evalButton());
    // EP AC-2: the editor opens for the review's own agent.
    expect(router.push).toHaveBeenCalledWith("/agents/agent-1/evals/new?finding=f1");
  });

  it("disables the action when the review's agent was deleted", () => {
    renderAccordion({ ...REVIEW, agent_id: null });
    // EP AC-7: a review that lost its agent cannot seed a case.
    expect(screen.getByRole("button", { name: "Turn into eval case" })).toHaveAccessibleDescription(
      "The agent that produced this finding was deleted",
    );
  });
});
