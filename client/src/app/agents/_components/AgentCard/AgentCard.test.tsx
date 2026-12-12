import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AgentListItem } from "@devdigest/shared";
import messages from "../../../../../messages/en/agents.json";
import { AgentCard } from "./AgentCard";

afterEach(cleanup);

const AGENT: AgentListItem = {
  id: "ag1",
  name: "Security Reviewer",
  description: "Flags secrets and injection",
  provider: "openai",
  model: "gpt-4.1",
  system_prompt: "You are a security reviewer.",
  output_schema: null,
  strategy: "single-pass",
  ci_fail_on: "critical",
  repo_intel: true,
  enabled: true,
  version: 1,
  enabled_skill_count: 3,
  stats_7d: { runs: 142, accept_rate: 0.78, avg_cost_usd: 0.04 },
};

function renderWithIntl(ui: React.ReactElement) {
  const qc = new QueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ agents: messages }}>
        {ui}
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

describe("AgentCard (smoke)", () => {
  it("renders the model, active skill count and seven-day statistics", () => {
    renderWithIntl(<AgentCard ag={AGENT} />);
    expect(screen.getByText("Security Reviewer")).toBeInTheDocument();
    expect(screen.getByText("gpt-4.1")).toBeInTheDocument();
    expect(screen.getByText("3 skills")).toBeInTheDocument();
    expect(screen.getByText("142 runs")).toBeInTheDocument();
    expect(screen.getByText("78% accept")).toBeInTheDocument();
    expect(screen.getByText("$0.04 avg")).toBeInTheDocument();
  });

  it("shows zero skills and runs without inventing decision or cost data", () => {
    renderWithIntl(
      <AgentCard
        ag={{
          ...AGENT,
          enabled_skill_count: 0,
          stats_7d: { runs: 0, accept_rate: null, avg_cost_usd: null },
        }}
      />,
    );
    expect(screen.getByText("0 skills")).toBeInTheDocument();
    expect(screen.getByText("0 runs")).toBeInTheDocument();
    expect(screen.queryByText(/accept|avg/)).not.toBeInTheDocument();
  });

  it("keeps the enable switch separate from opening the agent", () => {
    const open = vi.fn();
    const toggle = vi.fn();
    renderWithIntl(<AgentCard ag={AGENT} active onClick={open} onToggle={toggle} />);
    fireEvent.click(screen.getByRole("switch", { name: "Enable Security Reviewer" }));
    expect(toggle).toHaveBeenCalledWith(false);
    expect(open).not.toHaveBeenCalled();
    const button = screen.getByRole("button", { name: "Security Reviewer" });
    expect(button).toHaveAttribute("aria-current", "true");
    fireEvent.click(button);
    expect(open).toHaveBeenCalledOnce();
  });

  it("falls back to a translated placeholder when description is empty", () => {
    renderWithIntl(<AgentCard ag={{ ...AGENT, description: "" }} />);
    expect(screen.getByText("No description")).toBeInTheDocument();
  });
});
