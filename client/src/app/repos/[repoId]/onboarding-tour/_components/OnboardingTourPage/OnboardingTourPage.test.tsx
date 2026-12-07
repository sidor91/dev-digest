import { cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OnboardingTourState, Repo } from "@devdigest/shared";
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
  id: REPO_ID, workspace_id: "w", owner: "acme", name: "payments", full_name: "acme/payments",
  default_branch: "main", clone_path: null, last_polled_at: null, created_by: null,
};

const tourState: OnboardingTourState = {
  availability: { can_generate: true, reason: null },
  generation: { status: "idle", error: null },
  out_of_date: false,
  tour: null,
};

/** Stubs the API boundary: the repository list and the tour state; records every request. */
function stubApi(repos: Repo[] = [repo]) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input);
    calls.push(url.pathname);
    if (url.pathname === "/repos") return Response.json(repos);
    if (url.pathname === `/repos/${REPO_ID}/onboarding-tour`) return Response.json(tourState);
    return Response.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
  }));
  return calls;
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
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

it("shows the breadcrumb \"<owner/name> › Onboarding Tour\" and the title \"Onboarding for <name>\" (AC-3)", async () => {
  stubApi();
  renderPage();

  expect(await screen.findByRole("heading", { level: 1, name: "Onboarding for payments" })).toBeInTheDocument();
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
  const calls = stubApi([{ ...repo, id: "bbbbbbbb-0000-4000-8000-000000000002" }]);
  renderPage();

  expect(await screen.findByText(commonMessages.repoNotFound.title)).toBeInTheDocument();
  expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
  expect(calls).not.toContain(`/repos/${REPO_ID}/onboarding-tour`);
});
