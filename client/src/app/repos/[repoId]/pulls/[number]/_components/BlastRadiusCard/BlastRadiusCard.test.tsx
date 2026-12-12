import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import messages from "../../../../../../../../messages/en/blast.json";
import { BlastRadiusCard } from "./BlastRadiusCard";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderCard(repoFullName: string | null = "acme/api") {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ blast: messages }}>
      <QueryClientProvider client={query}>
        <BlastRadiusCard
          prId="pr-1"
          repoId="repo-1"
          headSha="head-sha"
          repoFullName={repoFullName}
        />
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
  const fetch = vi.fn(async (_url: string) =>
    Response.json({ error: { code: "unavailable" } }, { status: 500 }),
  );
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
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string) => Response.json(blastFixture)),
  );
  renderCard();

  // DOM contract: a list named "Blast radius counts" with one item per stat,
  // in this order, each item's text being "<count> <blast.stat label>".
  const stats = await screen.findByRole("list", { name: "Blast radius counts" });
  const texts = within(stats)
    .getAllByRole("listitem")
    .map((item) => item.textContent?.replace(/\s+/g, " ").trim());
  // 4 changed symbols; 2 + 3 callers; endpoints and crons deduplicated across rows.
  expect(texts).toEqual(["4 symbols", "5 callers", "2 endpoints", "3 crons"]);
});

function headerTexts(stats: HTMLElement) {
  return within(stats)
    .getAllByRole("listitem")
    .map((item) => item.textContent?.replace(/\s+/g, " ").trim());
}

it("uses the singular label in the header when each count is exactly one", async () => {
  const single = {
    changed_symbols: [{ name: "rateLimit", file: "src/rate.ts", kind: "function" }],
    downstream: [
      {
        symbol: "rateLimit",
        callers: [{ name: "handleLogin", file: "src/routes/login.ts", line: 12 }],
        endpoints_affected: ["POST /login"],
        crons_affected: ["0 * * * *"],
      },
    ],
    summary: "server summary that the card must not rely on",
    degraded: false,
    link_sha: "indexed-sha",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string) => Response.json(single)),
  );
  renderCard();

  const stats = await screen.findByRole("list", { name: "Blast radius counts" });
  expect(headerTexts(stats)).toEqual(["1 symbol", "1 caller", "1 endpoint", "1 cron"]);
});

it("renders one toggle row per downstream entry in response order and expands them independently", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string) => Response.json(blastFixture)),
  );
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

// DOM contract: inside an expanded row each caller is one <li> holding a link whose accessible
// name is exactly "<file>:<line>" and the enclosing symbol name as text in the same <li>.
function expectCallerLinks(sha: string) {
  const [first] = screen.getAllByRole("button", { expanded: false }) as [
    HTMLElement,
    ...HTMLElement[],
  ];
  fireEvent.click(first);

  const expected = [
    {
      name: "src/routes/login.ts:12",
      symbol: "handleLogin",
      href: `https://github.com/acme/api/blob/${sha}/src/routes/login.ts#L12`,
    },
    {
      name: "src/routes/public.ts:8",
      symbol: "handlePublic",
      href: `https://github.com/acme/api/blob/${sha}/src/routes/public.ts#L8`,
    },
  ];
  const links = expected.map(({ name, symbol, href }) => {
    const link = screen.getByRole("link", { name });
    expect(link).toHaveAttribute("href", href);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    const item = link.closest("li") as HTMLElement;
    expect(item).toHaveTextContent(symbol);
    return link;
  });
  // Callers keep response order.
  expect(
    links[0]!.compareDocumentPosition(links[1]!) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  // The collapsed parseToken row shows none of its callers.
  expect(screen.queryByRole("link", { name: "src/middleware/auth.ts:30" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "src/session.ts:44" })).not.toBeInTheDocument();
}

it("links each caller of an expanded row to its line at link_sha", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string) => Response.json(blastFixture)),
  );
  renderCard();
  await screen.findByRole("list", { name: "Blast radius counts" });

  expectCallerLinks("indexed-sha");
});

