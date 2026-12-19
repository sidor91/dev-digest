import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentListItem, PrMeta } from "@devdigest/shared";
import prReview from "../../../../../messages/en/prReview.json";
import runs from "../../../../../messages/en/runs.json";
import { ConfigureRun } from "./ConfigureRun";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("@/lib/repo-context", () => ({
  useActiveRepo: () => ({ repoId: "r1", repos: [], activeRepo: null, setRepoId: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  push.mockReset();
  vi.unstubAllGlobals();
});

function pull(id: string, number: number, title: string): PrMeta {
  return {
    id,
    number,
    title,
    author: "ana",
    branch: "feature",
    base: "main",
    head_sha: "abc",
    additions: 1,
    deletions: 0,
    files_count: 1,
    status: "open",
  };
}

function agent(
  id: string,
  name: string,
  description: string,
  enabled: boolean,
  estimate: AgentListItem["estimate"],
): AgentListItem {
  return {
    id,
    name,
    description,
    provider: "openai",
    model: "gpt-4.1",
    system_prompt: "",
    enabled,
    version: 1,
    strategy: "single-pass",
    ci_fail_on: "critical",
    repo_intel: true,
    enabled_skill_count: 0,
    stats_7d: { runs: 0, accept_rate: null, avg_cost_usd: null },
    estimate,
  };
}

const PULLS = [pull("pr1", 482, "Add rate limiting"), pull("pr2", 483, "Fix retry loop")];
const AGENTS = [
  agent("a1", "Security", "Looks for leaked keys", true, {
    duration_ms: 6_000,
    cost_usd: 0.012,
    runs_used: 4,
  }),
  agent("a2", "Style", "Naming and layout", false, null),
  agent("a3", "Performance", "Hot paths", true, {
    duration_ms: 9_000,
    cost_usd: null,
    runs_used: 2,
  }),
];

interface ApiStub {
  pulls?: PrMeta[];
  agents?: AgentListItem[];
  launch?: () => Response | Promise<Response>;
}

function stubApi({ pulls = PULLS, agents = AGENTS, launch }: ApiStub = {}) {
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.endsWith("/repos/r1/pulls")) return Response.json(pulls);
    if (url.endsWith("/agents")) return Response.json(agents);
    if (url.endsWith("/pulls/pr1/multi-agent-run")) {
      return launch
        ? launch()
        : Response.json({ id: "mr1", pr_id: "pr1", runs: [] }, { status: 201 });
    }
    return Response.json({ error: { message: `unexpected ${url}` } }, { status: 500 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ runs, prReview }}>
      <QueryClientProvider client={client}>
        <ConfigureRun />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

const RUN_BUTTON = /Run multi-agent review/;

async function pickPull(label: RegExp) {
  fireEvent.click(await screen.findByRole("button", { name: /Select a pull request/ }));
  fireEvent.click(await screen.findByRole("button", { name: label }));
}

describe("ConfigureRun", () => {
  it("shows step 1 with the active repository's pull requests and step 2 (AC-36)", async () => {
    const fetch = stubApi();
    renderPage();

    expect(screen.getByRole("heading", { name: "Run a Multi-Agent Review" })).toBeInTheDocument();
    expect(screen.getByText("Pull request")).toBeInTheDocument();
    expect(screen.getByText("Agents to run")).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: /Select a pull request/ }));
    // The picker lists the pull requests of the active repository, in the listed order.
    expect(await screen.findByRole("button", { name: "#482 · Add rate limiting" })).toBeVisible();
    expect(screen.getByRole("button", { name: "#483 · Fix retry loop" })).toBeVisible();
    expect(fetch.mock.calls.some(([url]) => url.endsWith("/repos/r1/pulls"))).toBe(true);
  });

  it("asks for a pull request first and disables the run button until one is picked (AC-37)", async () => {
    stubApi();
    renderPage();

    expect(await screen.findByText("Pick a pull request first")).toBeVisible();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: RUN_BUTTON })).toBeDisabled();
  });

  it("lists every agent as a checkbox card once a pull request is picked (AC-38)", async () => {
    stubApi();
    renderPage();
    await pickPull(/#482/);

    expect(screen.queryByText("Pick a pull request first")).not.toBeInTheDocument();
    const security = await screen.findByRole("checkbox", { name: /Security/ });
    const style = screen.getByRole("checkbox", { name: /Style/ });
    const performance = screen.getByRole("checkbox", { name: /Performance/ });
    // Enabled agents are checked, disabled ones are not.
    expect(security).toBeChecked();
    expect(style).not.toBeChecked();
    expect(performance).toBeChecked();

    // Each card shows its name, description and estimate, or "no estimate".
    const securityCard = within(security.closest("li")!);
    expect(securityCard.getByText("Security")).toBeVisible();
    expect(securityCard.getByText("Looks for leaked keys")).toBeVisible();
    expect(securityCard.getByText(/~6s/)).toBeVisible();
    const styleCard = within(style.closest("li")!);
    expect(styleCard.getByText("disabled")).toBeVisible();
    expect(styleCard.getByText("no estimate")).toBeVisible();
    // A time without a known cost shows the time alone.
    expect(within(performance.closest("li")!).getByText(/~9s/)).toBeVisible();

    // "Select all" checks the enabled agents only; a disabled agent stays selectable by hand.
    fireEvent.click(screen.getByRole("checkbox", { name: /Performance/ }));
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect(screen.getByRole("checkbox", { name: /Security/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Performance/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Style/ })).not.toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: /Style/ }));
    expect(screen.getByRole("checkbox", { name: /Style/ })).toBeChecked();
  });

  it("enables the run button with the count, the estimated time and cost and the word parallel (AC-39)", async () => {
    stubApi();
    renderPage();
    await pickPull(/#482/);
    await screen.findByRole("checkbox", { name: /Security/ });

    expect(screen.getByRole("button", { name: "Run multi-agent review (2)" })).toBeEnabled();
    // Two agents on 4 slots end when the slower one ends; the cost sums the known costs.
    const summary = screen.getByTestId("run-estimate");
    expect(summary).toHaveTextContent("~9s");
    expect(summary).toHaveTextContent("$0.012");
    expect(summary).toHaveTextContent("parallel");

    // Checking the agent without an estimate says how many are left out of the totals.
    fireEvent.click(screen.getByRole("checkbox", { name: /Style/ }));
    expect(screen.getByRole("button", { name: "Run multi-agent review (3)" })).toBeEnabled();
    expect(screen.getByTestId("run-estimate")).toHaveTextContent("1 not included");

    // With nothing checked the run button is disabled again.
    fireEvent.click(screen.getByRole("checkbox", { name: /Security/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Style/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Performance/ }));
    expect(screen.getByRole("button", { name: "Run multi-agent review (0)" })).toBeDisabled();
  });

  it("blocks the run and says why when more than 50 agents are checked", async () => {
    const many = Array.from({ length: 51 }, (_, index) =>
      agent(`m${index}`, `Agent ${index}`, "", true, null),
    );
    const fetch = stubApi({ agents: many });
    renderPage();
    await pickPull(/#482/);
    await screen.findByRole("checkbox", { name: /Agent 0$/ });

    // 51 checked agents is one more than the server accepts: the run button is disabled.
    expect(screen.getByRole("button", { name: "Run multi-agent review (51)" })).toBeDisabled();
    // The page says why, before the user hits a server error.
    expect(screen.getByText("Pick at most 50 agents for one run")).toBeVisible();

    fireEvent.click(screen.getByRole("checkbox", { name: /Agent 0$/ }));
    // At 50 the run is allowed and the message is gone.
    expect(screen.getByRole("button", { name: "Run multi-agent review (50)" })).toBeEnabled();
    expect(screen.queryByText("Pick at most 50 agents for one run")).not.toBeInTheDocument();
    // No launch request was sent while the run was blocked.
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/multi-agent-run"))).toHaveLength(0);
  });

  it("starts the multi-run with the picked pull request and checked agents and opens its results page (AC-40)", async () => {
    const fetch = stubApi();
    renderPage();
    await pickPull(/#482/);
    await screen.findByRole("checkbox", { name: /Security/ });

    fireEvent.click(screen.getByRole("checkbox", { name: /Performance/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Style/ }));
    fireEvent.click(screen.getByRole("button", { name: "Run multi-agent review (2)" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/multi-agent-review/mr1"));
    const launch = fetch.mock.calls.find(([url]) => url.endsWith("/pulls/pr1/multi-agent-run"));
    // Checked agents go in the order of the agent list.
    expect(JSON.parse(String(launch?.[1]?.body))).toEqual({ agent_ids: ["a1", "a2"] });
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/multi-agent-run"))).toHaveLength(1);
  });

  it("keeps the run button disabled and starts no second multi-run while the results page loads", async () => {
    // `router.push` is a no-op here: the App Router transition to the results page is still running.
    const fetch = stubApi();
    renderPage();
    await pickPull(/#482/);
    await screen.findByRole("checkbox", { name: /Security/ });

    fireEvent.click(screen.getByRole("button", { name: "Run multi-agent review (2)" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/multi-agent-review/mr1"));
    const run = screen.getByRole("button", { name: "Run multi-agent review (2)" });
    await waitFor(() => expect(run).toBeDisabled());
    fireEvent.click(run);

    // After the launch succeeded the button stays disabled until the page unmounts.
    expect(run).toBeDisabled();
    // A second click starts no second paid multi-run.
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/multi-agent-run"))).toHaveLength(1);
  });

  it("lets the user retry after a failed launch", async () => {
    let attempts = 0;
    const fetch = stubApi({
      launch: () => {
        attempts += 1;
        return attempts === 1
          ? Response.json(
              { error: { code: "internal_error", message: "Try later" } },
              { status: 500 },
            )
          : Response.json({ id: "mr1", pr_id: "pr1", runs: [] }, { status: 201 });
      },
    });
    renderPage();
    await pickPull(/#482/);
    await screen.findByRole("checkbox", { name: /Security/ });

    fireEvent.click(screen.getByRole("button", { name: "Run multi-agent review (2)" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Run multi-agent review (2)" }));

    // The retry after a failure starts the multi-run and opens its results page.
    await waitFor(() => expect(push).toHaveBeenCalledWith("/multi-agent-review/mr1"));
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/multi-agent-run"))).toHaveLength(2);
  });

  it("shows an empty state with a link to Pull Requests and a disabled run button when there are no pull requests (AC-41)", async () => {
    stubApi({ pulls: [] });
    renderPage();

    expect(await screen.findByText("No pull requests yet")).toBeVisible();
    expect(screen.getByRole("link", { name: "Go to Pull Requests" })).toHaveAttribute(
      "href",
      "/repos/r1/pulls",
    );
    expect(screen.getByRole("button", { name: RUN_BUTTON })).toBeDisabled();
  });

  it("shows an empty state with a link to Agents and a disabled run button when the workspace has no agents (AC-41)", async () => {
    stubApi({ agents: [] });
    renderPage();
    await pickPull(/#482/);

    expect(await screen.findByText("No agents yet")).toBeVisible();
    expect(screen.getByRole("link", { name: "Go to Agents" })).toHaveAttribute("href", "/agents");
    expect(screen.getByRole("button", { name: RUN_BUTTON })).toBeDisabled();
  });
});
