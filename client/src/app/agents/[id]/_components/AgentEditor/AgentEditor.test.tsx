import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { Agent } from "@devdigest/shared";
import messages from "../../../../../../messages/en/agents.json";
import { ToastProvider } from "../../../../../lib/toast";

import { AgentEditor } from "./AgentEditor";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const AGENT: Agent = {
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
};

function renderWithIntl(ui: React.ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider locale="en" messages={{ agents: messages }}>
        <ToastProvider>{ui}</ToastProvider>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

describe("A2 Agent Editor (smoke)", () => {
  it("renders the Config tab fields", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json([])),
    );
    renderWithIntl(<AgentEditor agent={AGENT} tab="config" onTab={() => {}} />);
    expect(screen.getByText("Config")).toBeInTheDocument();
    expect(screen.getByText("Configuration")).toBeInTheDocument();
    expect(screen.getByText("Save agent")).toBeInTheDocument();
  });

  it("clears the model when switching providers and saves the newly selected model", async () => {
    const deepSeek = "deepseek/deepseek-v4-flash";
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/providers/openrouter/models")) {
        return Response.json([]);
      }
      if (url.endsWith("/providers/openai/models")) {
        return Response.json([{ id: "gpt-4.1", provider: "openai" }]);
      }
      if (url.endsWith("/agents/ag1") && init?.method === "PUT") {
        return Response.json({ ...AGENT, version: 2 });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetch);
    renderWithIntl(
      <AgentEditor
        agent={{ ...AGENT, provider: "openrouter", model: deepSeek }}
        tab="config"
        onTab={() => {}}
      />,
    );

    await screen.findByText(/No models loaded/);
    const save = screen.getByRole("button", { name: "Save agent" });
    expect(screen.getByText(deepSeek)).toBeVisible();
    expect(save).toBeEnabled();
    fireEvent.change(screen.getByDisplayValue("openrouter"), { target: { value: "openai" } });

    expect(screen.queryByText(deepSeek)).not.toBeInTheDocument();
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByText("Search models…"));
    const openAiModel = await screen.findByRole("button", { name: "gpt-4.1" });
    expect(screen.queryByRole("button", { name: deepSeek })).not.toBeInTheDocument();
    expect(save).toBeDisabled();

    fireEvent.click(openAiModel);
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => {
      const saveRequest = fetch.mock.calls.find(
        ([url, init]) => url.endsWith("/agents/ag1") && init?.method === "PUT",
      );
      expect(JSON.parse(String(saveRequest?.[1]?.body ?? "null"))).toMatchObject({
        provider: "openai",
        model: "gpt-4.1",
      });
    });
  });
});