it("links callers at the PR head sha when link_sha is absent", async () => {
  const { link_sha: _omitted, ...withoutLinkSha } = blastFixture;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string) => Response.json(withoutLinkSha)),
  );
  renderCard();
  await screen.findByRole("list", { name: "Blast radius counts" });

  expectCallerLinks("head-sha");
});

it("renders callers as plain text without links while the repository name is unknown", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string) => Response.json(blastFixture)),
  );
  renderCard(null);
  await screen.findByRole("list", { name: "Blast radius counts" });

  const [first] = screen.getAllByRole("button", { expanded: false }) as [
    HTMLElement,
    ...HTMLElement[],
  ];
  fireEvent.click(first);

  const card = screen.getByRole("region", { name: "Blast radius" });
  expect(within(card).queryAllByRole("link")).toHaveLength(0);

  const expected = [
    { location: "src/routes/login.ts:12", symbol: "handleLogin" },
    { location: "src/routes/public.ts:8", symbol: "handlePublic" },
  ];
  for (const { location, symbol } of expected) {
    const text = within(card).getByText(location);
    expect(text).toBeVisible();
    expect(text.closest("li")).toHaveTextContent(symbol);
  }
});

it("renders endpoints and crons of an expanded row as two distinguishable chip lists after the callers", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string) => Response.json(blastFixture)),
  );
  renderCard();
  await screen.findByRole("list", { name: "Blast radius counts" });

  // Collapsed rows render neither list.
  expect(screen.queryByRole("list", { name: "Affected endpoints" })).not.toBeInTheDocument();
  expect(screen.queryByRole("list", { name: "Affected crons" })).not.toBeInTheDocument();

  const [first] = screen.getAllByRole("button", { expanded: false }) as [
    HTMLElement,
    ...HTMLElement[],
  ];
  fireEvent.click(first);

  // DOM contract: lists named "Affected endpoints" / "Affected crons" with items in response order;
  // endpoint <li> carry data-kind="endpoint", cron <li> carry data-kind="cron"; both follow the callers.
  const endpoints = screen.getByRole("list", { name: "Affected endpoints" });
  const crons = screen.getByRole("list", { name: "Affected crons" });
  const endpointItems = within(endpoints).getAllByRole("listitem");
  const cronItems = within(crons).getAllByRole("listitem");
  expect(endpointItems.map((item) => item.textContent?.trim())).toEqual([
    "GET /public",
    "POST /login",
  ]);
  expect(cronItems.map((item) => item.textContent?.trim())).toEqual(["0 * * * *"]);
  for (const item of endpointItems) expect(item).toHaveAttribute("data-kind", "endpoint");
  for (const item of cronItems) expect(item).toHaveAttribute("data-kind", "cron");

  const callerLink = screen.getByRole("link", { name: "src/routes/public.ts:8" });
  expect(
    callerLink.compareDocumentPosition(endpoints) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(callerLink.compareDocumentPosition(crons) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  // Only the expanded row's own chips: parseToken's crons stay hidden.
  expect(screen.queryByText("*/5 * * * *")).not.toBeInTheDocument();
  expect(screen.queryByText("30 2 * * *")).not.toBeInTheDocument();
});

it("shows the no-callers sentence instead of a tree when nothing is downstream and the map is not degraded", async () => {
  const noCallers = {
    changed_symbols: [
      { name: "rateLimit", file: "src/rate.ts", kind: "function" },
      { name: "parseToken", file: "src/auth.ts", kind: "function" },
    ],
    downstream: [],
    summary: "server summary that the card must not rely on",
    degraded: false,
    link_sha: "indexed-sha",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string) => Response.json(noCallers)),
  );
  renderCard();

  const card = await screen.findByRole("region", { name: "Blast radius" });
  expect(
    await within(card).findByText("2 changed symbol(s), no downstream callers found."),
  ).toBeInTheDocument();

  // No tree: no row toggles (collapsed or expanded) and no caller links.
  expect(within(card).queryAllByRole("button", { expanded: false })).toHaveLength(0);
  expect(within(card).queryAllByRole("button", { expanded: true })).toHaveLength(0);
  expect(within(card).queryAllByRole("link")).toHaveLength(0);
});

