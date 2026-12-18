import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CiPreview, CiPreviewInputBody, Repo } from "@devdigest/shared";
import ciMessages from "../../../../../../../../../../messages/en/ci.json";
import commonMessages from "../../../../../../../../../../messages/en/common.json";
import { RepoProvider } from "@/lib/repo-context";
import { ExportWizard, type ExportWizardProps } from "./ExportWizard";

vi.mock("next/navigation", () => ({
  usePathname: () => "/agents/ag1",
  useRouter: () => ({ push: vi.fn() }),
}));

const REPO_A = "aaaaaaaa-0000-4000-8000-000000000001";
const REPO_B = "bbbbbbbb-0000-4000-8000-000000000002";
const WORKFLOW_PATH = ".github/workflows/devdigest-review.yml";
const WORKFLOW = "name: DevDigest Review\non:\n  pull_request:\n    types: [opened, synchronize]\n";

const repo = (id: string, full_name: string): Repo => ({
  id,
  workspace_id: "w1",
  owner: full_name.split("/")[0]!,
  name: full_name.split("/")[1]!,
  full_name,
  default_branch: "main",
  clone_path: null,
  last_polled_at: null,
  created_by: null,
});

const REPOS = [repo(REPO_A, "acme/payments-api"), repo(REPO_B, "acme/web")];

function previewFor(over: Partial<CiPreview> = {}, workflow = WORKFLOW): CiPreview {
  return {
    files: [
      {
        path: ".devdigest/agents/security-reviewer.yaml",
        contents: "name: Security\n",
        editable: false,
      },
      { path: ".devdigest/skills/secret-leakage.md", contents: "# Secrets\n", editable: false },
      { path: ".devdigest/memory.jsonl", contents: "", editable: false },
      { path: WORKFLOW_PATH, contents: workflow, editable: true },
    ],
    runner: { path: ".devdigest/runner/", file_count: 3, total_bytes: 1_600_000, available: true },
    check_name: "DevDigest Review",
    replaces: null,
    ...over,
  };
}

interface Api {
  /** Bodies of the preview requests, in order. */
  previews: CiPreviewInputBody[];
  /** Bodies of the export requests, in order. */
  exports: Record<string, unknown>[];
}

/** Stubs the API boundary: the repository list and the preview route. */
function stubApi({
  repos = REPOS,
  preview = (_body: CiPreviewInputBody) => Response.json(previewFor()),
  exportAnswer = () => Response.json({ installation: {}, files: [], pr_url: null }),
}: {
  repos?: Repo[];
  preview?: (body: CiPreviewInputBody) => Response | Promise<Response>;
  exportAnswer?: () => Response | Promise<Response>;
} = {}): Api {
  const previews: CiPreviewInputBody[] = [];
  const exports: Record<string, unknown>[] = [];
  // The PR path opens a progress stream; the Install step tests do not read it.
  vi.stubGlobal(
    "EventSource",
    class {
      addEventListener() {}
      close() {}
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname === "/repos") return Response.json(repos);
      if (url.pathname === "/agents/ag1/ci/preview" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as CiPreviewInputBody;
        previews.push(body);
        return preview(body);
      }
      if (url.pathname === "/agents/ag1/ci/export" && init?.method === "POST") {
        exports.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return exportAnswer();
      }
      return Response.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
    }),
  );
  return { previews, exports };
}

function renderWizard(props: Partial<ExportWizardProps> = {}) {
  const onClose = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={{ ci: ciMessages, common: commonMessages }}
    >
      <QueryClientProvider client={client}>
        <RepoProvider>
          <ExportWizard agentId="ag1" agentName="Security Reviewer" onClose={onClose} {...props} />
        </RepoProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
  return { onClose };
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("opens with the four steps and Continue, and no Back on the first step (AC-3)", async () => {
  stubApi();
  renderWizard();

  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("Export to CI")).toBeInTheDocument();
  expect(
    within(dialog).getByText("Run Security Reviewer automatically on pull requests"),
  ).toBeInTheDocument();
  for (const label of ["Target", "Preview", "Configure", "Install"]) {
    expect(within(dialog).getByText(label)).toBeInTheDocument();
  }
  expect(within(dialog).getByRole("button", { name: "Continue" })).toBeInTheDocument();
  expect(within(dialog).queryByRole("button", { name: "Back" })).not.toBeInTheDocument();
});

