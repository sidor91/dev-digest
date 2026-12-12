import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { PullIntent } from "@devdigest/shared";
import type { PrBrief, PrBriefState } from "@devdigest/shared/contracts/brief";
import blastMessages from "../../../../../../../../messages/en/blast.json";
import briefMessages from "../../../../../../../../messages/en/brief.json";
import prReviewMessages from "../../../../../../../../messages/en/prReview.json";
import { OverviewTab } from "./OverviewTab";

type OverviewProps = Parameters<typeof OverviewTab>[0];

afterEach(cleanup);
const intent: PullIntent = {
  status: "ready",
  intent: "Prevent account abuse",
  summary: "Prevent account abuse",
  in_scope: ["Limit login attempts"],
  out_of_scope: ["Password reset"],
  confidence: "high",
  reason: null,
  sources: [
    {
      id: "pr",
      kind: "pull_request",
      label: "PR description",
      url: null,
      status: "used",
      reason: null,
    },
  ],
  risk_areas: [],
  revision: { head_sha: "abc", base_sha: null },
  generated_at: null,
  provider: "openrouter",
  model: "google/gemini-2.5-flash-lite",
};
describe("PR overview intent", () => {
  it("shows motivation, scope, confidence and sources", () => {
    render(<OverviewTab prBody="Description" intent={intent} />);
    expect(screen.getByText("Prevent account abuse")).toBeInTheDocument();
    expect(screen.getByText("Limit login attempts")).toBeInTheDocument();
    expect(screen.getByText("Password reset")).toBeInTheDocument();
    expect(screen.getByText(/high confidence/i)).toBeInTheDocument();
    expect(screen.getByText("PR description")).toBeInTheDocument();
    expect(screen.queryByText("Risk areas")).not.toBeInTheDocument();
  });
  it("explains incomplete sources and displays confirmed risk areas", () => {
    render(
      <OverviewTab
        prBody={null}
        intent={{
          ...intent,
          status: "incomplete",
          reason: "Specification unavailable",
          risk_areas: ["Migration"],
          sources: [
            ...intent.sources,
            {
              id: "ref-1",
              kind: "repo_file",
              label: "Specification",
              url: null,
              status: "unavailable",
              reason: "Could not read document",
            },
          ],
        }}
      />,
    );
    expect(screen.getByText("Incomplete sources")).toBeInTheDocument();
    expect(screen.getByText("Specification unavailable")).toBeInTheDocument();
    expect(screen.getByText(/could not read document/i)).toBeInTheDocument();
    expect(screen.getByText("Migration")).toBeInTheDocument();
    expect(screen.getByText("Risk level unavailable")).toBeInTheDocument();
  });

  it("shows a labeled chip for each supplied risk level", () => {
    render(
      <OverviewTab
        prBody={null}
        intent={{
          ...intent,
          risk_areas: [
            "Auth surface touched",
            "Database migration files changed",
            "Adds a Redis round-trip",
          ],
          risk_area_details: [
            { label: "Auth surface touched", level: "high" },
            { label: "Database migration files changed", level: "medium" },
            { label: "Adds a Redis round-trip", level: "low" },
          ],
        }}
      />,
    );

    const risks = within(screen.getByRole("list", { name: "Risk areas" })).getAllByRole("listitem");
    expect(risks).toHaveLength(3);
    expect(risks[0]).toHaveTextContent(/high risk.*auth surface touched/i);
    expect(risks[1]).toHaveTextContent(/medium risk.*database migration files changed/i);
    expect(risks[2]).toHaveTextContent(/low risk.*adds a redis round-trip/i);
  });
  it("offers a separate action to generate intent, shows progress, and displays its result", () => {
    const onGenerate = vi.fn();
    const missing: PullIntent = { ...intent, status: "not_generated", intent: null, summary: null };
    const { rerender } = render(
      <OverviewTab prBody={null} intent={missing} onGenerate={onGenerate} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /generate.*intent/i }));
    expect(onGenerate).toHaveBeenCalledTimes(1);

    const log = "Intent model call: google/gemini-2.5-flash-lite · estimated 250 tokens";
    rerender(
      <OverviewTab
        prBody={null}
        generating
        intent={missing}
        onGenerate={onGenerate}
        intentEvents={[{ runId: "intent-request", seq: 1, t: "00.10", kind: "tool", msg: log }]}
      />,
    );
    expect(screen.getByText(/preparing intent/i)).toBeInTheDocument();
    expect(screen.getByText(log)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /intent/i })).toBeDisabled();

    rerender(<OverviewTab prBody={null} intent={intent} onGenerate={onGenerate} />);
    expect(screen.getByText("Prevent account abuse")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /(?:update|refresh) intent/i }));
    expect(onGenerate).toHaveBeenCalledTimes(2);
  });

  it("shows the blocked source when the classifier fails", () => {
    render(
      <OverviewTab
        prBody={null}
        intent={{
          ...intent,
          status: "unavailable",
          intent: null,
          summary: null,
          reason: "Classifier failed",
          sources: [
            {
              id: "ref-1",
              kind: "public_page",
              label: "API specification",
              url: null,
              status: "blocked",
              reason: "Network policy blocked the document",
            },
          ],
        }}
      />,
    );
    expect(screen.getByText("Intent unavailable")).toBeInTheDocument();
    expect(screen.getByText("Classifier failed")).toBeInTheDocument();
    expect(screen.getByRole("listitem")).toHaveTextContent(
      "API specification · blocked · Network policy blocked the document",
    );
  });

  it("places the Blast radius card beside the Intent card", () => {
    const fetch = vi.fn((_url: string) => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetch);
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ blast: blastMessages }}>
        <QueryClientProvider client={query}>
          <OverviewTab
            prBody={null}
            intent={intent}
            blast={{
              prId: "pr-1",
              repoId: "repo-1",
              headSha: "head-sha",
              repoFullName: "acme/api",
            }}
          />
        </QueryClientProvider>
      </NextIntlClientProvider>,
    );
    const blast = screen.getByRole("region", { name: "Blast radius" });
    const pullIntent = screen.getByRole("region", { name: "PR intent" });
    expect(blast.parentElement).toBe(pullIntent.parentElement);
    expect(String(fetch.mock.calls[0]?.[0])).toContain("/pulls/pr-1/blast");
    vi.unstubAllGlobals();
  });

  it("shows the PR Brief block above the Intent and Blast radius cards (AC-1)", async () => {
    const fetch = vi.fn(async (url: string) =>
      url.includes("/brief")
        ? Response.json({ brief: null, out_of_date: false, generating: false })
        : new Promise<Response>(() => {}),
    );
    vi.stubGlobal("fetch", fetch);
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        messages={{ blast: blastMessages, brief: briefMessages, prReview: prReviewMessages }}
      >
        <QueryClientProvider client={query}>
          <OverviewTab
            prBody={null}
            intent={intent}
            brief={{ prId: "pr-1", reviews: [] }}
            blast={{
              prId: "pr-1",
              repoId: "repo-1",
              headSha: "head-sha",
              repoFullName: "acme/api",
            }}
          />
        </QueryClientProvider>
      </NextIntlClientProvider>,
    );
    const block = screen.getByRole("region", { name: briefMessages.pr.title });
    const pullIntent = screen.getByRole("region", { name: "PR intent" });
    const blast = screen.getByRole("region", { name: "Blast radius" });
    expect(
      block.compareDocumentPosition(pullIntent) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(block.compareDocumentPosition(blast) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(block.contains(pullIntent)).toBe(false);
    expect(
      await within(block).findByRole("button", { name: briefMessages.pr.generate }),
    ).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it("keeps the Intent and Blast radius cards while the brief generates (AC-3)", async () => {
    const fetch = vi.fn(async (url: string) =>
      url.includes("/brief")
        ? Response.json({ brief: null, out_of_date: false, generating: true })
        : new Promise<Response>(() => {}),
    );
    vi.stubGlobal("fetch", fetch);
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        messages={{ blast: blastMessages, brief: briefMessages, prReview: prReviewMessages }}
      >
        <QueryClientProvider client={query}>
          <OverviewTab
            prBody={null}
            intent={intent}
            brief={{ prId: "pr-1", reviews: [] }}
            blast={{
              prId: "pr-1",
              repoId: "repo-1",
              headSha: "head-sha",
              repoFullName: "acme/api",
            }}
          />
        </QueryClientProvider>
      </NextIntlClientProvider>,
    );
    const block = screen.getByRole("region", { name: briefMessages.pr.title });
    expect(await within(block).findByRole("status")).toHaveTextContent(briefMessages.pr.generating);
    expect(screen.getByRole("region", { name: "PR intent" })).toHaveTextContent(
      "Prevent account abuse",
    );
    expect(screen.getByRole("region", { name: "Blast radius" })).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});

const storedBrief: PrBrief = {
  summary: "Adds a token bucket rate limiter in front of the public router.",
  risks: {
    risks: [
      {
        kind: "security",
        title: "Limiter keyed by a spoofable header",
        explanation: "The key comes from X-Forwarded-For.",
        severity: "high",
        file_refs: ["src/middleware/ratelimit.ts", "src/api/public/index.ts"],
      },
    ],
  },
  review_focus: [
    { file: "src/config.ts", line: 12, reason: "live key committed in plaintext" },
    { file: "src/middleware/ratelimit.ts", line: 52, reason: "429 branch omits Retry-After" },
  ],
  intent: null,
  blast: null,
  history: { history: [] },
  inputs: { used: [{ input: "diff_stats", cut: false }], missing: [] },
  head_sha: "a1b2c3d4e5f6",
  generated_at: "2026-12-08T10:00:00.000Z",
  model: "gpt-4o-mini",
  tokens_in: 8200,
  tokens_out: 1300,
  cost_usd: 0.014,
};
const CHANGED = ["src/config.ts", "src/middleware/ratelimit.ts"];

function renderWithBrief(
  answer: PrBriefState | "hold",
  props: Partial<OverviewProps> = {},
  onOpenFile = vi.fn(),
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.includes("/brief") && answer !== "hold"
        ? Response.json(answer)
        : new Promise<Response>(() => {}),
    ),
  );
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={{ blast: blastMessages, brief: briefMessages, prReview: prReviewMessages }}
    >
      <QueryClientProvider client={query}>
        <OverviewTab
          prBody={null}
          intent={intent}
          brief={{ prId: "pr-1", reviews: [], changedFiles: CHANGED, onOpenFile }}
          {...props}
        />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
  return onOpenFile;
}
const intentCard = () => screen.getByRole("region", { name: "PR intent" });
const briefBlock = () => screen.getByRole("region", { name: briefMessages.pr.title });
const chipsIntent: PullIntent = {
  ...intent,
  risk_areas: ["Intent chip risk"],
  risk_area_details: [{ label: "Intent chip risk", level: "high" }],
};

