import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CiExportInputBody, CiPreview, Repo } from "@devdigest/shared";
import ciMessages from "../../../../../../../../../../messages/en/ci.json";
import commonMessages from "../../../../../../../../../../messages/en/common.json";
import { InstallStep } from "./InstallStep";
import type { InstallStepProps } from "./helpers";

vi.mock("next/navigation", () => ({
  usePathname: () => "/agents/ag1",
  useRouter: () => ({ push: vi.fn() }),
}));

const WORKFLOW = "name: DevDigest Review\n# my edit\n";
const PR_URL = "https://github.com/acme/payments-api/pull/7";

const REPO: Repo = {
  id: "aaaaaaaa-0000-4000-8000-000000000001",
  workspace_id: "w1",
  owner: "acme",
  name: "payments-api",
  full_name: "acme/payments-api",
  default_branch: "main",
  clone_path: null,
  last_polled_at: null,
  created_by: null,
};

function previewFor(over: Partial<CiPreview> = {}): CiPreview {
  return {
    files: [
      { path: ".devdigest/agents/security-reviewer.yaml", contents: "n: 1\n", editable: false },
      { path: ".devdigest/memory.jsonl", contents: "", editable: false },
      { path: ".github/workflows/devdigest-review.yml", contents: WORKFLOW, editable: true },
    ],
    runner: { path: ".devdigest/runner/", file_count: 2, total_bytes: 1_600_000, available: true },
    check_name: "DevDigest Review",
    replaces: null,
    ...over,
  };
}

/** A `CiExport` answer for the PR path. */
const exported = (prUrl: string | null = PR_URL) => ({
  installation: {},
  files: [],
  pr_url: prUrl,
});

const apiError = (status: number, code: string, message: string, details?: unknown) =>
  Response.json({ error: { code, message, details } }, { status });

/** Minimal EventSource: records the streams the export opens and lets a test push server events. */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, ((event: MessageEvent) => void)[]>();
  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  addEventListener(kind: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(kind, [...(this.listeners.get(kind) ?? []), listener]);
  }
  close() {}
  emit(kind: string, payload: unknown) {
    const data = JSON.stringify(payload);
    for (const listener of this.listeners.get(kind) ?? []) listener({ data } as MessageEvent);
  }
}

const logEvent = (seq: number, kind: "info" | "result" | "error", msg: string) => ({
  runId: "op",
  seq,
  kind,
  msg,
  t: "00.0" + seq,
});

interface Api {
  /** Bodies of the export requests, in order. */
  exports: CiExportInputBody[];
}

/** Stubs the API boundary: the token status and the export route. */
function stubApi({
  github = true,
  exportAnswer = (_body: CiExportInputBody): Response | Promise<Response> =>
    Response.json(exported()),
}: {
  github?: boolean;
  exportAnswer?: (body: CiExportInputBody) => Response | Promise<Response>;
} = {}): Api {
  const exports: CiExportInputBody[] = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname === "/settings/secrets-status") {
        return Response.json({ openai: false, anthropic: false, openrouter: true, github });
      }
      if (url.pathname === "/agents/ag1/ci/export" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as CiExportInputBody;
        exports.push(body);
        return exportAnswer(body);
      }
      return Response.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
    }),
  );
  return { exports };
}

function renderInstall(props: Partial<InstallStepProps> = {}) {
  const onClose = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={{ ci: ciMessages, common: commonMessages }}
    >
      <QueryClientProvider client={client}>
        <InstallStep
          agentId="ag1"
          agentName="Security Reviewer"
          repo={REPO}
          triggers={["opened", "synchronize"]}
          postAs="pr_comment"
          workflow={WORKFLOW}
          preview={previewFor()}
          onClose={onClose}
          onLockedChange={vi.fn()}
          {...props}
        />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
  return { onClose };
}

const installButton = () => screen.getByRole("button", { name: "Install" });