it('offers GitHub Actions as the only target and shows the others as "Coming soon" (AC-4)', async () => {
  stubApi();
  renderWizard();

  const github = await screen.findByRole("button", { name: /GitHub Actions/ });
  expect(github).toBeEnabled();
  expect(github).toHaveAttribute("aria-pressed", "true");
  for (const name of ["CircleCI", "Jenkins", "Generic CLI"]) {
    const card = screen.getByRole("button", { name: new RegExp(name) });
    expect(card).toBeDisabled();
    expect(within(card).getByText("Coming soon")).toBeInTheDocument();
  }
});

it("lets the user choose among the repositories added to DevDigest, with the active one preselected (AC-5)", async () => {
  localStorage.setItem("dd-repo", REPO_B);
  stubApi();
  renderWizard();

  const select = await screen.findByRole("combobox", { name: "Target repository" });
  await waitFor(() => expect(select).toHaveValue(REPO_B));
  const options = within(select)
    .getAllByRole("option")
    .map((o) => o.textContent);
  expect(options).toEqual(["acme/payments-api", "acme/web"]);
});

it("preselects the repository the caller names over the active one (AC-5, Update CI config)", async () => {
  localStorage.setItem("dd-repo", REPO_B);
  stubApi();
  renderWizard({ initialRepoId: REPO_A });

  const select = await screen.findByRole("combobox", { name: "Target repository" });
  await waitFor(() => expect(select).toHaveValue(REPO_A));
});

it('shows "Add a repository first" with a link to the add-repository page and keeps Continue disabled when there are no repositories (AC-6)', async () => {
  stubApi({ repos: [] });
  renderWizard();

  const link = await screen.findByRole("link", { name: "Add a repository first" });
  expect(link).toHaveAttribute("href", "/onboarding");
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
});

/** Continue from Target and wait for the generated files of the Preview step. */
async function openPreview() {
  const next = await screen.findByRole("button", { name: "Continue" });
  await waitFor(() => expect(next).toBeEnabled());
  fireEvent.click(next);
  return screen.findByRole("list", { name: "FILES TO CREATE" });
}

it("asks for the files with the default choices and lists them when the Preview step opens (AC-8, AC-21, AC-22)", async () => {
  const api = stubApi();
  renderWizard();

  await waitFor(() => expect(screen.getByRole("combobox")).toHaveValue(REPO_A));
  const files = await openPreview();

  expect(api.previews).toEqual([
    { repo_id: REPO_A, triggers: ["opened", "synchronize"], post_as: "github_review" },
  ]);
  for (const path of [
    ".devdigest/agents/security-reviewer.yaml",
    ".devdigest/skills/secret-leakage.md",
    ".devdigest/memory.jsonl",
    WORKFLOW_PATH,
  ]) {
    expect(within(files).getByText(path)).toBeInTheDocument();
  }
});

it("shows the runner bundle as one entry with its file count and total size (AC-8)", async () => {
  stubApi();
  renderWizard();
  const files = await openPreview();

  const runner = within(files).getByText(".devdigest/runner/").closest("li")!;
  expect(runner).toHaveTextContent("3 files · 1.6 MB");
  expect(within(files).queryByText("Runner bundle not found")).not.toBeInTheDocument();
});

it("shows the workflow in an editable field and the other files read-only, and keeps the edits (AC-10)", async () => {
  stubApi();
  renderWizard();
  const files = await openPreview();

  const editor = screen.getByRole("textbox", { name: "Workflow file" });
  expect(editor).toHaveValue(WORKFLOW);
  expect(screen.getByText("editable")).toBeInTheDocument();
  fireEvent.change(editor, { target: { value: `${WORKFLOW}# my change\n` } });

  fireEvent.click(
    within(files).getByRole("button", { name: ".devdigest/agents/security-reviewer.yaml" }),
  );
  expect(screen.queryByRole("textbox", { name: "Workflow file" })).not.toBeInTheDocument();
  expect(screen.getByText("name: Security", { exact: false })).toBeInTheDocument();
  expect(screen.getByText("read-only")).toBeInTheDocument();

  fireEvent.click(within(files).getByRole("button", { name: WORKFLOW_PATH }));
  expect(screen.getByRole("textbox", { name: "Workflow file" })).toHaveValue(
    `${WORKFLOW}# my change\n`,
  );
});

it("names the check to make required in branch protection, as the server returned it (AC-17)", async () => {
  stubApi({ preview: () => Response.json(previewFor({ check_name: "Review Gate" })) });
  renderWizard();
  await openPreview();

  expect(screen.getByText("Review Gate")).toBeInTheDocument();
  expect(
    screen.getByText(/make this check required in your branch protection or ruleset/),
  ).toBeInTheDocument();
});

