import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import type { ConventionCandidate } from "@devdigest/shared";
import messages from "../../../../../../messages/en/conventions.json";
import { ConventionsPanel } from "./ConventionsPanel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const repo = { owner: "test", name: "shipping", clone_path: null };
const candidate: ConventionCandidate = {
  id: "quote",
  rule: "Use integer cents.",
  status: "pending",
  confidence: 0.91,
  evidence_path: "src/shipping quote.ts",
  evidence_snippet: "const cents = 500;",
  evidence_start_line: 2,
  evidence_end_line: 2,
  evidence_sha: "a".repeat(40),
};

function renderPanel(
  repository: { owner: string; name: string; clone_path: string | null } = repo,
) {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.setAttribute("open", "");
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.removeAttribute("open");
      },
    },
  });
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ conventions: messages }}>
      <QueryClientProvider client={query}>
        <ConventionsPanel repoId={repository.name} repo={repository} />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

it("explains the demo checkout is unavailable without offering a scan or retry", () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json([])),
  );
  renderPanel({ owner: "acme", name: "payments-api", clone_path: null });

  expect(screen.getByText("This demo repository has no local copy.")).toBeVisible();
  expect(screen.getByText(/Choose another repository.*to scan for conventions/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Run extraction" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
});

it("can undo acceptance and keep the convention pending", async () => {
  let saved = candidate;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        const patch = JSON.parse(String(init.body));
        saved = { ...saved, ...patch };
        return Response.json(saved);
      }
      return Response.json([saved]);
    }),
  );
  renderPanel();

  const rule = within(await screen.findByRole("article", { name: candidate.rule }));
  expect(rule.queryByRole("button", { name: "Undo accept" })).not.toBeInTheDocument();
  fireEvent.click(rule.getByRole("button", { name: "Accept" }));
  expect(await rule.findByText("Accepted")).toBeVisible();
  expect(screen.getByRole("button", { name: "Create skill" })).toBeEnabled();

  fireEvent.click(rule.getByRole("button", { name: "Undo accept" }));

  expect(await rule.findByText("Pending")).toBeVisible();
  expect(rule.getByRole("button", { name: "Accept" })).toBeInTheDocument();
  expect(rule.queryByRole("button", { name: "Undo accept" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Create skill" })).toBeDisabled();
  expect(saved).toEqual(candidate);
});

it("retries a failed scan, saves decisions, selects a subset and recovers a rewritten draft after a conflict", async () => {
  let candidates: ConventionCandidate[] = [];
  let attempts = 0;
  const requests: unknown[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/scan")) {
      attempts++;
      if (attempts === 1)
        return Response.json({ error: { code: "checkout_unavailable" } }, { status: 409 });
      candidates = [
        candidate,
        { ...candidate, id: "amount", rule: "Use positive amounts." },
        { ...candidate, id: "third", rule: "Avoid whole dollars." },
      ];
      return Response.json(candidates);
    }
    if (path.endsWith("/skills")) {
      requests.push(JSON.parse(String(init?.body)));
      if (requests.length === 1) {
        candidates = candidates.map((item) =>
          item.id === "amount" ? { ...item, status: "rejected" } : item,
        );
        return Response.json({ error: { code: "conventions_changed" } }, { status: 409 });
      }
      return Response.json({ id: "created", name: "repo-conventions" }, { status: 201 });
    }
    if (init?.method === "PATCH") {
      const id = path.split("/").pop();
      candidates = candidates.map((item) =>
        item.id === id ? { ...item, ...JSON.parse(String(init.body)) } : item,
      );
      return Response.json(candidates.find((item) => item.id === id));
    }
    return Response.json(candidates);
  });
  vi.stubGlobal("fetch", fetch);
  renderPanel();

  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  fireEvent.click(await screen.findByRole("button", { name: "Run extraction" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Extraction failed");
  click("Try again");
  const quote = within(await screen.findByRole("article", { name: "Use integer cents." }));
  expect(quote.getByRole("link")).toHaveAttribute(
    "href",
    `https://github.com/test/shipping/blob/${candidate.evidence_sha}/src/shipping%20quote.ts#L2`,
  );
  fireEvent.click(quote.getByRole("button", { name: "Edit" }));
  fireEvent.change(quote.getByRole("textbox", { name: "Rule" }), {
    target: { value: "Store money in cents." },
  });
  fireEvent.click(quote.getByRole("button", { name: "Save edit" }));
  const edited = within(await screen.findByRole("article", { name: "Store money in cents." }));
  fireEvent.click(edited.getByRole("button", { name: "Accept" }));
  await edited.findByText("Accepted");
  const amount = within(screen.getByRole("article", { name: "Use positive amounts." }));
  fireEvent.click(amount.getByRole("button", { name: "Accept" }));
  await amount.findByText("Accepted");
  const third = within(screen.getByRole("article", { name: "Avoid whole dollars." }));
  fireEvent.click(third.getByRole("button", { name: "Reject" }));
  await third.findByText("Rejected");

  click("Create skill");
  const dialog = within(
    await screen.findByRole("dialog", { name: "Create skill from conventions" }),
  );
  expect(dialog.queryByRole("checkbox", { name: "Avoid whole dollars." })).toBeNull();
  const selectable = dialog.getByRole("checkbox", { name: "Use positive amounts." });
  fireEvent.click(selectable);
  const markdown = dialog.getByRole("textbox", { name: "Markdown" });
  expect(markdown).toHaveValue("# repo-conventions\n\n- Store money in cents.\n");
  fireEvent.click(selectable);
  const originalDraft =
    "# Custom rule\n\n- Store amounts in cents.\n- Use positive amounts.\nApply a zero floor.";
  fireEvent.change(markdown, { target: { value: originalDraft } });
  const submit = dialog.getByRole("button", { name: "Create skill" });
  fireEvent.click(submit);
  expect(await dialog.findByRole("alert")).toHaveTextContent(
    "Some selected conventions are no longer accepted",
  );
  await waitFor(() =>
    expect(dialog.queryByRole("checkbox", { name: "Use positive amounts." })).toBeNull(),
  );
  expect(markdown).toHaveValue("# repo-conventions\n\n- Store money in cents.\n");
  fireEvent.click(dialog.getByText("Previous Markdown draft"));
  expect(dialog.getByRole("textbox", { name: "Previous Markdown draft" })).toHaveValue(
    originalDraft,
  );
  expect(submit).toBeDisabled();
  fireEvent.click(submit);
  expect(requests).toHaveLength(1);

  const reviewedDraft = "# Custom rule\n\nStore amounts in cents.";
  fireEvent.change(markdown, { target: { value: reviewedDraft } });
  expect(submit).toBeDisabled();
  fireEvent.click(dialog.getByRole("button", { name: "Confirm selection and Markdown" }));
  fireEvent.click(submit);
  expect(await screen.findByText("Created repo-conventions.")).toBeInTheDocument();
  expect(requests).toEqual([
    expect.objectContaining({ candidate_ids: ["quote", "amount"], body: originalDraft }),
    expect.objectContaining({ candidate_ids: ["quote"], body: reviewedDraft }),
  ]);
});

it("requires a successful refresh before confirming a skill conflict", async () => {
  const first = { ...candidate, status: "accepted" };
  const second = { ...first, id: "amount", rule: "Use positive amounts." };
  let failRefresh = true;
  const requests: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (new URL(url).pathname.endsWith("/skills")) {
        requests.push(JSON.parse(String(init?.body)));
        return requests.length === 1
          ? Response.json({ error: { code: "conventions_changed" } }, { status: 409 })
          : Response.json({ id: "created", name: "repo-conventions" }, { status: 201 });
      }
      if (requests.length === 0) return Response.json([first, second]);
      return failRefresh
        ? Response.json({ error: { code: "unavailable" } }, { status: 500 })
        : Response.json([first, { ...second, status: "rejected" }]);
    }),
  );
  renderPanel();

  const create = await screen.findByRole("button", { name: "Create skill" });
  fireEvent.click(create);
  const dialog = within(await screen.findByRole("dialog"));
  const submit = dialog.getByRole("button", { name: "Create skill" });
  const markdown = dialog.getByRole("textbox", { name: "Markdown" });
  const draft = "# Reviewed rules\n\n- Use integer cents.\n- Use positive amounts.\n";
  fireEvent.change(markdown, { target: { value: draft } });
  fireEvent.click(submit);

  expect(await dialog.findByRole("alert")).toHaveTextContent(
    "Could not refresh the accepted rules.",
  );
  expect(dialog.queryByRole("button", { name: "Confirm selection and Markdown" })).toBeNull();
  expect(markdown).toHaveValue(draft);
  expect(submit).toBeDisabled();
  fireEvent.click(submit);
  expect(requests).toHaveLength(1);

  failRefresh = false;
  fireEvent.click(dialog.getByRole("button", { name: "Retry refresh" }));
  const confirm = await dialog.findByRole("button", { name: "Confirm selection and Markdown" });
  expect(dialog.queryByRole("checkbox", { name: second.rule })).toBeNull();
  const refreshedDraft = "# Reviewed rules\n\n- Use integer cents.\n";
  expect(markdown).toHaveValue(refreshedDraft);
  expect(submit).toBeDisabled();
  fireEvent.click(confirm);
  fireEvent.click(submit);
  expect(await screen.findByText("Created repo-conventions.")).toBeInTheDocument();
  expect(requests).toEqual([
    expect.objectContaining({ candidate_ids: ["quote", "amount"], body: draft }),
    expect.objectContaining({ candidate_ids: ["quote"], body: refreshedDraft }),
  ]);
});

