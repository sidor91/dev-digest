import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import messages from "../../../../../../../messages/en/agents.json";
import { CreateAgentModal } from "./CreateAgentModal";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("loads models for each selected provider and submits the chosen model", async () => {
  const deepSeek = "deepseek/deepseek-v4-flash";
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    switch (new URL(url).pathname) {
      case "/providers/openai/models":
        return Response.json([{ id: "gpt-4.1", provider: "openai" }]);
      case "/providers/anthropic/models":
        return Response.json([]);
      case "/providers/openrouter/models":
        return Response.json([
          { id: "openai/gpt-4.1", provider: "openrouter" },
          { id: deepSeek, provider: "openrouter" },
        ]);
      case "/agents":
        if (init?.method === "POST") return Response.json({ id: "new-agent" }, { status: 201 });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal("fetch", fetch);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider locale="en" messages={{ agents: messages }}>
        <CreateAgentModal onClose={vi.fn()} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );

  const create = screen.getByRole("button", { name: "Create agent" });
  expect(create).toBeDisabled();
  expect(await screen.findByText("gpt-4.1")).toBeVisible();
  expect(create).toBeEnabled();

  const provider = screen.getByRole("combobox");
  fireEvent.change(provider, { target: { value: "anthropic" } });
  expect(create).toBeDisabled();
  expect(screen.queryByText("gpt-4.1")).not.toBeInTheDocument();
  expect(await screen.findByText(/No models loaded.*anthropic/)).toBeVisible();

  fireEvent.change(provider, { target: { value: "openrouter" } });
  fireEvent.click(await screen.findByRole("button", { name: "Search models…" }));
  expect(screen.queryByRole("button", { name: "gpt-4.1" })).not.toBeInTheDocument();
  expect(create).toBeDisabled();
  const search = screen.getByPlaceholderText("Search models…");
  expect(search).toHaveFocus();
  fireEvent.change(search, { target: { value: "deepseek" } });
  expect(screen.queryByRole("button", { name: "openai/gpt-4.1" })).not.toBeInTheDocument();
  fireEvent.keyDown(search, { key: "Enter" });
  expect(screen.getByRole("button", { name: deepSeek })).toHaveFocus();
  expect(create).toBeEnabled();
  fireEvent.click(create);

  await waitFor(() => {
    const request = fetch.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(request?.[1]?.body ?? "null"))).toMatchObject({
      provider: "openrouter",
      model: deepSeek,
    });
  });
});
