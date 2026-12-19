import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent, AgentCiOverview, CiInstallation, CiRun, Repo } from "@devdigest/shared";
import agentsMessages from "../../../../../../../../messages/en/agents.json";
import ciMessages from "../../../../../../../../messages/en/ci.json";
import commonMessages from "../../../../../../../../messages/en/common.json";
import { RepoProvider } from "@/lib/repo-context";
import { ToastProvider } from "@/lib/toast";
import { AgentEditor } from "../../AgentEditor";

vi.mock("next/navigation", () => ({
  usePathname: () => "/agents/ag1",
  useRouter: () => ({ push: vi.fn() }),
}));

const REPO_A = "aaaaaaaa-0000-4000-8000-000000000001";
const REPO_B = "bbbbbbbb-0000-4000-8000-000000000002";

const AGENT: Agent = {
  id: "ag1",
  name: "Security Reviewer",
  description: "Flags secrets and injection",
  provider: "openrouter",
  model: "deepseek/deepseek-v4-flash",
  system_prompt: "You are a security reviewer.",
  output_schema: null,
  strategy: "single-pass",
  ci_fail_on: "critical",
  repo_intel: true,
  enabled: true,
  version: 1,
};

const repo = (id: string, full_name: string): Repo => ({
  id,
  workspace_id: "w1",
  owner: full_name.split("/")[0]!,
  name: full_name.split("/")[1]!,
  full_name,
  default_branch: "main",
  clone_path: null,
  last_polled_at: null,
  created_by: null,
});
const REPOS = [repo(REPO_A, "acme/payments-api"), repo(REPO_B, "acme/billing-worker")];

const NOW = new Date("2026-12-17T12:00:00Z");
const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60_000).toISOString();

function installation(over: Partial<CiInstallation> = {}): CiInstallation {
  return {
    id: "inst1",
    agent_id: "ag1",
    agent_name: "Security Reviewer",
    repo_id: REPO_A,
    repo: "acme/payments-api",
    target_type: "gha",
    state: "active",
    config_version: 3,
    outdated: false,
    ci_fail_on: "critical",
    post_as: "github_review",
    triggers: ["opened", "synchronize"],
    pr_url: "https://github.com/acme/payments-api/pull/12",
    installed_at: minutesAgo(600),
    last_run: {
      verdict: "passed",
      ran_at: minutesAgo(4),
      github_url: "https://github.com/acme/payments-api/actions/runs/1",
    },
    ...over,
  };
}

function run(over: Partial<CiRun> = {}): CiRun {
  return {
    id: "run1",
    ci_installation_id: "inst1",
    repo_id: REPO_A,
    repo: "acme/payments-api",
    pr_number: 42,
    pr_title: "Add refund endpoint",
    pr_url: "https://github.com/acme/payments-api/pull/42",
    commit_sha: "a".repeat(40),
    agent_id: "ag1",
    agent: "Security Reviewer",
    verdict: "passed",
    error_reason: null,
    critical: 0,
    warning: 1,
    suggestion: 2,
    findings_count: 3,
    cost_usd: 0.04,
    duration_s: 61,
    github_url: "https://github.com/acme/payments-api/actions/runs/1",
    github_run_id: "1",
    ran_at: minutesAgo(4),
    ...over,
  };
}

function overviewOf(over: Partial<AgentCiOverview> = {}): AgentCiOverview {
  return {
    eligible: true,
    reason: null,
    ci_fail_on: "critical",
    installations: [],
    runs: [],
    ...over,
  };
}

interface Api {
  /** Paths of the POST requests, in order. */
  posts: string[];
  /** Bodies of the agent update requests. */
  updates: Record<string, unknown>[];
}

/** Stubs the API boundary the CI tab reads and writes. */
function stubApi({
  overview = overviewOf(),
  collect = () => Response.json({ collected: 0, errors: [] }),
}: {
  overview?: AgentCiOverview | (() => Response | Promise<Response>);
  collect?: () => Response | Promise<Response>;
} = {}): Api {
  const posts: string[] = [];
  const updates: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const method = init?.method ?? "GET";
      if (method === "POST") posts.push(url.pathname);
      if (url.pathname === "/repos") return Response.json(REPOS);
      if (url.pathname === "/agents/ag1/ci" && method === "GET") {
        return typeof overview === "function" ? overview() : Response.json(overview);
      }
      if (url.pathname === "/agents/ag1/ci/collect" && method === "POST") return collect();
      if (url.pathname === "/agents/ag1" && method === "PUT") {
        const patch = JSON.parse(String(init?.body)) as Record<string, unknown>;
        updates.push(patch);
        return Response.json({ ...AGENT, ...patch, version: 2 });
      }
      return Response.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
    }),
  );
  return { posts, updates };
}