it('says "Runner bundle not found" when the runner is not available (AC-19)', async () => {
  const unavailable = previewFor({
    runner: { path: ".devdigest/runner/", file_count: 0, total_bytes: 0, available: false },
  });
  stubApi({ preview: () => Response.json(unavailable) });
  renderWizard();
  const files = await openPreview();

  expect(within(files).getByText("Runner bundle not found")).toBeInTheDocument();
  expect(within(files).queryByText(/files? ·/)).not.toBeInTheDocument();
});

it("shows why the files could not be generated and generates them again on Try again", async () => {
  let attempts = 0;
  stubApi({
    preview: () => {
      attempts += 1;
      return attempts === 1
        ? Response.json(
            { error: { code: "agent_not_eligible", message: "CI runs only OpenRouter agents." } },
            { status: 422 },
          )
        : Response.json(previewFor());
    },
  });
  renderWizard();
  const next = await screen.findByRole("button", { name: "Continue" });
  await waitFor(() => expect(next).toBeEnabled());
  fireEvent.click(next);

  expect(await screen.findByRole("alert")).toHaveTextContent("CI runs only OpenRouter agents.");
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("list", { name: "FILES TO CREATE" })).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
});

it("shows Generating… and keeps Continue disabled while the files are generated", async () => {
  let release: (response: Response) => void = () => {};
  const held = new Promise<Response>((resolve) => (release = resolve));
  stubApi({ preview: () => held });
  renderWizard();
  const next = await screen.findByRole("button", { name: "Continue" });
  await waitFor(() => expect(next).toBeEnabled());
  fireEvent.click(next);

  expect(await screen.findByText("Generating…")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();

  release(Response.json(previewFor()));
  expect(await screen.findByRole("list", { name: "FILES TO CREATE" })).toBeInTheDocument();
  expect(screen.queryByText("Generating…")).not.toBeInTheDocument();
});

it("goes Back to the previous step and forward again without generating the files twice (AC-3)", async () => {
  const api = stubApi();
  renderWizard();
  await openPreview();

  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("combobox", { name: "Target repository" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Back" })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(await screen.findByRole("list", { name: "FILES TO CREATE" })).toBeInTheDocument();
  expect(api.previews).toHaveLength(1);
});

/** Continue from Preview to the Configure step. */
async function openConfigure() {
  await openPreview();
  const next = screen.getByRole("button", { name: "Continue" });
  await waitFor(() => expect(next).toBeEnabled());
  fireEvent.click(next);
  await screen.findByText("Trigger");
}

it("offers opened and synchronize on and reopened off, and regenerates when a trigger is switched (AC-21)", async () => {
  const api = stubApi();
  renderWizard();
  await openConfigure();

  expect(
    screen.getByRole("button", { name: "pull_request:opened", pressed: true }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "pull_request:synchronize", pressed: true }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "pull_request:reopened", pressed: false }),
  ).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "pull_request:reopened" }));
  await waitFor(() => expect(api.previews).toHaveLength(2));
  expect(api.previews[1]?.triggers).toEqual(["opened", "synchronize", "reopened"]);
});

it("keeps Continue disabled while no trigger is selected (AC-21)", async () => {
  stubApi();
  renderWizard();
  await openConfigure();
  const next = screen.getByRole("button", { name: "Continue" });
  await waitFor(() => expect(next).toBeEnabled());

  fireEvent.click(screen.getByRole("button", { name: "pull_request:opened" }));
  fireEvent.click(screen.getByRole("button", { name: "pull_request:synchronize" }));

  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
});

it('offers "Post results as" with GitHub review by default and sends the chosen value (AC-22)', async () => {
  const api = stubApi();
  renderWizard();
  await openConfigure();

  expect(screen.getByRole("radio", { name: /GitHub review/ })).toBeChecked();
  expect(screen.getByRole("radio", { name: "PR comment" })).not.toBeChecked();
  expect(screen.getByRole("radio", { name: "None (exit code only)" })).not.toBeChecked();

  fireEvent.click(screen.getByRole("radio", { name: "PR comment" }));
  await waitFor(() => expect(api.previews).toHaveLength(2));
  expect(api.previews[1]?.post_as).toBe("pr_comment");

  fireEvent.click(screen.getByRole("radio", { name: "None (exit code only)" }));
  await waitFor(() => expect(api.previews).toHaveLength(3));
  expect(api.previews[2]?.post_as).toBe("none");
});

it('explains how to block merges with "Fail CI on" and a required check, with no block-merge toggle (AC-23)', async () => {
  stubApi();
  renderWizard();
  await openConfigure();

  expect(screen.getByRole("note")).toHaveTextContent(
    /Fail CI on.*CI tab.*required status check.*DevDigest Review.*ruleset or branch protection/,
  );
  expect(screen.queryByText("Block merge on findings")).not.toBeInTheDocument();
  expect(screen.queryByRole("switch")).not.toBeInTheDocument();
});