it("drops a rule rejected in another tab and keeps unrelated Markdown edits", async () => {
  const first = { ...candidate, status: "accepted" };
  const second = { ...first, id: "amount", rule: "Use positive amounts.\nReject zero." };
  const requests: unknown[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (new URL(url).pathname.endsWith("/skills")) {
        requests.push(JSON.parse(String(init?.body)));
        return requests.length === 1
          ? Response.json({ error: { code: "conventions_changed" } }, { status: 409 })
          : Response.json({ id: "created", name: "repo-conventions" }, { status: 201 });
      }
      return Response.json(
        requests.length ? [first, { ...second, status: "rejected" }] : [first, second],
      );
    }),
  );
  renderPanel();

  fireEvent.click(await screen.findByRole("button", { name: "Create skill" }));
  const dialog = within(await screen.findByRole("dialog"));
  const markdown = dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "Markdown" });
  const submit = dialog.getByRole("button", { name: "Create skill" });
  fireEvent.change(markdown, {
    target: { value: markdown.value + "\nApply these rules in shipping.\n" },
  });
  fireEvent.click(submit);

  fireEvent.click(await dialog.findByRole("button", { name: "Confirm selection and Markdown" }));
  fireEvent.click(submit);
  expect(await screen.findByText("Created repo-conventions.")).toBeInTheDocument();
  expect(requests[1]).toEqual(
    expect.objectContaining({
      candidate_ids: ["quote"],
      body: "# repo-conventions\n\n- Use integer cents.\n\nApply these rules in shipping.\n",
    }),
  );
});
