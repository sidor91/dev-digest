import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentListItem } from "@devdigest/shared";
import messages from "../../../../../../../../messages/en/prReview.json";
import { AgentPicker } from "./AgentPicker";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), prefetch: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  push.mockReset();
  vi.unstubAllGlobals();
});

function agent(
  id: string,
  name: string,
  enabled: boolean,
  estimate: AgentListItem["estimate"],
): AgentListItem {
  return {
    id,
    name,
    description: "",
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

const AGENTS = [
  agent("a1", "Security Reviewer", true, { duration_ms: 6_000, cost_usd: 0.012, runs_used: 4 }),
  agent("a2", "Style Reviewer", false, null),
  agent("a3", "Performance Reviewer", true, { duration_ms: 9_000, cost_usd: null, runs_used: 2 }),
];

interface ApiStub {
  agents?: AgentListItem[];
  launch?: () => Response | Promise<Response>;
}

function stubApi({ agents = AGENTS, launch }: ApiStub = {}) {
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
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

function launchCalls(fetch: ReturnType<typeof stubApi>) {
  return fetch.mock.calls.filter(([url]) => url.endsWith("/multi-agent-run"));
}

function renderPicker(props: { warnMerged?: boolean } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ prReview: messages }}>
      <QueryClientProvider client={client}>
        <AgentPicker prId="pr1" {...props} />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

async function openPicker() {
  fireEvent.click(screen.getByRole("button", { name: /Run Review/ }));
  return screen.findByRole("dialog", { name: "Pick agents to run" });
}

describe("AgentPicker", () => {
  it("opens from a native button that reports its expanded state", async () => {
    stubApi();
    renderPicker();
    const trigger = screen.getByRole("button", { name: /Run Review/ });
    // Keyboard users reach the trigger as a native button that does not submit a form.
    expect(trigger).toHaveAttribute("type", "button");
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    await openPicker();
    // The trigger tells assistive technology that the picker is open.
    expect(trigger).toHaveAttribute("aria-expanded", "true");
  });

  it("lists every agent with its state, estimate, Clear, the run button and Configure agents (AC-29, AC-43)", async () => {
    stubApi();
    renderPicker();
    const dialog = await openPicker();
    await within(dialog).findByRole("checkbox", { name: /Security Reviewer/ });

    // Every agent of the workspace has a checkbox; enabled agents are checked, disabled ones not.
    expect(within(dialog).getByRole("checkbox", { name: /Security Reviewer/ })).toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: /Style Reviewer/ })).not.toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: /Performance Reviewer/ })).toBeChecked();

    const rows = within(dialog).getAllByRole("listitem");
    // Agents keep the order of the agent list.
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Security Reviewer"),
      expect.stringContaining("Style Reviewer"),
      expect.stringContaining("Performance Reviewer"),
    ]);
    // An agent with time and cost shows both as estimates.
    expect(rows[0]).toHaveTextContent("~6s");
    expect(rows[0]).toHaveTextContent("Estimated cost: $0.012");
    // A disabled agent is marked "disabled"; an agent without a run shows "no estimate".
    expect(rows[1]).toHaveTextContent("disabled");
    expect(rows[1]).toHaveTextContent("no estimate");
    // AC-43: an agent with no known cost shows its time without a cost.
    expect(rows[2]).toHaveTextContent("~9s");
    expect(rows[2]).not.toHaveTextContent("$");

    // The picker has Clear, the run button counting the checked agents, and Configure agents.
    expect(within(dialog).getByRole("button", { name: "Clear" })).toBeEnabled();
    expect(
      within(dialog).getByRole("button", { name: "Run multi-agent review (2)" }),
    ).toBeEnabled();
    expect(within(dialog).getByRole("link", { name: "Configure agents…" })).toHaveAttribute(
      "href",
      "/agents",
    );
  });

  it("disables the run button while no agent is checked (AC-30)", async () => {
    stubApi();
    renderPicker();
    const dialog = await openPicker();
    await within(dialog).findByRole("checkbox", { name: /Security Reviewer/ });

    fireEvent.click(within(dialog).getByRole("button", { name: "Clear" }));
    // Clear unchecks every agent.
    for (const box of within(dialog).getAllByRole("checkbox")) expect(box).not.toBeChecked();
    // With nothing checked the run button is disabled.
    expect(
      within(dialog).getByRole("button", { name: "Run multi-agent review (0)" }),
    ).toBeDisabled();

    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Style Reviewer/ }));
    // Checking one agent enables the run button again.
    expect(
      within(dialog).getByRole("button", { name: "Run multi-agent review (1)" }),
    ).toBeEnabled();
  });

  it("blocks the run and says why when more than 50 agents are checked", async () => {
    const many = Array.from({ length: 51 }, (_, index) =>
      agent(`m${index}`, `Agent ${index}`, true, null),
    );
    stubApi({ agents: many });
    renderPicker();
    const dialog = await openPicker();
    await within(dialog).findByRole("checkbox", { name: /Agent 0\b/ });

    // 51 checked agents is one more than the server accepts: the run button is disabled.
    expect(
      within(dialog).getByRole("button", { name: "Run multi-agent review (51)" }),
    ).toBeDisabled();
    // The picker says why, before the user hits a server error.
    expect(within(dialog).getByText("Pick at most 50 agents for one run")).toBeVisible();

    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Agent 0\b/ }));
    // At 50 the run is allowed and the message is gone.
    expect(
      within(dialog).getByRole("button", { name: "Run multi-agent review (50)" }),
    ).toBeEnabled();
    expect(
      within(dialog).queryByText("Pick at most 50 agents for one run"),
    ).not.toBeInTheDocument();
  });

  it("starts a multi-run with the checked agents in listed order and opens its results page (AC-31)", async () => {
    const fetch = stubApi();
    renderPicker();
    const dialog = await openPicker();
    await within(dialog).findByRole("checkbox", { name: /Security Reviewer/ });

    // Check the disabled agent after the others, then uncheck the first one.
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Style Reviewer/ }));
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Security Reviewer/ }));
    const run = within(dialog).getByRole("button", { name: "Run multi-agent review (2)" });
    fireEvent.click(run);
    fireEvent.click(run);

    // The results page of the new multi-run opens.
    await waitFor(() => expect(push).toHaveBeenCalledWith("/multi-agent-review/mr1"));
    // A double click starts one multi-run, not two.
    expect(launchCalls(fetch)).toHaveLength(1);
    // The launch lists the checked agents in the order of the agent list.
    expect(JSON.parse(String(launchCalls(fetch)[0]![1]!.body))).toEqual({
      agent_ids: ["a2", "a3"],
    });
    expect(launchCalls(fetch)[0]![1]!.method).toBe("POST");
  });

  it("keeps the run button busy and starts no second multi-run while the results page loads", async () => {
    // `router.push` is a no-op here: the App Router transition to the results page is still running.
    const fetch = stubApi();
    renderPicker();
    const dialog = await openPicker();
    await within(dialog).findByRole("checkbox", { name: /Security Reviewer/ });

    fireEvent.click(within(dialog).getByRole("button", { name: "Run multi-agent review (2)" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/multi-agent-review/mr1"));
    const run = within(dialog).getByRole("button", { name: "Run multi-agent review (2)" });
    await waitFor(() => expect(run).toBeDisabled());
    fireEvent.click(run);

    // After the launch succeeded the button stays disabled until the page unmounts.
    expect(run).toBeDisabled();
    // A second click starts no second paid multi-run.
    expect(launchCalls(fetch)).toHaveLength(1);
  });

  it("keeps the run button busy after the picker is closed and opened again while the results page loads", async () => {
    // Closing the picker unmounts its panel; the launch state must outlive it.
    const fetch = stubApi();
    renderPicker();
    const dialog = await openPicker();
    await within(dialog).findByRole("checkbox", { name: /Security Reviewer/ });

    fireEvent.click(within(dialog).getByRole("button", { name: "Run multi-agent review (2)" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/multi-agent-review/mr1"));
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    const reopened = await openPicker();
    await within(reopened).findByRole("checkbox", { name: /Security Reviewer/ });
    const run = within(reopened).getByRole("button", { name: "Run multi-agent review (2)" });
    expect(run).toBeDisabled();
    fireEvent.click(run);

    // A second click after reopening starts no second paid multi-run.
    expect(launchCalls(fetch)).toHaveLength(1);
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
    renderPicker();
    const dialog = await openPicker();
    await within(dialog).findByRole("checkbox", { name: /Security Reviewer/ });

    fireEvent.click(within(dialog).getByRole("button", { name: "Run multi-agent review (2)" }));
    await within(dialog).findByRole("alert");
    fireEvent.click(within(dialog).getByRole("button", { name: "Run multi-agent review (2)" }));

    // The retry after a failure starts the multi-run and opens its results page.
    await waitFor(() => expect(push).toHaveBeenCalledWith("/multi-agent-review/mr1"));
    expect(launchCalls(fetch)).toHaveLength(2);
  });

  it("shows why a launch failed and stays on the page", async () => {
    const fetch = stubApi({
      launch: () =>
        Response.json(
          { error: { code: "rate_limited", message: "Too many launches" } },
          { status: 429 },
        ),
    });
    renderPicker();
    const dialog = await openPicker();
    await within(dialog).findByRole("checkbox", { name: /Security Reviewer/ });

    fireEvent.click(within(dialog).getByRole("button", { name: "Run multi-agent review (2)" }));

    // The server's reason is shown in the picker.
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Could not start the review: Too many launches",
    );
    // No results page opens for a launch that failed.
    expect(push).not.toHaveBeenCalled();
    // The run button works again for a retry.
    expect(
      within(dialog).getByRole("button", { name: "Run multi-agent review (2)" }),
    ).toBeEnabled();
    expect(launchCalls(fetch)).toHaveLength(1);
  });

  it("shows the merged warning and still allows the launch (AC-32)", async () => {
    const fetch = stubApi();
    renderPicker({ warnMerged: true });
    const dialog = await openPicker();
    await within(dialog).findByRole("checkbox", { name: /Security Reviewer/ });

    // The existing merged warning is shown in the picker.
    expect(dialog).toHaveTextContent("Already merged — review is informational");
    const run = within(dialog).getByRole("button", { name: "Run multi-agent review (2)" });
    // The launch is still allowed.
    expect(run).toBeEnabled();

    fireEvent.click(run);
    // The launch goes through for a merged pull request.
    await waitFor(() => expect(push).toHaveBeenCalledWith("/multi-agent-review/mr1"));
    expect(launchCalls(fetch)).toHaveLength(1);
  });

  it("shows No agents yet with a link to the Agents page and no run button (AC-34)", async () => {
    stubApi({ agents: [] });
    renderPicker();
    const dialog = await openPicker();

    // An empty workspace says so.
    expect(await within(dialog).findByText("No agents yet")).toBeInTheDocument();
    // A link leads to the Agents page.
    expect(within(dialog).getByRole("link", { name: "Create an agent" })).toHaveAttribute(
      "href",
      "/agents",
    );
    // There is no run button.
    expect(
      within(dialog).queryByRole("button", { name: /Run multi-agent review/ }),
    ).not.toBeInTheDocument();
  });

  it("closes on Escape and returns focus to the trigger", async () => {
    stubApi();
    renderPicker();
    const dialog = await openPicker();

    fireEvent.keyDown(dialog, { key: "Escape" });
    // Escape closes the picker.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // Focus goes back to the trigger.
    expect(screen.getByRole("button", { name: /Run Review/ })).toHaveFocus();
  });
});
