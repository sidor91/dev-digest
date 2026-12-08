import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OnboardingTour, OnboardingTourState, Repo } from "@devdigest/shared";
import commonMessages from "../../../../../../../messages/en/common.json";
import messages from "../../../../../../../messages/en/onboarding.json";
import shellMessages from "../../../../../../../messages/en/shell.json";
import { RepoProvider } from "@/lib/repo-context";
import { OnboardingTourPage } from "./OnboardingTourPage";

const REPO_ID = "aaaaaaaa-0000-4000-8000-000000000001";

vi.mock("next/navigation", () => ({
  usePathname: () => `/repos/aaaaaaaa-0000-4000-8000-000000000001/onboarding-tour`,
  useRouter: () => ({ push: vi.fn() }),
}));

const repo: Repo = {
  id: REPO_ID,
  workspace_id: "w",
  owner: "acme",
  name: "payments",
  full_name: "acme/payments",
  default_branch: "main",
  clone_path: null,
  last_polled_at: null,
  created_by: null,
};

const NOW = new Date("2026-12-07T12:00:00.000Z");

const emptyState: OnboardingTourState = {
  availability: { can_generate: true, reason: null },
  generation: { status: "idle", error: null },
  out_of_date: false,
  tour: null,
};

const storedTour: OnboardingTour = {
  commit_sha: "a".repeat(40),
  files_indexed: 12450,
  generated_at: "2026-12-07T10:00:00.000Z", // two hours before NOW
  model: "gpt-test",
  tokens_in: 12400,
  tokens_out: 1500,
  cost_usd: 0.0421,
  architecture: { summary_md: "Summary", diagram: null },
  critical_paths: [],
  run_steps: [],
  reading_path: [],
  first_tasks: [],
};

const withTour = (overrides: Partial<OnboardingTourState> = {}): OnboardingTourState => ({
  ...emptyState,
  tour: storedTour,
  ...overrides,
});

const SECTION_TITLES = [
  messages.sections.architecture,
  messages.sections.criticalPaths,
  messages.sections.runLocally,
  messages.sections.readingPath,
  messages.sections.firstTasks,
];

/** Stubs the API boundary: the repository list and the tour state; records every request. */
function stubApi({
  repos = [repo],
  state = emptyState,
  postResponse,
}: {
  repos?: Repo[];
  state?: OnboardingTourState | (() => OnboardingTourState);
  postResponse?: () => Response;
} = {}) {
  const calls: string[] = [];
  const posts: string[] = [];
  // Like the server, an accepted POST puts the repository into the running state.
  let stored = typeof state === "function" ? null : state;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      calls.push(url.pathname);
      if (url.pathname === "/repos") return Response.json(repos);
      if (url.pathname === `/repos/${REPO_ID}/onboarding-tour`)
        return Response.json(typeof state === "function" ? state() : stored);
      if (
        url.pathname === `/repos/${REPO_ID}/onboarding-tour/generate` &&
        init?.method === "POST"
      ) {
        posts.push(url.pathname);
        if (postResponse) return postResponse();
        if (stored) stored = { ...stored, generation: { status: "running", error: null } };
        return Response.json({ generation: { status: "running", error: null } }, { status: 202 });
      }
      return Response.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
    }),
  );
  return Object.assign(calls, { posts });
}