beforeEach(() => {
  FakeEventSource.instances = [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('offers "Open a PR with these files" as the default and "Download as zip" (AC-26)', async () => {
  stubApi();
  renderInstall();

  const pr = await screen.findByRole("radio", { name: /Open a PR with these files/ });
  const zip = screen.getByRole("radio", { name: /Download as zip/ });
  expect(pr).toBeChecked();
  expect(pr).toBeEnabled();
  expect(zip).not.toBeChecked();
  expect(
    screen.getByText(
      "DevDigest opens a PR in acme/payments-api titled “Add DevDigest CI review” with the 5 generated files.",
    ),
  ).toBeInTheDocument();

  fireEvent.click(zip);
  expect(zip).toBeChecked();
  expect(pr).not.toBeChecked();
});

it("disables the PR option with a link to the API key settings when no GitHub token is configured, and keeps the zip (AC-32)", async () => {
  stubApi({ github: false });
  renderInstall();

  const pr = await screen.findByRole("radio", { name: /Open a PR with these files/ });
  await waitFor(() => expect(pr).toBeDisabled());
  expect(screen.getByRole("radio", { name: /Download as zip/ })).toBeEnabled();
  expect(screen.getByRole("radio", { name: /Download as zip/ })).toBeChecked();
  expect(screen.getByText("Opening a PR needs a GitHub token.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Add a GitHub token in API keys" })).toHaveAttribute(
    "href",
    "/settings/api-keys",
  );
  expect(installButton()).toBeEnabled();
});

it("keeps Install disabled when the runner bundle is not available (AC-19)", async () => {
  stubApi();
  const runner = { path: ".devdigest/runner/", file_count: 0, total_bytes: 0, available: false };
  renderInstall({ preview: previewFor({ runner }) });

  await screen.findByRole("radio", { name: /Open a PR with these files/ });
  expect(installButton()).toBeDisabled();
});

it("names the agent a replacement would remove and enables Install only after the user confirms (AC-7)", async () => {
  const api = stubApi();
  renderInstall({
    preview: previewFor({ replaces: { agent_id: "ag2", agent_name: "Style Reviewer" } }),
  });

  const notice = await screen.findByRole("group", { name: "This replaces Style Reviewer" });
  expect(
    within(notice).getByText(
      "acme/payments-api already runs Style Reviewer in CI. Installing replaces it.",
    ),
  ).toBeInTheDocument();
  expect(installButton()).toBeDisabled();

  fireEvent.click(
    within(notice).getByRole("checkbox", { name: "Replace Style Reviewer in acme/payments-api" }),
  );
  expect(installButton()).toBeEnabled();
  fireEvent.click(installButton());

  await waitFor(() => expect(api.exports).toHaveLength(1));
  expect(api.exports[0]?.confirm_replace).toBe(true);
});

it("asks for the confirmation when the server reports a replacement the preview did not know (AC-7)", async () => {
  const api = stubApi({
    exportAnswer: (body) =>
      body.confirm_replace
        ? Response.json(exported())
        : apiError(409, "replace_not_confirmed", "Confirm the replacement.", {
            agent_id: "ag2",
            agent_name: "Style Reviewer",
          }),
  });
  renderInstall();
  await screen.findByRole("radio", { name: /Open a PR/ });

  fireEvent.click(installButton());

  const notice = await screen.findByRole("group", { name: "This replaces Style Reviewer" });
  expect(installButton()).toBeDisabled();
  fireEvent.click(within(notice).getByRole("checkbox"));
  fireEvent.click(installButton());
  await waitFor(() => expect(api.exports).toHaveLength(2));
  expect(api.exports[1]?.confirm_replace).toBe(true);
  expect(await screen.findByRole("link", { name: "Open the pull request" })).toBeInTheDocument();
});

it("shows the steps in a live log while the PR is installed, then the pull request link (AC-68, AC-28)", async () => {
  let finish: (response: Response) => void = () => {};
  const api = stubApi({
    exportAnswer: () => new Promise<Response>((resolve) => (finish = resolve)),
  });
  const { onClose } = renderInstall();
  await screen.findByRole("radio", { name: /Open a PR/ });

  fireEvent.click(installButton());

  await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
  await waitFor(() => expect(api.exports).toHaveLength(1));
  expect(api.exports[0]).toMatchObject({
    action: "open_pr",
    repo_id: REPO.id,
    target: "gha",
    post_as: "pr_comment",
    triggers: ["opened", "synchronize"],
    workflow: WORKFLOW,
    confirm_replace: false,
  });
  FakeEventSource.instances[0]!.emit(
    "info",
    logEvent(1, "info", "Committing files to devdigest/ci"),
  );
  const log = await screen.findByRole("log", { name: "Installation log" });
  expect(within(log).getByText("Committing files to devdigest/ci")).toBeInTheDocument();
  expect(within(log).getByText("Running")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Installing…" })).toBeDisabled();

  finish(Response.json(exported()));

  const link = await screen.findByRole("link", { name: "Open the pull request" });
  expect(link).toHaveAttribute("href", PR_URL);
  expect(screen.getByText("Pull request ready")).toBeInTheDocument();
  expect(within(log).getByText("Committing files to devdigest/ci")).toBeInTheDocument();
  expect(within(log).queryByText("Running")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("does not show a pull request link that is not on GitHub", async () => {
  stubApi({ exportAnswer: () => Response.json(exported("javascript:alert(1)")) });
  renderInstall();
  await screen.findByRole("radio", { name: /Open a PR/ });

  fireEvent.click(installButton());

  expect(await screen.findByText("Pull request ready")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Open the pull request" })).not.toBeInTheDocument();
});

it("sends one request when Install is clicked twice quickly", async () => {
  const api = stubApi({
    exportAnswer: () => new Promise<Response>(() => {}),
  });
  renderInstall();
  await screen.findByRole("radio", { name: /Open a PR/ });

  fireEvent.click(installButton());
  fireEvent.click(installButton());
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(api.exports).toHaveLength(1);
});

it("lists each broken workflow rule and keeps the user's text for another try (AC-27)", async () => {
  const api = stubApi({
    exportAnswer: () =>
      apiError(422, "workflow_rules", "The workflow breaks the DevDigest safety rules.", [
        {
          rule: "no_pull_request_target",
          message: "The workflow must not use pull_request_target.",
        },
        { rule: "pinned_actions", message: "Every external action must be pinned." },
      ]),
  });
  renderInstall();
  await screen.findByRole("radio", { name: /Open a PR/ });

  fireEvent.click(installButton());

  const alert = await screen.findByRole("alert");
  expect(
    within(alert).getByText("The workflow breaks the DevDigest safety rules"),
  ).toBeInTheDocument();
  const items = within(alert).getAllByRole("listitem");
  expect(items.map((item) => item.textContent)).toEqual([
    "The workflow must not use pull_request_target.",
    "Every external action must be pinned.",
  ]);
  expect(within(alert).getByText(/Go back to Preview/)).toBeInTheDocument();
  await waitFor(() => expect(installButton()).toBeEnabled());
  fireEvent.click(installButton());
  await waitFor(() => expect(api.exports).toHaveLength(2));
  expect(api.exports[1]?.workflow).toBe(WORKFLOW);
});

it("refuses the zip the same way and saves nothing when the workflow breaks a rule (AC-27)", async () => {
  stubApi({
    exportAnswer: () =>
      apiError(422, "workflow_rules", "broken", [{ rule: "valid_yaml", message: "Not YAML." }]),
  });
  const createObjectURL = vi.fn();
  const original = URL.createObjectURL;
  URL.createObjectURL = createObjectURL;
  try {
    renderInstall();
    fireEvent.click(await screen.findByRole("radio", { name: /Download as zip/ }));

    fireEvent.click(installButton());

    expect(await screen.findByText("Not YAML.")).toBeInTheDocument();
    expect(createObjectURL).not.toHaveBeenCalled();
  } finally {
    URL.createObjectURL = original;
  }
});

it("explains the missing workflow scope and offers the zip instead (AC-31)", async () => {
  stubApi({
    exportAnswer: () => apiError(422, "workflow_scope_required", "GitHub refused the workflow."),
  });
  renderInstall();
  await screen.findByRole("radio", { name: /Open a PR/ });

  fireEvent.click(installButton());

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(/needs the workflow scope \(classic token\)/);
  expect(alert).toHaveTextContent(/“Workflows: write” permission \(fine-grained token\)/);
  fireEvent.click(within(alert).getByRole("button", { name: "Download as zip instead" }));

  expect(screen.getByRole("radio", { name: /Download as zip/ })).toBeChecked();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("tells the user to add a token and offers the zip when the server finds none (AC-32)", async () => {
  stubApi({ exportAnswer: () => apiError(422, "github_token_missing", "No token.") });
  renderInstall();
  await screen.findByRole("radio", { name: /Open a PR/ });

  fireEvent.click(installButton());

  const alert = await screen.findByRole("alert");
  expect(
    within(alert).getByRole("link", { name: "Add a GitHub token in API keys" }),
  ).toHaveAttribute("href", "/settings/api-keys");
  fireEvent.click(within(alert).getByRole("button", { name: "Download as zip instead" }));
  expect(screen.getByRole("radio", { name: /Download as zip/ })).toBeChecked();
});

it("shows GitHub's message, stays on Install and does not finish after another failure (AC-34)", async () => {
  const api = stubApi({
    exportAnswer: () => apiError(502, "external_service_error", "Reference update failed"),
  });
  renderInstall();
  await screen.findByRole("radio", { name: /Open a PR/ });

  fireEvent.click(installButton());

  expect(await screen.findByRole("alert")).toHaveTextContent("Reference update failed");
  expect(screen.queryByRole("link", { name: "Open the pull request" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Done" })).not.toBeInTheDocument();
  await waitFor(() => expect(installButton()).toBeEnabled());
  fireEvent.click(installButton());
  await waitFor(() => expect(api.exports).toHaveLength(2));
  expect(api.exports[1]?.workflow).toBe(WORKFLOW);
});

it("downloads the zip with the edited workflow and says so (AC-30)", async () => {
  const api = stubApi({
    exportAnswer: () =>
      new Response(new Uint8Array([80, 75, 3, 4]), {
        status: 200,
        headers: { "content-type": "application/zip" },
      }),
  });
  const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  const created: Blob[] = [];
  URL.createObjectURL = (blob: Blob) => {
    created.push(blob);
    return "blob:devdigest/1";
  };
  URL.revokeObjectURL = () => {};
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  try {
    renderInstall();
    fireEvent.click(await screen.findByRole("radio", { name: /Download as zip/ }));

    fireEvent.click(installButton());

    expect(
      await screen.findByText(
        "The zip was downloaded. Add the files to acme/payments-api yourself.",
      ),
    ).toBeInTheDocument();
    expect(api.exports[0]).toMatchObject({ action: "files", workflow: WORKFLOW });
    expect(created).toHaveLength(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(FakeEventSource.instances).toHaveLength(0);
    expect(screen.queryByRole("log")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
  } finally {
    URL.createObjectURL = original.create;
    URL.revokeObjectURL = original.revoke;
    click.mockRestore();
  }
});
