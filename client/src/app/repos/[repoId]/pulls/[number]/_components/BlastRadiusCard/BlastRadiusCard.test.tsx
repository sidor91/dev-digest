import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import messages from "../../../../../../../../messages/en/blast.json";
import { BlastRadiusCard } from "./BlastRadiusCard";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderCard() {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ blast: messages }}>
      <QueryClientProvider client={query}>
        <BlastRadiusCard prId="pr-1" repoId="repo-1" headSha="head-sha" repoFullName="acme/api" />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

it("shows a loading state while the blast request is pending", () => {
  const fetch = vi.fn((_url: string) => new Promise<Response>(() => {}));
  vi.stubGlobal("fetch", fetch);
  renderCard();

  expect(screen.getByRole("region", { name: "Blast radius" })).toBeInTheDocument();
  expect(screen.getByRole("status")).toBeInTheDocument();
  expect(String(fetch.mock.calls[0]?.[0])).toContain("/pulls/pr-1/blast");
});

it("shows the error text when the blast request fails", async () => {
  const fetch = vi.fn(async (_url: string) => Response.json({ error: { code: "unavailable" } }, { status: 500 }));
  vi.stubGlobal("fetch", fetch);
  renderCard();

  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the blast radius.");
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  expect(String(fetch.mock.calls[0]?.[0])).toContain("/pulls/pr-1/blast");
});