function renderPage({
  providerNow = NOW,
  onError,
}: { providerNow?: Date | null; onError?: (error: unknown) => void } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      now={providerNow ?? undefined}
      onError={onError}
      messages={{ onboarding: messages, shell: shellMessages, common: commonMessages }}
    >
      <QueryClientProvider client={client}>
        <RepoProvider>
          <OnboardingTourPage repoId={REPO_ID} />
        </RepoProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('shows the breadcrumb "<owner/name> › Onboarding Tour" and the title "Onboarding for <name>" (AC-3)', async () => {
  stubApi();
  renderPage();

  expect(
    await screen.findByRole("heading", { level: 1, name: "Onboarding for payments" }),
  ).toBeInTheDocument();
  // The shell's top bar (first <header>) holds the breadcrumb; the chevron between the labels is an icon.
  const [topbar] = screen.getAllByRole("banner") as [HTMLElement];
  expect(topbar).toHaveTextContent(/^acme\/paymentsOnboarding Tour/);
  expect(within(topbar).getByText("Onboarding Tour")).toBeInTheDocument();
});

it("reads the tour state of the repository from the route's repo id", async () => {
  const calls = stubApi();
  renderPage();

  await screen.findByRole("heading", { level: 1, name: "Onboarding for payments" });
  expect(calls).toContain(`/repos/${REPO_ID}/onboarding-tour`);
});

it("shows the shared no-repository state, and reads no tour, when the repo id matches no repository", async () => {
  const calls = stubApi({ repos: [{ ...repo, id: "bbbbbbbb-0000-4000-8000-000000000002" }] });
  renderPage();

  expect(await screen.findByText(commonMessages.repoNotFound.title)).toBeInTheDocument();
  expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
  expect(calls).not.toContain(`/repos/${REPO_ID}/onboarding-tour`);
});

// ---- Header (AC-18, AC-20, AC-21, AC-22) ----

it("shows the subtitle with the indexed file count and the time since generation (AC-18)", async () => {
  stubApi({ state: withTour() });
  renderPage();

  expect(
    await screen.findByText("Generated from index of 12,450 files · last refreshed 2 hours ago"),
  ).toBeInTheDocument();
});

it("reads the time since generation against the current time, with no provider-level now (AC-18)", async () => {
  // The app's provider sets no `now`; a formatter call without one reports ENVIRONMENT_FALLBACK on each render.
  const onError = vi.fn();
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  stubApi({ state: withTour({ tour: { ...storedTour, generated_at: twoHoursAgo } }) });
  renderPage({ providerNow: null, onError });

  expect(
    await screen.findByText("Generated from index of 12,450 files · last refreshed 2 hours ago"),
  ).toBeInTheDocument();
  expect(onError).not.toHaveBeenCalled();
});

it("shows tokens in and out with the cost in US dollars (AC-21)", async () => {
  stubApi({ state: withTour() });
  renderPage();

  expect(
    await screen.findByText("12,400 tokens in · 1,500 tokens out · $0.04"),
  ).toBeInTheDocument();
});

it("shows the tokens without a cost when the cost is unknown (AC-22)", async () => {
  stubApi({ state: withTour({ tour: { ...storedTour, cost_usd: null } }) });
  renderPage();

  expect(await screen.findByText("12,400 tokens in · 1,500 tokens out")).toBeInTheDocument();
  expect(screen.queryByText(/\$/)).not.toBeInTheDocument();
});

it("shows the Out of date marker next to Regenerate only while the tour is out of date (AC-20)", async () => {
  stubApi({ state: withTour({ out_of_date: true }) });
  const view = renderPage();

  expect(await screen.findByText("Out of date")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Regenerate" })).toBeInTheDocument();

  view.unmount();
  stubApi({ state: withTour({ out_of_date: false }) });
  renderPage();
  await screen.findByRole("button", { name: "Regenerate" });
  expect(screen.queryByText("Out of date")).not.toBeInTheDocument();
});

// ---- Section cards and "On this page" (AC-4, AC-5) ----

// The title shows while the tour still loads; the subtitle appears once the stored tour is in.
const sectionButton = (title: string) => screen.getByRole("button", { name: title });
const sectionBody = (title: string) => {
  const id = sectionButton(title).getAttribute("aria-controls");
  const body = id ? document.getElementById(id) : null;
  if (!body) throw new Error(`no body controlled by "${title}"`);
  return body;
};

it("shows the five section cards in order, all expanded (AC-4)", async () => {
  stubApi({ state: withTour() });
  renderPage();

  await screen.findByText(/^Generated from index of/);
  const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
  expect(headings).toEqual(SECTION_TITLES);
  for (const title of SECTION_TITLES) {
    expect(sectionButton(title)).toHaveAttribute("aria-expanded", "true");
    expect(sectionBody(title)).toBeVisible();
  }
});

it("collapses and expands a card by click and keeps the button keyboard operable (AC-4)", async () => {
  stubApi({ state: withTour() });
  renderPage();
  await screen.findByText(/^Generated from index of/);

  const button = sectionButton(messages.sections.criticalPaths);
  // A native <button> in the tab order: Enter and Space press it, which the browser reports as a click.
  expect(button.tagName).toBe("BUTTON");
  expect(button).toHaveAttribute("type", "button");
  button.focus();
  expect(button).toHaveFocus();

  fireEvent.click(button);
  expect(button).toHaveAttribute("aria-expanded", "false");
  expect(sectionBody(messages.sections.criticalPaths)).not.toBeVisible();
  // The other cards stay open.
  expect(sectionBody(messages.sections.architecture)).toBeVisible();

  fireEvent.click(button);
  expect(button).toHaveAttribute("aria-expanded", "true");
  expect(sectionBody(messages.sections.criticalPaths)).toBeVisible();
});

it('lists the five sections under "On this page" and scrolls to the selected one (AC-5)', async () => {
  const scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView;
  stubApi({ state: withTour() });
  renderPage();
  await screen.findByText(/^Generated from index of/);

  const nav = screen.getByRole("navigation", { name: "On this page" });
  expect(
    within(nav)
      .getAllByRole("link")
      .map((a) => a.textContent),
  ).toEqual(SECTION_TITLES);

  fireEvent.click(within(nav).getByRole("link", { name: messages.sections.runLocally }));
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
  const scrolled = scrollIntoView.mock.contexts[0] as HTMLElement;
  expect(scrolled).toContainElement(sectionButton(messages.sections.runLocally));
  expect(scrolled).not.toContainElement(sectionButton(messages.sections.criticalPaths));
});

// ---- Page states (AC-7, AC-8, AC-13, AC-17) ----

const REASONS = [
  "not_cloned",
  "not_indexed",
  "index_failed",
  "index_incomplete",
  "repo_intel_off",
] as const;

it.each(REASONS)(
  "shows the %s reason, its next step, a disabled Regenerate, and the stored tour (AC-7)",
  async (reason) => {
    stubApi({ state: withTour({ availability: { can_generate: false, reason } }) });
    renderPage();

    expect(await screen.findByText(messages.status.unavailable[reason])).toBeInTheDocument();
    expect(screen.getByText(messages.status.nextStep[reason])).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Regenerate" })).toBeDisabled();
    expect(screen.getByText(/^Generated from index of/)).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(5);
  },
);

it("shows the reason and a disabled Generate, but no empty state, when nothing is stored and generation is unavailable (AC-7)", async () => {
  stubApi({
    state: { ...emptyState, availability: { can_generate: false, reason: "not_indexed" } },
  });
  renderPage();

  expect(await screen.findByText(messages.status.unavailable.not_indexed)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Generate" })).toBeDisabled();
  expect(screen.queryByText(messages.empty.title)).not.toBeInTheDocument();
});

it("shows an empty state that names the five sections, and Generate posts exactly once (AC-8)", async () => {
  const calls = stubApi();
  renderPage();

  expect(await screen.findByText(messages.empty.title)).toBeInTheDocument();
  for (const title of SECTION_TITLES)
    expect(screen.getByText(new RegExp(title))).toBeInTheDocument();
  expect(screen.queryByRole("heading", { level: 2 })).not.toBeInTheDocument();

  const generate = await screen.findByRole("button", { name: "Generate" });
  await waitFor(() => expect(generate).toBeEnabled());
  fireEvent.click(generate);
  fireEvent.click(generate);

  await waitFor(() => expect(generate).toBeDisabled());
  expect(calls.posts).toHaveLength(1);
});

it("shows the generating notice, disables Regenerate, keeps the previous tour, then shows the new tour without a reload (AC-13)", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    let current = withTour({ generation: { status: "running", error: null } });
    stubApi({ state: () => current });
    renderPage();

    expect(await screen.findByText(messages.status.generating)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Regenerate" })).toBeDisabled();
    expect(screen.getByText("12,400 tokens in · 1,500 tokens out · $0.04")).toBeInTheDocument();

    current = withTour({ tour: { ...storedTour, tokens_in: 900, tokens_out: 80, cost_usd: 0.5 } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(await screen.findByText("900 tokens in · 80 tokens out · $0.50")).toBeInTheDocument();
    expect(screen.queryByText(messages.status.generating)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Regenerate" })).toBeEnabled();
  } finally {
    vi.useRealTimers();
  }
});

const failedState = (code: "missing_api_key" | "provider_error") =>
  withTour({ generation: { status: "failed", error: { code, message: "The model call failed" } } });

it("shows the error message and a retry button that posts again, and keeps the previous tour (AC-17)", async () => {
  const calls = stubApi({ state: failedState("provider_error") });
  renderPage();

  expect(
    await screen.findByText("The last generation failed: The model call failed"),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("link", { name: messages.status.settingsLink }),
  ).not.toBeInTheDocument();
  expect(screen.getByText(/^Generated from index of/)).toBeInTheDocument();

  const retry = screen.getByRole("button", { name: messages.status.retry });
  await waitFor(() => expect(retry).toBeEnabled());
  fireEvent.click(retry);
  await waitFor(() => expect(calls.posts).toHaveLength(1));
});

it("names Settings with a link to the model settings when the key is missing (AC-17)", async () => {
  stubApi({ state: failedState("missing_api_key") });
  renderPage();

  expect(await screen.findByText(messages.status.failedSettings)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: messages.status.settingsLink })).toHaveAttribute(
    "href",
    "/settings/models",
  );
});

it("shows why a generate request was refused, e.g. the repository state changed (AC-7)", async () => {
  stubApi({
    postResponse: () =>
      Response.json({ error: { code: "not_indexed", message: "No index yet" } }, { status: 409 }),
  });
  renderPage();

  const generate = await screen.findByRole("button", { name: "Generate" });
  await waitFor(() => expect(generate).toBeEnabled());
  fireEvent.click(generate);

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Could not start the generation: No index yet",
  );
});

// ---- Share link (AC-23, AC-24) ----

function stubClipboard(writeText: ((text: string) => Promise<void>) | undefined) {
  Object.defineProperty(navigator, "clipboard", {
    value: writeText ? { writeText } : undefined,
    configurable: true,
  });
}

afterEach(() => stubClipboard(undefined));

it('copies the page URL and shows "Link copied" when Share link is pressed (AC-23)', async () => {
  const writeText = vi.fn(async (_text: string) => {});
  stubClipboard(writeText);
  stubApi({ state: withTour() });
  renderPage();

  fireEvent.click(await screen.findByRole("button", { name: "Share link" }));

  expect(writeText).toHaveBeenCalledExactlyOnceWith(window.location.href);
  expect(await screen.findByText("Link copied")).toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Page link" })).not.toBeInTheDocument();
});

it("shows the page URL in a read-only field that selects itself on focus when the clipboard rejects (AC-24)", async () => {
  stubClipboard(
    vi.fn(async (_text: string) => {
      throw new Error("denied");
    }),
  );
  stubApi({ state: withTour() });
  renderPage();

  fireEvent.click(await screen.findByRole("button", { name: "Share link" }));

  const field = await screen.findByRole("textbox", { name: "Page link" });
  expect(field).toHaveValue(window.location.href);
  expect(field).toHaveAttribute("readonly");
  expect(screen.queryByText("Link copied")).not.toBeInTheDocument();
  fireEvent.focus(field);
  expect((field as HTMLInputElement).selectionStart).toBe(0);
  expect((field as HTMLInputElement).selectionEnd).toBe(window.location.href.length);
});

it("shows the URL field when the browser offers no clipboard (AC-24)", async () => {
  stubClipboard(undefined);
  stubApi({ state: withTour() });
  renderPage();

  fireEvent.click(await screen.findByRole("button", { name: "Share link" }));

  expect(await screen.findByRole("textbox", { name: "Page link" })).toHaveValue(
    window.location.href,
  );
});

// ---- Section bodies (T10) ----

const filledTour: OnboardingTour = {
  ...storedTour,
  architecture: { summary_md: "Requests enter through **server**.", diagram: null },
  critical_paths: [{ path: "src/server.ts", importers: 14, reason: "App bootstrap" }],
  run_steps: [
    { folder: "client", command: "pnpm dev", note: null, source_path: "client/package.json" },
  ],
  reading_path: [{ path: "src/api/index.ts", reason: null }],
  first_tasks: [{ path: "src/pay.ts", line: 7, marker: "TODO", text: "TODO: retry" }],
};

it("fills each of the five cards with its section body, linked to the tour commit of the repository", async () => {
  stubApi({ state: withTour({ tour: filledTour }) });
  renderPage();

  const card = async (title: string) =>
    (await screen.findByRole("heading", { name: title })).closest("section") as HTMLElement;
  const sha = storedTour.commit_sha;

  expect(within(await card(messages.sections.architecture)).getByText("server").tagName).toBe(
    "STRONG",
  );
  const critical = within(await card(messages.sections.criticalPaths));
  expect(critical.getByText("imported by 14 files")).toBeInTheDocument();
  expect(critical.getByRole("link", { name: /Open/ })).toHaveAttribute(
    "href",
    `https://github.com/acme/payments/blob/${sha}/src/server.ts`,
  );
  const run = within(await card(messages.sections.runLocally));
  expect(run.getByText(messages.cards.runWarning)).toBeInTheDocument();
  expect(run.getByText("pnpm dev")).toBeInTheDocument();
  const reading = within(await card(messages.sections.readingPath));
  expect(reading.getByText("src/api/index.ts")).toBeInTheDocument();
  const tasks = within(await card(messages.sections.firstTasks));
  expect(tasks.getByRole("link", { name: "src/pay.ts:7" })).toHaveAttribute(
    "href",
    `https://github.com/acme/payments/blob/${sha}/src/pay.ts#L7`,
  );
});

it("shows the empty message in each list card when the stored tour has no entries (AC-39, AC-40, AC-46, AC-50)", async () => {
  stubApi({ state: withTour() });
  renderPage();

  expect(await screen.findByText(messages.cards.noCriticalPaths)).toBeInTheDocument();
  expect(screen.getByText(messages.cards.noRunSteps)).toBeInTheDocument();
  expect(screen.getByText(messages.cards.noReadingPath)).toBeInTheDocument();
  expect(screen.getByText(messages.cards.noFirstTasks)).toBeInTheDocument();
});