const degradedReasons = [
  "flag_off",
  "index_failed",
  "index_partial",
  "repo_too_large",
  "no_data",
] as const;

it.each(degradedReasons)(
  "shows a degraded marker with the %s reason instead of the no-callers sentence",
  async (reason) => {
    const degraded = {
      changed_symbols: [{ name: "rateLimit", file: "src/rate.ts", kind: "function" }],
      downstream: [],
      summary: "server summary that the card must not rely on",
      degraded: true,
      reason,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string) => Response.json(degraded)),
    );
    renderCard();

    // DOM contract: an element with role="note" named "Incomplete blast radius" holding the reason text.
    const marker = await screen.findByRole("note", { name: messages.degraded.label });
    expect(marker).toHaveTextContent(messages.degraded.reason[reason]);
    expect(screen.queryByText(/no downstream callers found/)).not.toBeInTheDocument();
  },
);

it("keeps the available callers, endpoints and crons under the degraded marker", async () => {
  const partial = { ...blastFixture, degraded: true, reason: "index_partial" };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string) => Response.json(partial)),
  );
  renderCard();

  const marker = await screen.findByRole("note", { name: messages.degraded.label });
  expect(marker).toHaveTextContent(messages.degraded.reason.index_partial);

  const rows = screen.getAllByRole("button", { expanded: false });
  expect(rows).toHaveLength(2);
  const [first, second] = rows as [HTMLElement, HTMLElement];
  expect(first).toHaveAccessibleName(/rateLimit.*2 callers/);
  expect(second).toHaveAccessibleName(/parseToken.*3 callers/);
  // The marker comes before the rows.
  expect(marker.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  fireEvent.click(first);
  expect(screen.getByRole("link", { name: "src/routes/login.ts:12" })).toBeInTheDocument();
  const endpoints = screen.getByRole("list", { name: "Affected endpoints" });
  const crons = screen.getByRole("list", { name: "Affected crons" });
  expect(
    within(endpoints)
      .getAllByRole("listitem")
      .map((i) => i.textContent?.trim()),
  ).toEqual(["GET /public", "POST /login"]);
  expect(
    within(crons)
      .getAllByRole("listitem")
      .map((i) => i.textContent?.trim()),
  ).toEqual(["0 * * * *"]);
  expect(marker.compareDocumentPosition(endpoints) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(marker.compareDocumentPosition(crons) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("shows the direct-callers-only note", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string) => Response.json(blastFixture)),
  );
  renderCard();

  const card = await screen.findByRole("region", { name: "Blast radius" });
  await within(card).findByRole("list", { name: "Blast radius counts" });
  expect(
    within(card).getByText("Direct callers only. Transitive impact is not checked."),
  ).toBeInTheDocument();
});

