import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CiCollectResult, CiRun } from "@devdigest/shared";
import ciMessages from "../../../../../messages/en/ci.json";
import commonMessages from "../../../../../messages/en/common.json";
import shellMessages from "../../../../../messages/en/shell.json";
import { RepoProvider } from "@/lib/repo-context";
import { CiRunsPage } from "./CiRunsPage";

vi.mock("next/navigation", () => ({
  usePathname: () => "/ci-runs",
  useRouter: () => ({ push: vi.fn() }),
}));

const run = (over: Partial<CiRun> = {}): CiRun => ({
  id: "r1",
  ci_installation_id: "i1",
  repo_id: "repo-1",
  repo: "acme/payments",
  pr_number: 7,
  pr_title: "Fix the thing",
  pr_url: "https://github.com/acme/payments/pull/7",
  commit_sha: "a".repeat(40),
  agent_id: "a1",
  agent: "Security Reviewer",
  verdict: "passed",
  error_reason: null,
  critical: 0,
  warning: 0,
  suggestion: 0,
  findings_count: 0,
  cost_usd: 0.04,
  duration_s: 38,
  github_url: "https://github.com/acme/payments/actions/runs/1",
  github_run_id: "1",
  ran_at: "2026-12-17T10:00:00.000Z",
  ...over,
});

const collected: CiCollectResult = { collected: 0, errors: [] };

interface Api {
  posts: string[];
  /** Resolve the pending collect request (only when `holdCollect` is set). */
  finishCollect: (result?: CiCollectResult) => void;
}

/** Stubs the API boundary: the runs list, the collect POST and an empty repository list. */
function stubApi({
  runs = [] as CiRun[] | (() => CiRun[]),
  collect = collected,
  holdCollect = false,
}: {
  runs?: CiRun[] | (() => CiRun[]);
  collect?: CiCollectResult;
  holdCollect?: boolean;
} = {}): Api {
  const posts: string[] = [];
  let release: (r: CiCollectResult) => void = () => {};
  const held = new Promise<CiCollectResult>((resolve) => (release = resolve));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname === "/repos") return Response.json([]);
      if (url.pathname === "/ci/runs" && !init?.method)
        return Response.json(typeof runs === "function" ? runs() : runs);
      if (url.pathname === "/ci/runs/collect" && init?.method === "POST") {
        posts.push(url.pathname);
        return Response.json(holdCollect ? await held : collect);
      }
      return Response.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
    }),
  );
  return { posts, finishCollect: (r = collected) => release(r) };
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={{ ci: ciMessages, shell: shellMessages, common: commonMessages }}
    >
      <QueryClientProvider client={client}>
        <RepoProvider>
          <CiRunsPage />
        </RepoProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("shows the title, the subtitle and the breadcrumb of the CI Runs page", async () => {
  stubApi();
  renderPage();

  expect(await screen.findByRole("heading", { level: 1, name: "CI Runs" })).toBeInTheDocument();
  expect(screen.getByText("Agent reviews executed inside CI · not local runs")).toBeInTheDocument();
});

it('shows "No CI runs yet" with a link to the Agents page when nothing was collected (AC-48)', async () => {
  stubApi({ runs: [] });
  renderPage();

  expect(await screen.findByText("No CI runs yet")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Set up CI for an agent" })).toHaveAttribute(
    "href",
    "/agents",
  );
});

it("collects results from GitHub once when the page opens, and again on Refresh (AC-35, AC-49)", async () => {
  const api = stubApi({ runs: [run()] });
  renderPage();

  await screen.findByText("Fix the thing");
  await waitFor(() => expect(api.posts).toHaveLength(1));

  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(api.posts).toHaveLength(2));
});

it("keeps the listed runs visible and shows the collection on the Refresh button while it runs (AC-49)", async () => {
  const api = stubApi({ runs: [run()], holdCollect: true });
  renderPage();

  expect(await screen.findByText("Fix the thing")).toBeInTheDocument();
  const refreshing = await screen.findByRole("button", { name: "Refreshing…" });
  expect(refreshing).toBeDisabled();
  expect(screen.getByText("Fix the thing")).toBeInTheDocument();

  api.finishCollect();
  expect(await screen.findByRole("button", { name: "Refresh" })).toBeEnabled();
});