it("lists the expected secrets with OPENROUTER_API_KEY to check manually and GITHUB_TOKEN from GitHub Actions, without asking GitHub (AC-24)", async () => {
  const fetchSpy = () => vi.mocked(globalThis.fetch as unknown as (url: string) => unknown);
  stubApi();
  renderWizard();
  await openConfigure();

  const keyRow = screen.getByText("OPENROUTER_API_KEY").closest("li")!;
  expect(within(keyRow).getByText("check manually")).toBeInTheDocument();
  const tokenRow = screen.getByText("GITHUB_TOKEN").closest("li")!;
  expect(within(tokenRow).getByText("provided by GitHub Actions")).toBeInTheDocument();

  const paths = fetchSpy().mock.calls.map((call) => new URL(String(call[0])).pathname);
  expect(paths.filter((path) => path.includes("secret"))).toEqual([]);
});

/** A preview whose workflow lists the requested triggers, so a regeneration is visible. */
const previewByTriggers = (body: CiPreviewInputBody) =>
  Response.json(previewFor({}, `types: [${(body.triggers ?? []).join(", ")}]\n`));

/** Edit the workflow on Preview, then go to Configure. */
async function editWorkflowThenOpenConfigure() {
  const files = await openPreview();
  fireEvent.change(screen.getByRole("textbox", { name: "Workflow file" }), {
    target: { value: "types: [opened, synchronize]\n# my edit\n" },
  });
  const next = screen.getByRole("button", { name: "Continue" });
  fireEvent.click(next);
  await screen.findByText("Trigger");
  return files;
}

it("asks before discarding the user's edits when a choice changes, and keeps them on Keep my edits (AC-20)", async () => {
  const api = stubApi({ preview: previewByTriggers });
  renderWizard();
  await editWorkflowThenOpenConfigure();

  fireEvent.click(screen.getByRole("button", { name: "pull_request:reopened" }));

  const ask = await screen.findByRole("group", { name: "Discard your edits?" });
  expect(api.previews).toHaveLength(1);
  fireEvent.click(within(ask).getByRole("button", { name: "Keep my edits" }));

  expect(screen.queryByRole("group", { name: "Discard your edits?" })).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "pull_request:reopened", pressed: false }),
  ).toBeInTheDocument();
  expect(api.previews).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("textbox", { name: "Workflow file" })).toHaveValue(
    "types: [opened, synchronize]\n# my edit\n",
  );
});

it("regenerates the workflow from the new choice when the user discards their edits (AC-20)", async () => {
  const api = stubApi({ preview: previewByTriggers });
  renderWizard();
  await editWorkflowThenOpenConfigure();

  fireEvent.click(screen.getByRole("button", { name: "pull_request:reopened" }));
  fireEvent.click(await screen.findByRole("button", { name: "Discard my edits" }));

  await waitFor(() => expect(api.previews).toHaveLength(2));
  expect(api.previews[1]?.triggers).toEqual(["opened", "synchronize", "reopened"]);
  expect(
    screen.getByRole("button", { name: "pull_request:reopened", pressed: true }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("group", { name: "Discard your edits?" })).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("textbox", { name: "Workflow file" })).toHaveValue(
    "types: [opened, synchronize, reopened]\n",
  );
});

it("regenerates without asking when the user did not edit the workflow (AC-20)", async () => {
  const api = stubApi({ preview: previewByTriggers });
  renderWizard();
  await openConfigure();

  fireEvent.click(screen.getByRole("button", { name: "pull_request:reopened" }));

  await waitFor(() => expect(api.previews).toHaveLength(2));
  expect(screen.queryByRole("group", { name: "Discard your edits?" })).not.toBeInTheDocument();
});

it("uses the answer to the newest choice when an older request answers later", async () => {
  const releases: ((response: Response) => void)[] = [];
  let calls = 0;
  stubApi({
    preview: (body) => {
      calls += 1;
      if (calls === 1) return previewByTriggers(body); // the first generation, on Preview
      return new Promise<Response>((resolve) => releases.push(resolve));
    },
  });
  renderWizard();
  await openConfigure();

  fireEvent.click(screen.getByRole("button", { name: "pull_request:reopened" })); // request 2
  fireEvent.click(screen.getByRole("radio", { name: "PR comment" })); // request 3
  await waitFor(() => expect(releases).toHaveLength(2));
  releases[1]!(Response.json(previewFor({}, "newest\n")));
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());
  releases[0]!(Response.json(previewFor({}, "older\n")));
  await new Promise((resolve) => setTimeout(resolve, 20));

  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("textbox", { name: "Workflow file" })).toHaveValue("newest\n");
});