it("posts a resync from the degraded marker and keeps polling the index state with the button disabled", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const degraded = {
    changed_symbols: [{ name: "rateLimit", file: "src/rate.ts", kind: "function" }],
    downstream: [],
    summary: "server summary that the card must not rely on",
    degraded: true,
    reason: "index_failed",
  };
  let finishResync: (response: Response) => void = () => {};
  const resync = new Promise<Response>((resolve) => {
    finishResync = resolve;
  });
  // The index state never advances: the same updatedAt on every answer.
  const indexState = {
    status: "full",
    filesIndexed: 1,
    filesSkipped: 0,
    lastIndexedSha: "sha-1",
    updatedAt: "2026-12-05T10:00:00.000Z",
  };
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.includes("/repos/repo-1/resync")) return resync;
    if (url.includes("/repos/repo-1/index-state")) return Response.json(indexState);
    return Response.json(degraded);
  });
  const indexStateCalls = () =>
    fetch.mock.calls.filter(([url]) => String(url).includes("/repos/repo-1/index-state")).length;
  vi.stubGlobal("fetch", fetch);
  renderCard();

  const marker = await screen.findByRole("note", { name: messages.degraded.label });
  const button = within(marker).getByRole("button", { name: "Resync index" });
  expect(button).toBeEnabled();

  fireEvent.click(button);

  await waitFor(() => {
    const call = fetch.mock.calls.find(([url]) => String(url).includes("/repos/repo-1/resync"));
    expect(call).toBeDefined();
    expect(call?.[1]?.method).toBe("POST");
  });
  const pending = within(marker).getByRole("button", { name: "Resyncing…" });
  expect(pending).toBeDisabled();
  expect(within(marker).queryByRole("button", { name: "Resync index" })).not.toBeInTheDocument();

  await act(async () => {
    finishResync(Response.json({ status: "queued" }));
  });
  // The POST resolved: the card now polls the index state (every 1.5 s) and stays pending.
  const callsAfterPost = indexStateCalls();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000);
  });
  expect(indexStateCalls()).toBeGreaterThan(callsAfterPost);
  expect(within(marker).getByRole("button", { name: "Resyncing…" })).toBeDisabled();
  expect(within(marker).queryByRole("button", { name: "Resync index" })).not.toBeInTheDocument();
});

it("refreshes the map and stops polling once the index state advances after a resync", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const degraded = {
    changed_symbols: [{ name: "rateLimit", file: "src/rate.ts", kind: "function" }],
    downstream: [],
    summary: "server summary that the card must not rely on",
    degraded: true,
    reason: "index_failed",
  };
  const oldState = {
    status: "full",
    filesIndexed: 1,
    filesSkipped: 0,
    lastIndexedSha: "sha-1",
    updatedAt: "2026-12-05T10:00:00.000Z",
  };
  const newState = { ...oldState, lastIndexedSha: "sha-2", updatedAt: "2026-12-05T10:01:00.000Z" };
  // The index "finishes" once the POST was answered and the card polled the old state twice more.
  let resynced = false;
  let pollsAfterResync = 0;
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.includes("/repos/repo-1/resync")) {
      resynced = true;
      return Response.json({ status: "queued" });
    }
    if (url.includes("/repos/repo-1/index-state")) {
      if (!resynced) return Response.json(oldState);
      pollsAfterResync += 1;
      return Response.json(pollsAfterResync > 2 ? newState : oldState);
    }
    return Response.json(pollsAfterResync > 2 ? blastFixture : degraded);
  });
  const callsTo = (path: string) =>
    fetch.mock.calls.filter(([url]) => String(url).includes(path)).length;
  vi.stubGlobal("fetch", fetch);
  renderCard();

  const marker = await screen.findByRole("note", { name: messages.degraded.label });
  const blastCallsBefore = callsTo("/pulls/pr-1/blast");
  fireEvent.click(within(marker).getByRole("button", { name: "Resync index" }));

  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });

  // The new map replaced the old one: no marker, the healthy header shows.
  expect(screen.queryByRole("note", { name: messages.degraded.label })).not.toBeInTheDocument();
  const stats = await screen.findByRole("list", { name: "Blast radius counts" });
  expect(headerTexts(stats)).toEqual(["4 symbols", "5 callers", "2 endpoints", "3 crons"]);
  expect(callsTo("/pulls/pr-1/blast")).toBeGreaterThan(blastCallsBefore);

  // Polling stopped: more time adds no index-state calls.
  const settled = callsTo("/repos/repo-1/index-state");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(callsTo("/repos/repo-1/index-state")).toBe(settled);
});