describe("PR overview with a PR Brief", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the brief Risk areas in the Intent card in place of the Intent risk chips (AC-36)", async () => {
    renderWithBrief(
      { brief: storedBrief, out_of_date: false, generating: false },
      { intent: chipsIntent },
    );

    expect(
      await within(intentCard()).findByText("Limiter keyed by a spoofable header"),
    ).toBeInTheDocument();
    expect(
      within(intentCard()).getByRole("list", { name: briefMessages.riskAreas.title }),
    ).toHaveTextContent(briefMessages.severity.high);
    expect(within(intentCard()).queryByText("Intent chip risk")).not.toBeInTheDocument();
    expect(
      within(briefBlock()).queryByText("Limiter keyed by a spoofable header"),
    ).not.toBeInTheDocument();
  });

  it("keeps the Intent risk chips while the pull request has no stored brief (AC-36)", async () => {
    renderWithBrief(
      { brief: null, out_of_date: false, generating: false },
      { intent: chipsIntent },
    );

    expect(
      await within(briefBlock()).findByRole("button", { name: briefMessages.pr.generate }),
    ).toBeInTheDocument();
    expect(within(intentCard()).getByText("Intent chip risk")).toBeInTheDocument();
    expect(within(intentCard()).getByRole("list", { name: "Risk areas" })).toHaveTextContent(
      "High risk",
    );
  });

  it.each([
    [
      "not generated",
      { ...intent, status: "not_generated", intent: null, summary: null } as PullIntent,
    ],
    [
      "unavailable",
      {
        ...intent,
        status: "unavailable",
        intent: null,
        summary: null,
        reason: "Classifier failed",
      } as PullIntent,
    ],
  ])(
    "shows the brief Risk areas in the Intent card when Intent is %s (Q5)",
    async (_name, state) => {
      renderWithBrief(
        { brief: storedBrief, out_of_date: false, generating: false },
        { intent: state },
      );

      expect(
        await within(intentCard()).findByText("Limiter keyed by a spoofable header"),
      ).toBeInTheDocument();
    },
  );

  it("shows the noRisks message in the Intent card when the brief has no risk (AC-41)", async () => {
    renderWithBrief(
      { brief: { ...storedBrief, risks: { risks: [] } }, out_of_date: false, generating: false },
      { intent: chipsIntent },
    );

    expect(await within(intentCard()).findByText(briefMessages.noRisks)).toBeInTheDocument();
    expect(within(intentCard()).queryByText("Intent chip risk")).not.toBeInTheDocument();
  });

  it("opens a changed risk file and keeps a blast radius file as plain text (AC-39, AC-40)", async () => {
    const onOpenFile = renderWithBrief({
      brief: storedBrief,
      out_of_date: false,
      generating: false,
    });

    fireEvent.click(
      await within(intentCard()).findByRole("button", {
        name: "Open src/middleware/ratelimit.ts in Files changed",
      }),
    );

    expect(onOpenFile).toHaveBeenCalledWith("src/middleware/ratelimit.ts");
    expect(
      within(intentCard()).getByText("src/api/public/index.ts").closest("button, a"),
    ).toBeNull();
  });

  it("shows Review focus in the PR Brief block and opens the selected file and line (AC-42)", async () => {
    const onOpenFile = renderWithBrief({
      brief: storedBrief,
      out_of_date: false,
      generating: false,
    });

    const focus = await within(briefBlock()).findByRole("list", {
      name: briefMessages.focus.title,
    });
    expect(
      within(focus)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "src/config.ts:12 — live key committed in plaintext",
      "src/middleware/ratelimit.ts:52 — 429 branch omits Retry-After",
    ]);
    fireEvent.click(within(focus).getByRole("button", { name: /^src\/config\.ts:12/ }));
    expect(onOpenFile).toHaveBeenCalledWith("src/config.ts", 12);
  });

  it("shows Risk areas and Review focus skeletons while the brief generates (AC-3)", async () => {
    renderWithBrief(
      { brief: storedBrief, out_of_date: false, generating: true },
      { intent: chipsIntent },
    );

    expect(
      await within(intentCard()).findByRole("group", { name: briefMessages.riskAreas.title }),
    ).toHaveAttribute("aria-busy", "true");
    expect(
      within(briefBlock()).getByRole("group", { name: briefMessages.focus.title }),
    ).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText("Limiter keyed by a spoofable header")).not.toBeInTheDocument();
    expect(screen.queryByText("Intent chip risk")).not.toBeInTheDocument();
    expect(screen.getAllByRole("group", { name: briefMessages.riskAreas.title })).toHaveLength(1);
  });

  it("shows the Risk areas skeleton in the Intent card while this page's generate request waits", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) =>
        init?.method === "POST"
          ? new Promise<Response>(() => {})
          : url.includes("/brief")
            ? Response.json({ brief: null, out_of_date: false, generating: false })
            : new Promise<Response>(() => {}),
      ),
    );
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        messages={{ blast: blastMessages, brief: briefMessages, prReview: prReviewMessages }}
      >
        <QueryClientProvider client={query}>
          <OverviewTab
            prBody={null}
            intent={chipsIntent}
            brief={{ prId: "pr-1", reviews: [], changedFiles: CHANGED }}
          />
        </QueryClientProvider>
      </NextIntlClientProvider>,
    );
    expect(await within(intentCard()).findByText("Intent chip risk")).toBeInTheDocument();

    fireEvent.click(
      await within(briefBlock()).findByRole("button", { name: briefMessages.pr.generate }),
    );

    expect(
      await within(intentCard()).findByRole("group", { name: briefMessages.riskAreas.title }),
    ).toHaveAttribute("aria-busy", "true");
    expect(within(intentCard()).queryByText("Intent chip risk")).not.toBeInTheDocument();
  });
});
