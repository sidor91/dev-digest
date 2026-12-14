import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  EvalCase,
  EvalCaseDraft,
  EvalCaseInput,
  EvalCaseResult,
} from "@devdigest/shared/contracts/eval";
import messages from "../../../../../../../messages/en/eval.json";
import { createAppQueryClient } from "../../../../../../lib/providers";
import { ToastProvider } from "../../../../../../lib/toast";
import { EditCaseView } from "./EditCaseView";
import { NewCaseView } from "./NewCaseView";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/agents/agent-1/evals/new",
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

// ---- Fixtures ----

const AGENT = "agent-1";
const EVALS_TAB = `/agents/${AGENT}?tab=evals`;

// New-side lines: config.ts 10..13 (11 added), util.ts 1..2.
const DIFF = [
  "diff --git a/src/config.ts b/src/config.ts",
  "--- a/src/config.ts",
  "+++ b/src/config.ts",
  "@@ -10,3 +10,4 @@",
  " export const config = {",
  '+  stripeKey: "sk_test_x",',
  " port: 3000,",
  " };",
  "diff --git a/src/util.ts b/src/util.ts",
  "--- a/src/util.ts",
  "+++ b/src/util.ts",
  "@@ -1 +1,2 @@",
  " a",
  "+b",
].join("\n");

const STRIPE_ROW = {
  kind: "must_find" as const,
  file: "src/config.ts",
  start_line: 11,
  end_line: 11,
  severity: "CRITICAL" as const,
  category: "security",
  title: "Hardcoded Stripe key",
};

const SAVED: EvalCase = {
  id: "case-1",
  agent_id: AGENT,
  name: "stripe-key-leak",
  input_diff: DIFF,
  pr_title: "Add Stripe",
  pr_description: "Wires payments.",
  expectations: [
    STRIPE_ROW,
    { kind: "must_not_flag", file: "src/config.ts", start_line: 12, end_line: 13 },
  ],
  expect_no_findings: false,
  notes: "From PR 12",
  source_finding_id: null,
  source: null,
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-01T00:00:00.000Z",
};

function draft(overrides: Partial<EvalCaseDraft> = {}, content: Partial<EvalCaseInput> = {}) {
  const value: EvalCaseDraft = {
    agent_id: AGENT,
    case: {
      name: "Hardcoded Stripe key",
      input_diff: DIFF,
      pr_title: "Add Stripe",
      pr_description: "Wires payments.",
      expectations: [STRIPE_ROW],
      expect_no_findings: false,
      notes: null,
      source_finding_id: "finding-1",
      ...content,
    },
    warnings: [],
    existing_cases: [],
    ...overrides,
  };
  return value;
}

const FINDING = {
  id: "f1",
  severity: "CRITICAL" as const,
  category: "security" as const,
  title: "<img src=x onerror=alert(1)>",
  file: "src/config.ts",
  start_line: 11,
  end_line: 11,
  rationale: "A live key is committed.",
  confidence: 0.9,
};

const TRIAL: EvalCaseResult = {
  case_id: null,
  case_name: "stripe-key-leak",
  case_deleted: false,
  trial: 1,
  status: "scored",
  error: null,
  expectations: [{ ...STRIPE_ROW, outcome: "found" }],
  kept_findings: [FINDING],
  dropped_findings: [
    {
      finding: { ...FINDING, id: "f2", title: "Old key", file: "src/x.ts" },
      reason: "file_not_in_diff",
    },
  ],
  pass: true,
  cost_usd: 0.0004,
  duration_ms: 1800,
};

// ---- Harness ----

type Handler = (init: RequestInit | undefined) => Response | Promise<Response>;