it("gives up polling after the resync time limit and says the reindex has not finished", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const degraded = {
    changed_symbols: [{ name: "rateLimit", file: "src/rate.ts", kind: "function" }],
    downstream: [],
    summary: "server summary that the card must not rely on",
    degraded: true,
    reason: "index_failed",
  };
  // The index state never advances: the same updatedAt on every answer.
  const indexState = {
    status: "full",
    filesIndexed: 1,
    filesSkipped: 0,
    lastIndexedSha: "sha-1",
    updatedAt: "2026-12-05T10:00:00.000Z",
  };
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.includes("/repos/repo-1/resync")) return Response.json({ status: "queued" });
    if (url.includes("/repos/repo-1/index-state")) return Response.json(indexState);
    return Response.json(degraded);
  });
  const indexStateCalls = () =>
    fetch.mock.calls.filter(([url]) => String(url).includes("/repos/repo-1/index-state")).length;
  vi.stubGlobal("fetch", fetch);
  renderCard();

  const marker = await screen.findByRole("note", { name: messages.degraded.label });
  fireEvent.click(within(marker).getByRole("button", { name: "Resync index" }));
  await waitFor(() => {
    expect(within(marker).getByRole("button", { name: "Resyncing…" })).toBeDisabled();
  });

  // Well before the limit (about two minutes) the card is still polling and pending.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(within(marker).getByRole("button", { name: "Resyncing…" })).toBeDisabled();
  expect(within(marker).queryByText(messages.resyncTimeout)).not.toBeInTheDocument();

  // Past the limit: the card gave up.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100_000);
  });
  expect(within(marker).getByText(messages.resyncTimeout)).toBeInTheDocument();
  expect(within(marker).getByRole("button", { name: "Resync index" })).toBeEnabled();
  expect(within(marker).queryByRole("button", { name: "Resyncing…" })).not.toBeInTheDocument();

  // Polling stopped: more time adds no index-state calls.
  const settled = indexStateCalls();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
  expect(indexStateCalls()).toBe(settled);
});

it("does not show the resync button when the map is not degraded", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string) => Response.json(blastFixture)),
  );
  renderCard();

  const card = await screen.findByRole("region", { name: "Blast radius" });
  await within(card).findByRole("list", { name: "Blast radius counts" });
  expect(within(card).queryByRole("button", { name: /resync/i })).not.toBeInTheDocument();
});

it("pluralizes the caller count on each row: one caller, two callers", async () => {
  const plural = {
    changed_symbols: [
      { name: "soloSymbol", file: "src/solo.ts", kind: "function" },
      { name: "pairSymbol", file: "src/pair.ts", kind: "function" },
    ],
    downstream: [
      {
        symbol: "soloSymbol",
        callers: [{ name: "onlyCaller", file: "src/a.ts", line: 1 }],
        endpoints_affected: [],
        crons_affected: [],
      },
      {
        symbol: "pairSymbol",
        callers: [
          { name: "firstCaller", file: "src/b.ts", line: 2 },
          { name: "secondCaller", file: "src/c.ts", line: 3 },
        ],
        endpoints_affected: [],
        crons_affected: [],
      },
    ],
    summary: "server summary that the card must not rely on",
    degraded: false,
    link_sha: "indexed-sha",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string) => Response.json(plural)),
  );
  renderCard();

  await screen.findByRole("list", { name: "Blast radius counts" });
  const [solo, pair] = screen.getAllByRole("button", { expanded: false }) as [
    HTMLElement,
    HTMLElement,
  ];
  // Exact string matches, so "1 callers" cannot satisfy the first assertion.
  expect(within(solo).getByText("1 caller")).toBeInTheDocument();
  expect(within(pair).getByText("2 callers")).toBeInTheDocument();
  // Nothing affected downstream: zero takes the plural label.
  const stats = screen.getByRole("list", { name: "Blast radius counts" });
  expect(headerTexts(stats)).toEqual(["2 symbols", "3 callers", "0 endpoints", "0 crons"]);
});