it("does not accept edits to the workflow while it is regenerated, so the answer cannot overwrite them (AC-20)", async () => {
  let release: (response: Response) => void = () => {};
  let calls = 0;
  stubApi({
    preview: (body) => {
      calls += 1;
      if (calls === 1) return previewByTriggers(body);
      return new Promise<Response>((resolve) => (release = resolve));
    },
  });
  renderWizard();
  await openConfigure();

  fireEvent.click(screen.getByRole("button", { name: "pull_request:reopened" })); // request 2, held
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  const editor = screen.getByRole("textbox", { name: "Workflow file" });
  expect(editor).toHaveAttribute("readonly");

  await waitFor(() => expect(calls).toBe(2));
  release(Response.json(previewFor({}, "types: [opened, synchronize, reopened]\n")));
  await waitFor(() => expect(screen.queryByText("Generating…")).not.toBeInTheDocument());
  expect(editor).not.toHaveAttribute("readonly");
  expect(editor).toHaveValue("types: [opened, synchronize, reopened]\n");
});

/** Continue to the Install step. */
async function openInstall() {
  await openConfigure();
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  return screen.findByRole("button", { name: "Install" });
}

it("hands the chosen repository, options and the edited workflow to the Install step, which sends them", async () => {
  const api = stubApi({ preview: previewByTriggers });
  renderWizard();
  await openConfigure();
  fireEvent.click(screen.getByRole("radio", { name: "PR comment" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));

  fireEvent.click(await screen.findByRole("button", { name: "Install" }));
  await waitFor(() => expect(api.exports).toHaveLength(1));
  expect(api.exports[0]).toMatchObject({
    repo_id: REPO_A,
    action: "open_pr",
    triggers: ["opened", "synchronize"],
    post_as: "pr_comment",
    workflow: "types: [opened, synchronize]\n",
  });
  expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
});

it("keeps Back for a refused install, which keeps the user's choices for a retry", async () => {
  const api = stubApi({
    preview: previewByTriggers,
    exportAnswer: () =>
      Response.json(
        { error: { code: "github_token_missing", message: "No token." } },
        { status: 422 },
      ),
  });
  renderWizard();
  await openConfigure();
  fireEvent.click(screen.getByRole("radio", { name: "PR comment" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.click(await screen.findByRole("button", { name: "Install" }));
  await screen.findByRole("alert");
  expect(api.exports).toHaveLength(1);

  expect(screen.getByRole("button", { name: "Back" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("radio", { name: "PR comment" })).toBeChecked();
});

it("disables Back while the install runs, so a second export cannot start", async () => {
  let release: (response: Response) => void = () => {};
  const api = stubApi({
    exportAnswer: () => new Promise<Response>((resolve) => (release = resolve)),
  });
  renderWizard();
  fireEvent.click(await openInstall());
  await waitFor(() => expect(api.exports).toHaveLength(1));

  expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("button", { name: "Installing…" })).toBeInTheDocument();
  expect(api.exports).toHaveLength(1);

  release(Response.json({ installation: {}, files: [], pr_url: null }));
  await screen.findByRole("button", { name: "Done" });
});

it("disables Back after the install finished, so it cannot be exported a second time", async () => {
  const api = stubApi();
  renderWizard();
  fireEvent.click(await openInstall());
  await screen.findByRole("button", { name: "Done" });

  expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Install" })).not.toBeInTheDocument();
  expect(api.exports).toHaveLength(1);
});

it("generates the files again for another repository chosen after going Back, even while the first request still runs", async () => {
  const releases: ((response: Response) => void)[] = [];
  const api = stubApi({
    preview: () => new Promise<Response>((resolve) => releases.push(resolve)),
  });
  renderWizard();
  const next = await screen.findByRole("button", { name: "Continue" });
  await waitFor(() => expect(next).toBeEnabled());
  fireEvent.click(next);
  await waitFor(() => expect(releases).toHaveLength(1));

  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Target repository" }), {
    target: { value: REPO_B },
  });
  await waitFor(() => expect(api.previews).toHaveLength(2));
  expect(api.previews[1]?.repo_id).toBe(REPO_B);

  releases[1]!(Response.json(previewFor({}, "for repo b\n")));
  releases[0]!(Response.json(previewFor({}, "for repo a\n")));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() =>
    expect(screen.getByRole("textbox", { name: "Workflow file" })).toBeInTheDocument(),
  );
  expect(screen.getByRole("textbox", { name: "Workflow file" })).toHaveValue("for repo b\n");
});
