import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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

const blastFixture = {
  changed_symbols: [
    { name: "rateLimit", file: "src/rate.ts", kind: "function" },
    { name: "parseToken", file: "src/auth.ts", kind: "function" },
    { name: "unusedHelper", file: "src/util.ts", kind: "function" },
    { name: "formatDate", file: "src/date.ts", kind: "function" },
  ],
  downstream: [
    {
      symbol: "rateLimit",
      callers: [
        { name: "handleLogin", file: "src/routes/login.ts", line: 12 },
        { name: "handlePublic", file: "src/routes/public.ts", line: 8 },
      ],
      endpoints_affected: ["GET /public", "POST /login"],
      crons_affected: ["0 * * * *"],
    },
    {
      symbol: "parseToken",
      callers: [
        { name: "authenticate", file: "src/middleware/auth.ts", line: 30 },
        { name: "handlePublic", file: "src/routes/public.ts", line: 9 },
        { name: "refreshSession", file: "src/session.ts", line: 44 },
      ],
      endpoints_affected: ["GET /public"],
      crons_affected: ["0 * * * *", "*/5 * * * *", "30 2 * * *"],
    },
  ],
  summary: "server summary that the card must not rely on",
  degraded: false,
  link_sha: "indexed-sha",
};

it("shows the symbol, caller, endpoint and cron counts computed from the response", async () => {
  vi.stubGlobal("fetch", vi.fn(async (_url: string) => Response.json(blastFixture)));
  renderCard();

  // DOM contract: a list named "Blast radius counts" with one item per stat,
  // in this order, each item's text being "<count> <blast.stat label>".
  const stats = await screen.findByRole("list", { name: "Blast radius counts" });
  const texts = within(stats)
    .getAllByRole("listitem")
    .map((item) => item.textContent?.replace(/\s+/g, " ").trim());
  // 4 changed symbols; 2 + 3 callers; endpoints and crons deduplicated across rows.
  expect(texts).toEqual(["4 symbols", "5 callers", "2 endpoints", "3 cron/jobs"]);
});

it("renders one toggle row per downstream entry in response order and expands them independently", async () => {
  vi.stubGlobal("fetch", vi.fn(async (_url: string) => Response.json(blastFixture)));
  renderCard();

  // DOM contract: each downstream entry is a <button aria-expanded> whose accessible
  // name contains the symbol name and "<count> callers"; buttons follow response order.
  await screen.findByRole("list", { name: "Blast radius counts" });
  const rows = screen.getAllByRole("button", { expanded: false });
  expect(rows).toHaveLength(2);
  const [first, second] = rows as [HTMLElement, HTMLElement];
  expect(first).toHaveAccessibleName(/rateLimit.*2 callers/);
  expect(second).toHaveAccessibleName(/parseToken.*3 callers/);
  expect(first).toHaveAttribute("aria-expanded", "false");
  expect(second).toHaveAttribute("aria-expanded", "false");

  fireEvent.click(first);
  expect(first).toHaveAttribute("aria-expanded", "true");
  expect(second).toHaveAttribute("aria-expanded", "false");

  fireEvent.click(second);
  fireEvent.click(first);
  expect(first).toHaveAttribute("aria-expanded", "false");
  expect(second).toHaveAttribute("aria-expanded", "true");
});