function renderTab(agent: Agent = AGENT, tab = "ci") {
  const onTab = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      now={NOW}
      messages={{ agents: agentsMessages, ci: ciMessages, common: commonMessages }}
    >
      <QueryClientProvider client={client}>
        <RepoProvider>
          <ToastProvider>
            <AgentEditor agent={agent} tab={tab} onTab={onTab} />
          </ToastProvider>
        </RepoProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
  return { onTab, container };
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("CI tab on the agent page", () => {
  it("adds a CI tab to the editor tab bar that selects the CI tab (AC-51)", async () => {
    stubApi();
    const { onTab } = renderTab(AGENT, "config");

    fireEvent.click(screen.getByRole("button", { name: "CI" }));

    expect(onTab).toHaveBeenCalledWith("ci");
  });

  it('shows "Not deployed to CI yet" and the "Add to CI" action while nothing is installed (AC-1, AC-57)', async () => {
    stubApi({ overview: overviewOf({ installations: [] }) });
    renderTab();

    expect(await screen.findByText("Not deployed to CI yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add to CI" })).toBeEnabled();
    expect(screen.queryByText(/Active in/)).not.toBeInTheDocument();
  });

  it("collects this agent's CI results once when the tab opens (AC-35)", async () => {
    const api = stubApi();
    renderTab();

    await waitFor(() => expect(api.posts).toEqual(["/agents/ag1/ci/collect"]));
    await screen.findByText("Not deployed to CI yet");
    expect(api.posts).toEqual(["/agents/ag1/ci/collect"]);
  });

  it('disables "Add to CI" and says why for an agent that is not on OpenRouter (AC-2)', async () => {
    stubApi();
    renderTab({ ...AGENT, provider: "openai" });

    const add = await screen.findByRole("button", { name: "Add to CI" });
    expect(add).toBeDisabled();
    expect(
      screen.getByText(
        "CI runs only OpenRouter agents. Switch this agent's provider to OpenRouter to export it.",
      ),
    ).toBeInTheDocument();
  });

  it('opens the Export wizard for this agent from "Add to CI" and closes it again (AC-1)', async () => {
    stubApi();
    renderTab();

    fireEvent.click(await screen.findByRole("button", { name: "Add to CI" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Export to CI")).toBeInTheDocument();
    expect(
      within(dialog).getByText("Run Security Reviewer automatically on pull requests"),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: /close/i }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it('shows "Active in N repos" for the installations that have a collected run (AC-52)', async () => {
    stubApi({
      overview: overviewOf({
        installations: [
          installation(),
          installation({ id: "inst2", repo_id: REPO_B, repo: "acme/billing-worker" }),
          installation({ id: "inst3", repo: "acme/pending", state: "pending", last_run: null }),
        ],
      }),
    });
    renderTab();

    expect(await screen.findByText("Active in 2 repos")).toBeInTheDocument();
  });

  it("does not count a pending installation that already has a running install-PR run (AC-52)", async () => {
    stubApi({
      overview: overviewOf({
        installations: [
          installation(),
          installation({
            id: "inst2",
            repo_id: REPO_B,
            repo: "acme/billing-worker",
            state: "pending",
            last_run: {
              verdict: "running",
              ran_at: minutesAgo(1),
              github_url: "https://github.com/acme/billing-worker/actions/runs/2",
            },
          }),
        ],
      }),
    });
    renderTab();

    expect(await screen.findByText("Active in 1 repo")).toBeInTheDocument();
  });

  it("uses the singular for one active repository (AC-52)", async () => {
    stubApi({ overview: overviewOf({ installations: [installation()] }) });
    renderTab();

    expect(await screen.findByText("Active in 1 repo")).toBeInTheDocument();
  });

  it("lists an installation with its repository, target, state, last run, version and install PR (AC-53)", async () => {
    stubApi({ overview: overviewOf({ installations: [installation()] }) });
    renderTab();

    const row = await screen.findByRole("listitem", { name: "acme/payments-api" });
    expect(within(row).getByText("acme/payments-api")).toBeInTheDocument();
    expect(within(row).getByText("GitHub Actions")).toBeInTheDocument();
    expect(within(row).getByText("Active")).toBeInTheDocument();
    expect(within(row).getByText("Passed")).toBeInTheDocument();
    expect(within(row).getByText("4 minutes ago")).toBeInTheDocument();
    expect(within(row).getByText("v3")).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "Install pull request" })).toHaveAttribute(
      "href",
      "https://github.com/acme/payments-api/pull/12",
    );
  });

  it("shows a pending installation without a run as pending, with no verdict (AC-53)", async () => {
    stubApi({
      overview: overviewOf({
        installations: [installation({ state: "pending", last_run: null, pr_url: null })],
      }),
    });
    renderTab();

    const row = await screen.findByRole("listitem", { name: "acme/payments-api" });
    expect(within(row).getByText("Pending")).toBeInTheDocument();
    expect(within(row).getByText("No runs yet")).toBeInTheDocument();
    expect(within(row).queryByRole("link")).not.toBeInTheDocument();
  });

  it("shows hostile values as plain text and links only to GitHub (AC-59)", async () => {
    const hostile = "<img src=x onerror=alert(1)>/repo";
    stubApi({
      overview: overviewOf({
        installations: [
          installation({ repo: hostile, pr_url: "javascript:alert(1)" }),
          installation({ id: "inst2", repo: "acme/other", pr_url: "https://evil.example/pull/1" }),
        ],
      }),
    });
    const { container } = renderTab();

    await screen.findByText(hostile);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it('marks an outdated installation and opens the wizard for its repository from "Update CI config" (AC-54)', async () => {
    stubApi({
      overview: overviewOf({
        installations: [
          installation(),
          installation({
            id: "inst2",
            repo_id: REPO_B,
            repo: "acme/billing-worker",
            outdated: true,
          }),
        ],
      }),
    });
    renderTab();

    const current = await screen.findByRole("listitem", { name: "acme/payments-api" });
    expect(within(current).queryByText("Outdated")).not.toBeInTheDocument();
    expect(
      within(current).queryByRole("button", { name: "Update CI config" }),
    ).not.toBeInTheDocument();

    const outdated = screen.getByRole("listitem", { name: "acme/billing-worker" });
    expect(within(outdated).getByText("Outdated")).toBeInTheDocument();
    fireEvent.click(within(outdated).getByRole("button", { name: "Update CI config" }));

    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(within(dialog).getByLabelText("Target repository")).toHaveValue(REPO_B),
    );
  });

  it('disables "Update CI config" and "Add repository" for an agent that is not on OpenRouter (AC-2)', async () => {
    stubApi({
      overview: overviewOf({ installations: [installation({ outdated: true })] }),
    });
    renderTab({ ...AGENT, provider: "openai" });

    const row = await screen.findByRole("listitem", { name: "acme/payments-api" });
    const update = within(row).getByRole("button", { name: "Update CI config" });
    expect(update).toBeDisabled();
    expect(update).toHaveAccessibleDescription(
      "CI runs only OpenRouter agents. Switch this agent's provider to OpenRouter to export it.",
    );
    expect(screen.getByRole("button", { name: "Add repository" })).toBeDisabled();
  });

  it('opens the wizard from "Add repository" below the installations', async () => {
    stubApi({ overview: overviewOf({ installations: [installation()] }) });
    renderTab();

    fireEvent.click(await screen.findByRole("button", { name: "Add repository" }));

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it('shows no "Add repository" row while nothing is installed', async () => {
    stubApi();
    renderTab();

    await screen.findByText("Not deployed to CI yet");
    expect(screen.queryByRole("button", { name: "Add repository" })).not.toBeInTheDocument();
  });

  it('shows the "Fail CI on" control with the agent\'s value and when a change applies (AC-55)', async () => {
    stubApi();
    renderTab({ ...AGENT, ci_fail_on: "warning" });

    const control = await screen.findByRole("group", { name: "Fail CI on" });
    const select = within(control).getByRole("combobox");
    expect(select).toHaveValue("warning");
    expect(
      within(control)
        .getAllByRole("option")
        .map((o) => o.getAttribute("value")),
    ).toEqual(["never", "critical", "warning", "any"]);
    expect(control).toHaveTextContent(
      /applies to a repository after its .Update CI config. pull request is merged/,
    );
  });

  it('saves a new "Fail CI on" value as the agent\'s ci_fail_on and nothing else (AC-55)', async () => {
    const api = stubApi();
    renderTab();

    const control = await screen.findByRole("group", { name: "Fail CI on" });
    fireEvent.change(within(control).getByRole("combobox"), { target: { value: "any" } });

    await waitFor(() => expect(api.updates).toEqual([{ ci_fail_on: "any" }]));
  });

  it("lists the newest runs with verdict, repository, pull request number and time, and links to CI Runs (AC-56)", async () => {
    stubApi({
      overview: overviewOf({
        installations: [installation()],
        runs: [
          run({ id: "old", pr_number: 7, ran_at: minutesAgo(120), verdict: "blocked" }),
          run({ id: "new", pr_number: 42, ran_at: minutesAgo(4) }),
          run({
            id: "other",
            repo: "acme/billing-worker",
            pr_number: 9,
            pr_url: "https://github.com/acme/billing-worker/pull/9",
            ran_at: minutesAgo(30),
            verdict: "error",
          }),
        ],
      }),
    });
    renderTab();

    const section = await screen.findByRole("region", { name: "Recent CI runs" });
    const rows = within(section).getAllByRole("listitem");
    expect(rows.map((row) => within(row).getByText(/^#\d+$/).textContent)).toEqual([
      "#42",
      "#9",
      "#7",
    ]);
    expect(within(rows[0]!).getByText("Passed")).toBeInTheDocument();
    expect(within(rows[0]!).getByText("acme/payments-api")).toBeInTheDocument();
    expect(within(rows[0]!).getByText("4 minutes ago")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("Error")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("acme/billing-worker")).toBeInTheDocument();
    expect(within(rows[2]!).getByText("Blocked")).toBeInTheDocument();
    expect(within(rows[2]!).getByText("2 hours ago")).toBeInTheDocument();
    expect(within(section).getByRole("link", { name: "View all CI runs" })).toHaveAttribute(
      "href",
      "/ci-runs",
    );
  });

  it("shows no list of runs while none was collected", async () => {
    stubApi({ overview: overviewOf({ installations: [installation()], runs: [] }) });
    renderTab();

    await screen.findByRole("listitem", { name: "acme/payments-api" });
    expect(screen.queryByRole("region", { name: "Recent CI runs" })).not.toBeInTheDocument();
  });

  it("shows a pull request title or number as text and links it only to GitHub (AC-59)", async () => {
    stubApi({
      overview: overviewOf({
        installations: [installation()],
        runs: [
          run({ id: "a", pr_number: 1, pr_url: "javascript:alert(1)", repo: "<b>x</b>/y" }),
          run({ id: "b", pr_number: 2, pr_url: "https://github.com/acme/payments-api/pull/2" }),
        ],
      }),
    });
    const { container } = renderTab();

    const section = await screen.findByRole("region", { name: "Recent CI runs" });
    expect(within(section).getByText("<b>x</b>/y")).toBeInTheDocument();
    expect(container.querySelector("b")).toBeNull();
    const links = within(section).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "https://github.com/acme/payments-api/pull/2",
      "/ci-runs",
    ]);
  });

  it("names each repository whose collection failed and keeps the overview visible (AC-45)", async () => {
    stubApi({
      overview: overviewOf({ installations: [installation()] }),
      collect: () =>
        Response.json({
          collected: 0,
          errors: [{ repo: "acme/payments-api", reason: "GitHub token is missing" }],
        }),
    });
    renderTab();

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("acme/payments-api")).toBeInTheDocument();
    expect(within(alert).getByText("GitHub token is missing")).toBeInTheDocument();
    expect(screen.getByRole("listitem", { name: "acme/payments-api" })).toBeInTheDocument();
  });

  it("shows no collection error when every repository was collected", async () => {
    stubApi({ overview: overviewOf({ installations: [installation()] }) });
    renderTab();

    await screen.findByRole("listitem", { name: "acme/payments-api" });
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it('says the overview could not be loaded, keeps "Add to CI", and reads it again on retry', async () => {
    let failing = true;
    stubApi({
      overview: () =>
        failing
          ? Response.json({ error: { code: "internal_error", message: "boom" } }, { status: 500 })
          : Response.json(overviewOf({ installations: [installation()] })),
    });
    renderTab();

    expect(await screen.findByText("Could not load the CI deployment.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add to CI" })).toBeEnabled();
    expect(screen.queryByText("Not deployed to CI yet")).not.toBeInTheDocument();

    failing = false;
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(await screen.findByRole("listitem", { name: "acme/payments-api" })).toBeInTheDocument();
  });
});