/** Stubs `fetch` with handlers keyed by "METHOD /path"; any other request fails the test. */
function stubApi(handlers: Record<string, Handler>) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${new URL(url).pathname}`;
    const handler = handlers[key];
    if (!handler) throw new Error(`Unexpected request: ${key}`);
    return handler(init);
  });
  vi.stubGlobal("fetch", fetch);
  return {
    fetch,
    requests: () =>
      fetch.mock.calls.map(([url, init]) => `${init?.method ?? "GET"} ${new URL(url).pathname}`),
    bodyOf: (key: string) => {
      const call = fetch.mock.calls.find(
        ([url, init]) => `${init?.method ?? "GET"} ${new URL(url).pathname}` === key,
      );
      return JSON.parse(String(call?.[1]?.body ?? "null")) as unknown;
    },
  };
}

function apiError(status: number, code: string, message: string, details?: unknown) {
  return Response.json({ error: { code, message, details } }, { status });
}

/** Renders under the studio's query client, so the global error toasts are part of the test. */
function renderView(ui: React.ReactElement) {
  const client = createAppQueryClient();
  client.setDefaultOptions({ queries: { retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" messages={{ eval: messages }}>
        <ToastProvider>{ui}</ToastProvider>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const field = (label: string) => screen.getByLabelText(label);
const type = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const button = (name: string) => screen.getByRole("button", { name });
const row = (n: number) => screen.getByRole("group", { name: `Expectation ${n}` });
const rowField = (n: number, label: string) =>
  within(row(n)).getByLabelText(`${label}, expectation ${n}`);
const setRow = (n: number, label: string, value: string) =>
  fireEvent.change(rowField(n, label), { target: { value } });

/** The text of the diff view's highlighted lines. */
function highlighted() {
  const view = screen.getByRole("list", { name: "Diff view" });
  return within(view)
    .queryAllByRole("listitem", { current: true })
    .map((item) => item.textContent);
}

// ---- New case (AC-10, AC-11, AC-6, AC-16, AC-17) ----

describe("new eval case", () => {
  it("opens empty with a name, diff, PR meta, expectation rows, switch and notes (AC-10)", () => {
    const api = stubApi({});
    renderView(<NewCaseView agentId={AGENT} findingId={null} />);

    // AC-10: every field of the case starts empty.
    expect(field("Name")).toHaveValue("");
    expect(field("Diff")).toHaveValue("");
    expect(screen.getByRole("switch", { name: "Expect no findings" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(field("Notes")).toHaveValue("");
    expect(screen.queryByRole("group", { name: /^Expectation \d/ })).not.toBeInTheDocument();
    fireEvent.click(button("PR meta"));
    expect(field("PR title")).toHaveValue("");
    expect(field("PR description")).toHaveValue("");

    fireEvent.click(button("Diff"));
    type("Diff", DIFF);
    fireEvent.click(button("Add expectation"));
    // AC-10: a row has a kind, a file chosen from the diff's files, a start and an end line.
    expect(rowField(1, "Kind")).toHaveValue("must_find");
    const files = within(rowField(1, "File")).getAllByRole("option");
    expect(files.map((option) => option.textContent)).toEqual(["src/config.ts", "src/util.ts"]);
    expect(rowField(1, "Start line")).toHaveValue(10);
    expect(rowField(1, "End line")).toHaveValue(10);
    // Opening the editor loads and stores nothing.
    expect(api.fetch).not.toHaveBeenCalled();
  });

  it("shows the parse error and disables Save and Run case for a diff without a hunk (AC-11)", () => {
    stubApi({});
    renderView(<NewCaseView agentId={AGENT} findingId={null} />);
    type("Name", "stripe-key-leak");
    type("Diff", "this is not a diff");

    // AC-11: the parse error is shown and both actions are disabled.
    expect(
      screen.getByText(
        "The diff could not be parsed: it needs at least one file with at least one hunk.",
      ),
    ).toBeVisible();
    expect(button("Save")).toBeDisabled();
    expect(button("Run case")).toBeDisabled();

    type("Diff", DIFF);
    fireEvent.click(button("Add expectation"));
    // A parsed diff clears the error and enables both actions.
    expect(screen.queryByText(/could not be parsed/)).not.toBeInTheDocument();
    expect(button("Save")).toBeEnabled();
    expect(button("Run case")).toBeEnabled();
  });

  it("shows the expectations and the switch as read-only JSON that follows the form (AC-17)", () => {
    stubApi({});
    renderView(<NewCaseView agentId={AGENT} findingId={null} />);
    type("Diff", DIFF);
    fireEvent.click(button("Add expectation"));
    const json = () => JSON.parse(field("Expectations as JSON (read-only)").textContent ?? "");

    // AC-17: the view shows EvalCaseInput's expectations and switch.
    expect(json()).toEqual({
      expectations: [{ kind: "must_find", file: "src/config.ts", start_line: 10, end_line: 10 }],
      expect_no_findings: false,
    });
    setRow(1, "Kind", "must_not_flag");
    setRow(1, "End line", "12");
    fireEvent.click(screen.getByRole("switch", { name: "Expect no findings" }));
    // AC-17: the view updates as the form changes.
    expect(json()).toEqual({
      expectations: [
        { kind: "must_not_flag", file: "src/config.ts", start_line: 10, end_line: 12 },
      ],
      expect_no_findings: true,
    });
    // The view is not an editable control.
    expect(
      screen.queryByRole("textbox", { name: "Expectations as JSON (read-only)" }),
    ).not.toBeInTheDocument();
  });
});

// ---- Server reasons (AC-12..AC-15) ----

describe("server reasons", () => {
  function fillValidCase() {
    type("Name", "stripe-key-leak");
    type("Diff", DIFF);
    fireEvent.click(button("Add expectation"));
  }

  it("shows a taken name inline, without a second toast (AC-15)", async () => {
    const message = "A case with this name already exists for this agent";
    stubApi({ [`POST /agents/${AGENT}/eval-cases`]: () => apiError(409, "name_taken", message) });
    renderView(<NewCaseView agentId={AGENT} findingId={null} />);
    fillValidCase();
    fireEvent.click(button("Save"));

    // AC-15: the editor shows the name conflict.
    expect(await screen.findByText(message)).toBeVisible();
    // The global toast does not repeat it.
    expect(screen.getByRole("status")).not.toHaveTextContent(message);
    // The editor stays open with its content.
    expect(router.push).not.toHaveBeenCalled();
    expect(field("Name")).toHaveValue("stripe-key-leak");
  });

  it("names both rows of a conflict and shows a case-level reason (AC-12, AC-14)", async () => {
    stubApi({
      [`POST /agents/${AGENT}/eval-cases`]: () =>
        apiError(422, "validation_error", "The eval case is invalid", [
          {
            instancePath: "/expectations/0",
            keyword: "conflicting_expectations",
            message: "x",
            params: { conflicts_with: 1 },
          },
          {
            instancePath: "/expectations/1",
            keyword: "conflicting_expectations",
            message: "x",
            params: { conflicts_with: 0 },
          },
          {
            instancePath: "/expect_no_findings",
            keyword: "expectations_with_no_findings",
            message: "x",
          },
        ]),
    });
    renderView(<NewCaseView agentId={AGENT} findingId={null} />);
    fillValidCase();
    fireEvent.click(button("Add expectation"));
    setRow(2, "Kind", "must_not_flag");
    fireEvent.click(button("Save"));

    // AC-14: each conflicting row names the other one.
    expect(
      await within(row(1)).findByText("Overlaps the must_not_flag expectation in row 2."),
    ).toBeVisible();
    expect(within(row(2)).getByText("Overlaps the must_find expectation in row 1.")).toBeVisible();
    // AC-12: a case-level reason is shown on the form.
    expect(
      screen.getByText("A case that expects no findings cannot have expectations."),
    ).toBeVisible();
    // The global toast does not repeat the rejection.
    expect(screen.getByRole("status")).not.toHaveTextContent("The eval case is invalid");
  });

  it("marks a row with the server's reason and clears it when the form changes (AC-13)", async () => {
    stubApi({
      [`POST /agents/${AGENT}/eval-cases`]: () =>
        apiError(422, "validation_error", "Request validation failed", [
          {
            instancePath: "/expectations/0/start_line",
            keyword: "too_small",
            message: "Number must be greater than or equal to 1",
          },
        ]),
    });
    renderView(<NewCaseView agentId={AGENT} findingId={null} />);
    fillValidCase();
    setRow(1, "Start line", "0");
    fireEvent.click(button("Save"));

    // AC-13: the row shows the reason; a reason without editor text shows the server's text.
    expect(
      await within(row(1)).findByText("Number must be greater than or equal to 1"),
    ).toBeVisible();
    setRow(1, "Start line", "10");
    // The reason belongs to the rejected content, so an edit clears it.
    expect(screen.queryByText("Number must be greater than or equal to 1")).not.toBeInTheDocument();
  });
});

// ---- Trial run (AC-20) ----

describe("Run case", () => {
  it("runs the editor content once and shows the outcome without saving (AC-20)", async () => {
    let answer: (response: Response) => void = () => {};
    const api = stubApi({
      [`POST /agents/${AGENT}/eval-cases/trial`]: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    renderView(<NewCaseView agentId={AGENT} findingId={null} />);
    type("Name", "stripe-key-leak");
    type("Diff", DIFF);
    fireEvent.click(button("Add expectation"));
    setRow(1, "Start line", "11");
    setRow(1, "End line", "11");
    fireEvent.click(button("Run case"));

    // While the trial runs, the action says so and cannot start a second one.
    expect(await screen.findByRole("button", { name: "Running…" })).toBeDisabled();
    await act(async () => answer(Response.json(TRIAL)));

    const result = await screen.findByRole("region", { name: "Trial run" });
    // AC-20: the outcome, counts, duration and cost of the trial.
    expect(within(result).getByText("Trial run passed")).toBeVisible();
    expect(within(result).getByText("trial")).toBeVisible();
    expect(within(result).getByText("expected 1, got 1 · 1.8s · $0.0004")).toBeVisible();
    // AC-20: which expectations were found, missed or hit.
    expect(within(result).getByText("must_find · src/config.ts · line 11 · found")).toBeVisible();
    // AC-20: the kept findings, shown as plain text (EP Untrusted inputs).
    expect(
      within(result).getByText("CRITICAL · <img src=x onerror=alert(1)> · src/config.ts · line 11"),
    ).toBeVisible();
    expect(result.querySelector("img")).toBeNull();
    // AC-20: the dropped findings with their reasons.
    expect(
      within(result).getByText("Old key · src/x.ts · line 11 · file_not_in_diff"),
    ).toBeVisible();
    // AC-20: the trial sends the editor content and stores nothing.
    expect(api.requests()).toEqual([`POST /agents/${AGENT}/eval-cases/trial`]);
    expect(api.bodyOf(`POST /agents/${AGENT}/eval-cases/trial`)).toEqual({
      name: "stripe-key-leak",
      input_diff: DIFF,
      pr_title: "",
      pr_description: "",
      expectations: [{ kind: "must_find", file: "src/config.ts", start_line: 11, end_line: 11 }],
      expect_no_findings: false,
      notes: null,
      source_finding_id: null,
    });
  });

  it("sends one trial for a double click on Run case", async () => {
    const api = stubApi({
      [`POST /agents/${AGENT}/eval-cases/trial`]: () => Response.json(TRIAL),
    });
    renderView(<NewCaseView agentId={AGENT} findingId={null} />);
    type("Name", "stripe-key-leak");
    type("Diff", DIFF);
    fireEvent.click(button("Add expectation"));
    setRow(1, "Start line", "11");
    setRow(1, "End line", "11");
    const run = button("Run case");
    fireEvent.click(run);
    fireEvent.click(run);

    await screen.findByRole("region", { name: "Trial run" });
    // A second click before the button disables must not send a second paid trial.
    expect(api.requests()).toEqual([`POST /agents/${AGENT}/eval-cases/trial`]);
  });

  it("shows why an errored trial has no score (AC-20)", async () => {
    stubApi({
      [`POST /agents/${AGENT}/eval-cases/trial`]: () =>
        Response.json({
          ...TRIAL,
          status: "errored",
          error: "No API key for openrouter",
          expectations: [],
          kept_findings: [],
          dropped_findings: [],
          pass: null,
          cost_usd: null,
        }),
    });
    renderView(<NewCaseView agentId={AGENT} findingId={null} />);
    type("Name", "stripe-key-leak");
    type("Diff", DIFF);
    fireEvent.click(button("Add expectation"));
    fireEvent.click(button("Run case"));

    const result = await screen.findByRole("region", { name: "Trial run" });
    // An errored trial says so and gives the reason.
    expect(within(result).getByText("Trial run errored")).toBeVisible();
    expect(within(result).getByText("No API key for openrouter")).toBeVisible();
    // AC-32: it scored nothing, so it shows the duration and cost but no "expected N, got M".
    expect(within(result).getByText("1.8s · —")).toBeVisible();
    expect(result).not.toHaveTextContent("expected");
  });
});

// ---- From a finding (AC-4, AC-5, AC-6, AC-8, AC-9) ----

describe("case from a finding", () => {
  const DRAFT_PATH = "GET /findings/finding-1/eval-case-draft";

  it("warns with the file and lines and keeps Save disabled until every range touches a hunk (AC-6)", async () => {
    stubApi({
      [DRAFT_PATH]: () =>
        Response.json(
          draft(
            { warnings: ["file_not_in_diff", "lines_outside_hunks"] },
            {
              expectations: [
                { ...STRIPE_ROW, file: "src/other.ts", start_line: 3, end_line: 3 },
                { ...STRIPE_ROW, start_line: 30, end_line: 31 },
              ],
            },
          ),
        ),
    });
    renderView(<NewCaseView agentId={AGENT} findingId="finding-1" />);

    // AC-6: each warning names the file and lines.
    expect(
      await screen.findByText("src/other.ts, line 3: this file is not in the diff."),
    ).toBeVisible();
    expect(
      screen.getByText("src/config.ts, lines 30–31: this range touches no hunk of the diff."),
    ).toBeVisible();
    // A file that is not in the diff stays visible in the row's choice.
    expect(rowField(1, "File")).toHaveDisplayValue("src/other.ts (not in the diff)");
    // AC-6: Save stays disabled while a range touches no hunk.
    expect(button("Save")).toBeDisabled();

    setRow(1, "File", "src/config.ts");
    setRow(1, "Start line", "11");
    setRow(1, "End line", "11");
    expect(button("Save")).toBeDisabled();
    setRow(2, "Start line", "12");
    setRow(2, "End line", "12");
    // AC-6: once every range touches a hunk, the warnings go and Save is enabled.
    expect(screen.queryByText(/this file is not in the diff/)).not.toBeInTheDocument();
    expect(screen.queryByText(/touches no hunk/)).not.toBeInTheDocument();
    expect(button("Save")).toBeEnabled();
  });

  it("asks for a diff when none is available (AC-8)", async () => {
    stubApi({
      [DRAFT_PATH]: () =>
        Response.json(draft({ warnings: ["diff_unavailable"] }, { input_diff: "" })),
    });
    renderView(<NewCaseView agentId={AGENT} findingId="finding-1" />);

    // AC-8: the editor opens with an empty diff and the message.
    expect(
      await screen.findByText("No diff is available for this file. Paste it to continue."),
    ).toBeVisible();
    expect(field("Diff")).toHaveValue("");
    expect(button("Save")).toBeDisabled();
    expect(button("Run case")).toBeDisabled();
    type("Diff", DIFF);
    // A pasted diff replaces the message and lets the case be saved.
    expect(screen.queryByText(/No diff is available/)).not.toBeInTheDocument();
    expect(button("Save")).toBeEnabled();
  });

  it("links the cases already made from the finding and still saves a new one (AC-9, AC-5)", async () => {
    const api = stubApi({
      [DRAFT_PATH]: () =>
        Response.json(draft({ existing_cases: [{ id: "case-7", name: "Hardcoded Stripe key" }] })),
      [`POST /agents/${AGENT}/eval-cases`]: () => Response.json(SAVED, { status: 201 }),
    });
    renderView(<NewCaseView agentId={AGENT} findingId="finding-1" />);

    // AC-9: the note and a link to each existing case.
    expect(await screen.findByText("A case from this finding already exists")).toBeVisible();
    expect(screen.getByRole("link", { name: "Hardcoded Stripe key" })).toHaveAttribute(
      "href",
      `/agents/${AGENT}/evals/case-7`,
    );
    // AC-2: the editor shows the drafted content.
    expect(field("Name")).toHaveValue("Hardcoded Stripe key");

    fireEvent.click(button("Save"));
    // AC-5: the save stores the drafted case with its source finding, for the finding's agent.
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(EVALS_TAB));
    expect(api.bodyOf(`POST /agents/${AGENT}/eval-cases`)).toEqual({
      ...draft().case,
      notes: null,
    });
  });

  it("stores nothing when the editor is left without Save (AC-4)", async () => {
    const api = stubApi({ [DRAFT_PATH]: () => Response.json(draft()) });
    renderView(<NewCaseView agentId={AGENT} findingId="finding-1" />);
    await screen.findByDisplayValue("Hardcoded Stripe key");
    type("Name", "changed");

    fireEvent.click(button("Cancel"));
    // AC-4: leaving sends no save and returns to the agent's Evals tab.
    expect(router.push).toHaveBeenCalledWith(EVALS_TAB);
    expect(api.requests()).toEqual([DRAFT_PATH]);
  });

  it("explains why no case can be drafted from an undecided finding", async () => {
    stubApi({
      [DRAFT_PATH]: () =>
        apiError(409, "finding_undecided", "Accept or dismiss this finding first"),
    });
    renderView(<NewCaseView agentId={AGENT} findingId="finding-1" />);

    // AC-1: the refusal names the missing decision.
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Accept or dismiss this finding first",
    );
    expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
  });
});

// ---- Saved case (AC-16, AC-18) ----

describe("saved eval case", () => {
  function stubSaved(extra: Record<string, Handler> = {}) {
    return stubApi({
      "GET /eval-cases/case-1": () => Response.json(SAVED),
      [`GET /agents/${AGENT}/eval-cases`]: () =>
        Response.json([{ ...SAVED, latest_result: "passed" }]),
      ...extra,
    });
  }

  it("shows the stored case and saves the edits (AC-18)", async () => {
    const api = stubSaved({
      "PUT /eval-cases/case-1": () => Response.json({ ...SAVED, notes: "Edited" }),
    });
    renderView(<EditCaseView agentId={AGENT} caseId="case-1" />);

    // AC-18: the stored name, diff, expectations, switch and notes.
    expect(await screen.findByDisplayValue("stripe-key-leak")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Eval case · stripe-key-leak" })).toBeVisible();
    expect(field("Diff")).toHaveValue(DIFF);
    expect(rowField(1, "Kind")).toHaveValue("must_find");
    expect(rowField(2, "Kind")).toHaveValue("must_not_flag");
    expect(rowField(2, "Start line")).toHaveValue(12);
    expect(rowField(2, "End line")).toHaveValue(13);
    expect(screen.getByRole("switch", { name: "Expect no findings" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(field("Notes")).toHaveValue("From PR 12");
    // The case's result in the latest stored run.
    expect(await screen.findByText("Latest stored run: passed")).toBeVisible();
    fireEvent.click(button("PR meta"));
    // AC-18: the stored PR meta.
    expect(field("PR title")).toHaveValue("Add Stripe");
    expect(field("PR description")).toHaveValue("Wires payments.");

    type("Notes", "Edited");
    fireEvent.click(button("Save"));
    // AC-18: the edits replace the stored case.
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(EVALS_TAB));
    expect(api.bodyOf("PUT /eval-cases/case-1")).toEqual({
      name: SAVED.name,
      input_diff: SAVED.input_diff,
      pr_title: SAVED.pr_title,
      pr_description: SAVED.pr_description,
      expectations: SAVED.expectations,
      expect_no_findings: false,
      notes: "Edited",
      source_finding_id: null,
    });
  });

  it("highlights the selected row's file and lines in the diff view (AC-16)", async () => {
    stubSaved();
    renderView(<EditCaseView agentId={AGENT} caseId="case-1" />);
    await screen.findByDisplayValue("stripe-key-leak");

    // Nothing is highlighted before a row is selected.
    expect(highlighted()).toEqual([]);
    fireEvent.click(row(2));
    // AC-16: the selected row's range (lines 12..13 of src/config.ts) is highlighted.
    expect(highlighted()).toEqual(["12 port: 3000,", "13 };"]);
    fireEvent.focus(rowField(1, "Start line"));
    // AC-16: selecting another row moves the highlight.
    expect(highlighted()).toEqual(['11+  stripeKey: "sk_test_x",']);
  });
});