it("lists the runs newest first with the columns of AC-47", async () => {
  stubApi({
    runs: [
      run({ id: "old", pr_title: "Older PR", pr_number: 5, ran_at: "2026-12-16T09:00:00.000Z" }),
      run({
        id: "new",
        pr_title: "Newer PR",
        pr_number: 9,
        pr_url: "https://github.com/acme/payments/pull/9",
        ran_at: "2026-12-17T11:30:00.000Z",
        verdict: "blocked",
        critical: 2,
        warning: 0,
        suggestion: 1,
        cost_usd: 0.12,
        duration_s: 125,
        github_url: "https://github.com/acme/payments/actions/runs/42",
      }),
    ],
  });
  renderPage();

  await screen.findByText("Newer PR");
  const rows = screen.getAllByRole("row").slice(1);
  expect(rows).toHaveLength(2);
  const first = within(rows[0]!);
  expect(rows[0]).toHaveTextContent("Newer PR");
  expect(rows[1]).toHaveTextContent("Older PR");
  expect(first.getByText("acme/payments")).toBeInTheDocument();
  expect(first.getByRole("link", { name: "#9" })).toHaveAttribute(
    "href",
    "https://github.com/acme/payments/pull/9",
  );
  expect(first.getByText("Security Reviewer")).toBeInTheDocument();
  expect(first.getByText("Blocked")).toBeInTheDocument();
  expect(first.getByLabelText("2 critical")).toBeInTheDocument();
  expect(first.getByLabelText("1 suggestion")).toBeInTheDocument();
  expect(first.queryByLabelText(/warning/)).not.toBeInTheDocument();
  expect(first.getByText("$0.12")).toBeInTheDocument();
  expect(first.getByText("2m 5s")).toBeInTheDocument();
  expect(first.getByRole("link", { name: "View run" })).toHaveAttribute(
    "href",
    "https://github.com/acme/payments/actions/runs/42",
  );
});

it("shows the reason under an error run and no counts (AC-50)", async () => {
  stubApi({
    runs: [
      run({
        verdict: "error",
        error_reason: "Artifact missing",
        critical: null,
        warning: null,
        suggestion: null,
        cost_usd: null,
        duration_s: null,
      }),
    ],
  });
  renderPage();

  expect(await screen.findByText("Error")).toBeInTheDocument();
  expect(screen.getByText("Artifact missing")).toBeInTheDocument();
});

it("shows each repository that could not be collected with its reason (AC-45)", async () => {
  stubApi({
    runs: [run()],
    collect: {
      collected: 1,
      errors: [
        { repo: "acme/payments", reason: "GitHub token is not configured" },
        { repo: "acme/web", reason: "no access to Actions" },
      ],
    },
  });
  renderPage();

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Some repositories could not be collected");
  expect(within(alert).getByText("acme/payments")).toBeInTheDocument();
  expect(within(alert).getByText("GitHub token is not configured")).toBeInTheDocument();
  expect(within(alert).getByText("acme/web")).toBeInTheDocument();
  expect(within(alert).getByText("no access to Actions")).toBeInTheDocument();
  // the list stays visible next to the errors
  expect(screen.getByText("Fix the thing")).toBeInTheDocument();
});

it("renders a hostile PR title, repository and reason as text and links only to GitHub (AC-59)", async () => {
  const hostile = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>';
  stubApi({
    runs: [
      run({
        pr_title: hostile,
        pr_url: "javascript:window.__pwned=3",
        github_url: "https://evil.example/actions/runs/1",
        repo: hostile,
        agent: hostile,
        verdict: "error",
        error_reason: hostile,
      }),
    ],
  });
  const { container } = renderPage();

  await screen.findAllByText(hostile);
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector("script")).toBeNull();
  expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  const hrefs = screen.queryAllByRole("link").map((a) => a.getAttribute("href"));
  expect(hrefs.some((h) => h?.startsWith("javascript:"))).toBe(false);
  expect(hrefs.some((h) => h?.includes("evil.example"))).toBe(false);
  // the PR number stays as plain text when its URL is not a github.com link
  expect(screen.getByText("#7")).toBeInTheDocument();
});

it("shows the full value in the title attribute of a long repository name (edge case)", async () => {
  const longRepo = `acme/${"very-long-repository-name-".repeat(6)}`;
  stubApi({ runs: [run({ repo: longRepo })] });
  renderPage();

  const cell = await screen.findByText(longRepo);
  expect(cell).toHaveAttribute("title", longRepo);
});

it("shows an error with a retry when the runs list cannot be read", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === "/repos") return Response.json([]);
      if (url.pathname === "/ci/runs/collect") return Response.json(collected);
      return Response.json({ error: { code: "internal_error", message: "boom" } }, { status: 500 });
    }),
  );
  renderPage();

  expect(await screen.findByText("Could not load the CI runs.")).toBeInTheDocument();
});
