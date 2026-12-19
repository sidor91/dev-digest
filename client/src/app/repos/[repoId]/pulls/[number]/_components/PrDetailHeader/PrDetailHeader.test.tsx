import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrDetail } from "@/lib/types";
import messages from "../../../../../../../../messages/en/prReview.json";
import { PrDetailHeader } from "./PrDetailHeader";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PR: PrDetail = {
  id: "pr1",
  number: 7,
  title: "Add rate limiting",
  author: "dev",
  branch: "feat/limit",
  base: "main",
  head_sha: "abc",
  additions: 3,
  deletions: 1,
  files_count: 1,
  status: "open",
  files: [],
  commits: [],
};

function stubApi(latest: () => Response) {
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith("/pulls/pr1/multi-agent-runs/latest")) return latest();
    if (url.endsWith("/agents")) return Response.json([]);
    return Response.json({ error: { message: `unexpected ${url}` } }, { status: 500 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function renderHeader() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ prReview: messages }}>
      <QueryClientProvider client={client}>
        <PrDetailHeader pr={PR} prId="pr1" tab="overview" findingsCount={0} onSetTab={vi.fn()} />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

describe("PrDetailHeader", () => {
  it("links to the results page of the pull request's latest multi-run (AC-33)", async () => {
    stubApi(() => Response.json({ id: "mr9" }));
    renderHeader();

    // The link opens the latest multi-run's results page.
    expect(await screen.findByRole("link", { name: /Latest multi-agent review/ })).toHaveAttribute(
      "href",
      "/multi-agent-review/mr9",
    );
  });

  it("shows no latest link when the pull request has no multi-run", async () => {
    const fetch = stubApi(() =>
      Response.json({ error: { code: "not_found", message: "No multi-run" } }, { status: 404 }),
    );
    renderHeader();

    // The latest multi-run was asked for and the server answered 404.
    await waitFor(() =>
      expect(fetch.mock.calls.some(([url]) => url.endsWith("/multi-agent-runs/latest"))).toBe(true),
    );
    // Without a multi-run there is nothing to link to.
    expect(
      screen.queryByRole("link", { name: /Latest multi-agent review/ }),
    ).not.toBeInTheDocument();
  });

  it("shows the agent picker trigger", () => {
    stubApi(() => Response.json({ id: "mr9" }));
    renderHeader();

    // Run Review opens the agent picker.
    expect(screen.getByRole("button", { name: /Run Review/ })).toHaveAttribute(
      "aria-haspopup",
      "dialog",
    );
  });
});
