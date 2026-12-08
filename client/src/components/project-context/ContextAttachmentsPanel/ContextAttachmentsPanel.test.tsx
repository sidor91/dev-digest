import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import type {
  ContextAttachment,
  ProjectContextDocument,
  ProjectContextList,
  Repo,
} from "@devdigest/shared";
import messages from "../../../../messages/en/context.json";
import { RepoProvider, useActiveRepo } from "@/lib/repo-context";
import { useSaveSkillContext, useSkillContext } from "@/lib/hooks/project-context";
import { ContextAttachmentsPanel, useAttachmentsDraft } from ".";

vi.mock("next/navigation", () => ({ usePathname: () => "/skills" }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const SKILL_ID = "5ce1a000-0000-4000-8000-000000000001";
const REPO_A = "aaaaaaaa-0000-4000-8000-000000000001";
const REPO_B = "bbbbbbbb-0000-4000-8000-000000000002";
const PATTERN = "**/{specs,docs,insights}/**/*.md **/INSIGHTS.md";

function repo(id: string, name: string): Repo {
  return {
    id,
    workspace_id: "w",
    owner: "acme",
    name,
    full_name: `acme/${name}`,
    default_branch: "main",
    clone_path: null,
    last_polled_at: null,
    created_by: null,
  };
}

function doc(
  path: string,
  tokens: number | null,
  type: ProjectContextDocument["type"] = null,
): ProjectContextDocument {
  const slash = path.lastIndexOf("/");
  return {
    path,
    name: path.slice(slash + 1),
    folder: slash < 0 ? "" : path.slice(0, slash),
    type,
    bytes: 100,
    tokens,
    used_by: 0,
  };
}

const API_DOC = "docs/adr/0001-api.md";
const LEDGER = "specs/payments/ledger.md";
const INSIGHTS = "INSIGHTS.md";
const GUIDE_B = "docs/b-guide.md";

const documentsByRepo: Record<string, ProjectContextDocument[]> = {
  [REPO_A]: [doc(API_DOC, 1200, "docs"), doc(LEDGER, 800, "specs"), doc(INSIGHTS, 50, "insights")],
  [REPO_B]: [doc(GUIDE_B, 300, "docs"), doc("specs/b-spec.md", 40, "specs")],
};

function list(repoId: string, limit = 16000): ProjectContextList {
  const documents = documentsByRepo[repoId]!;
  return {
    status: "ready",
    pattern: PATTERN,
    limit_tokens: limit,
    scanned_at: "2026-12-06T10:00:00.000Z",
    files: documents.length,
    tokens_total: documents.reduce((sum, d) => sum + (d.tokens ?? 0), 0),
    documents,
  };
}

interface Call {
  method: string;
  path: string;
  body?: string;
}

/** Stubs repos, both repositories' lists, documents, and the skill's attachment read and replace. */
function stubApi({
  saved = [] as ContextAttachment[],
  limit = 16000,
  put,
}: {
  saved?: ContextAttachment[];
  limit?: number;
  put?: (body: { attachments: ContextAttachment[] }) => Response | Promise<Response>;
} = {}) {
  const calls: Call[] = [];
  let stored = saved;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const method = init?.method ?? "GET";
      calls.push({
        method,
        path: url.pathname,
        body: init?.body == null ? undefined : String(init.body),
      });
      if (url.pathname === "/repos")
        return Response.json([repo(REPO_A, "payments"), repo(REPO_B, "billing")]);
      const repoMatch = url.pathname.match(/^\/repos\/([^/]+)\/context(\/document)?$/);
      if (repoMatch && !repoMatch[2]) return Response.json(list(repoMatch[1]!, limit));
      if (repoMatch) {
        const path = url.searchParams.get("path")!;
        return Response.json({ path, content: `# ${path}\n\nRule text.`, tokens: 5 });
      }
      if (url.pathname === `/skills/${SKILL_ID}/context`) {
        if (method === "PUT") {
          const body = JSON.parse(String(init!.body)) as { attachments: ContextAttachment[] };
          if (put) return put(body);
          stored = body.attachments;
        }
        return Response.json({ attachments: stored });
      }
      return Response.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
    }),
  );
  return { calls, puts: () => calls.filter(({ method }) => method === "PUT") };
}

function Panel() {
  const saved = useSkillContext(SKILL_ID);
  const save = useSaveSkillContext(SKILL_ID);
  if (!saved.data) return null;
  return <LoadedPanel saved={saved.data.attachments} save={save} />;
}

function LoadedPanel(props: {
  saved: ContextAttachment[];
  save: ReturnType<typeof useSaveSkillContext>;
}) {
  const draft = useAttachmentsDraft(props.saved, props.save);
  return <ContextAttachmentsPanel draft={draft} />;
}

/** Switches the active repository the way the shell's repo picker does. */
function RepoSwitch() {
  const { setRepoId } = useActiveRepo();
  return (
    <button type="button" onClick={() => setRepoId(REPO_B)}>
      Switch to billing
    </button>
  );
}

function renderPanel(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const ui = (mounted: boolean) => (
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ context: messages }}>
      <QueryClientProvider client={client}>
        <RepoProvider>
          <RepoSwitch />
          {mounted && <Panel />}
        </RepoProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>
  );
  const view = render(ui(true));
  return { ...view, client, remount: (mounted: boolean) => view.rerender(ui(mounted)) };
}

const a = (path: string): ContextAttachment => ({ repo_id: REPO_A, path });
const b = (path: string): ContextAttachment => ({ repo_id: REPO_B, path });
const row = (path: string) => within(screen.getByRole("listitem", { name: path }));
const checkbox = (path: string) => screen.getByRole("checkbox", { name: `Attach ${path}` });
const rowNames = () =>
  within(screen.getByRole("list", { name: "Project documents" }))
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));

function moveUp(path: string) {
  fireEvent.click(screen.getByLabelText(`Actions for ${path}`));
  fireEvent.click(screen.getByRole("button", { name: `Move ${path} up` }));
}

it("keeps check, uncheck and reorder in a draft and saves the ordered list with one PUT (AC-14)", async () => {
  const api = stubApi({ saved: [a(LEDGER), b(GUIDE_B), a(API_DOC)] });
  renderPanel();

  expect(await screen.findByRole("checkbox", { name: `Attach ${LEDGER}` })).toBeChecked();
  expect(screen.getByText("2 of 3 attached")).toBeInTheDocument();
  expect(rowNames()).toEqual([LEDGER, API_DOC, INSIGHTS]);
  expect(row(LEDGER).getByText("specs", { selector: "[data-doc-type]" })).toBeInTheDocument();
  expect(row(LEDGER).getByText("800 tokens")).toBeInTheDocument();
  expect(row(LEDGER).getByRole("button", { name: `Preview ${LEDGER}` })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save context" })).toBeDisabled();

  fireEvent.click(checkbox(INSIGHTS));
  fireEvent.click(checkbox(LEDGER));
  moveUp(INSIGHTS);

  expect(rowNames()).toEqual([INSIGHTS, API_DOC, LEDGER]);
  expect(screen.getByText("2 of 3 attached")).toBeInTheDocument();
  expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  expect(api.puts()).toHaveLength(0);

  fireEvent.click(screen.getByRole("button", { name: "Save context" }));

  expect(await screen.findByText("Context saved")).toBeInTheDocument();
  expect(api.puts().map(({ body }) => body)).toEqual([
    JSON.stringify({ attachments: [b(GUIDE_B), a(INSIGHTS), a(API_DOC)] }),
  ]);
  expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save context" })).toBeDisabled();
});

it("discards the draft without a request and offers Save and Discard only while something changed (AC-14)", async () => {
  const api = stubApi({ saved: [a(API_DOC)] });
  renderPanel();

  expect(await screen.findByRole("checkbox", { name: `Attach ${API_DOC}` })).toBeChecked();
  expect(screen.getByRole("button", { name: "Save context" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Discard" })).not.toBeInTheDocument();

  fireEvent.click(checkbox(LEDGER));
  fireEvent.click(checkbox(API_DOC));
  expect(screen.getByRole("button", { name: "Save context" })).toBeEnabled();
  const requestsBeforeDiscard = api.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Discard" }));

  expect(checkbox(API_DOC)).toBeChecked();
  expect(checkbox(LEDGER)).not.toBeChecked();
  expect(rowNames()).toEqual([API_DOC, LEDGER, INSIGHTS]);
  expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Discard" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save context" })).toBeDisabled();
  expect(api.calls.slice(requestsBeforeDiscard)).toEqual([]);

  fireEvent.click(checkbox(LEDGER));
  fireEvent.click(checkbox(LEDGER));
  expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save context" })).toBeDisabled();
  expect(api.puts()).toHaveLength(0);
});

it("disables every edit while saving, then keeps the draft and shows the server message when the save fails (AC-14)", async () => {
  let reject!: (response: Response) => void;
  const api = stubApi({
    saved: [a(API_DOC), a(LEDGER)],
    put: () =>
      new Promise<Response>((resolve) => {
        reject = resolve;
      }),
  });
  renderPanel();
  await screen.findByRole("checkbox", { name: `Attach ${API_DOC}` });

  fireEvent.click(checkbox(INSIGHTS));
  fireEvent.click(screen.getByRole("button", { name: "Save context" }));

  await screen
    .findByRole("button", { name: "Save context" })
    .then((save) => expect(save).toBeDisabled());
  for (const path of [API_DOC, LEDGER, INSIGHTS]) expect(checkbox(path)).toBeDisabled();
  expect(screen.getByRole("button", { name: "Discard" })).toBeDisabled();
  expect(screen.getByRole("button", { name: `Move ${LEDGER} up` })).toBeDisabled();
  expect(screen.getByRole("button", { name: `Move ${API_DOC} down` })).toBeDisabled();
  expect(document.querySelectorAll('[draggable="true"]')).toHaveLength(0);

  await act(async () =>
    reject(
      Response.json(
        { error: { code: "validation_error", message: "Unknown document: INSIGHTS.md" } },
        { status: 422 },
      ),
    ),
  );

  expect(await screen.findByRole("alert")).toHaveTextContent("Unknown document: INSIGHTS.md");
  expect(checkbox(INSIGHTS)).toBeChecked();
  expect(checkbox(INSIGHTS)).toBeEnabled();
  expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save context" })).toBeEnabled();
  expect(screen.queryByText("Context saved")).not.toBeInTheDocument();
  expect(api.puts()).toHaveLength(1);

  // The next edit clears the error; TanStack Query reports the reset on a later tick.
  fireEvent.click(checkbox(LEDGER));
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
});

function drag(path: string, onto: string) {
  const store = new Map<string, string>();
  const dataTransfer = {
    setData: (type: string, value: string) => store.set(type, value),
    getData: (type: string) => store.get(type) ?? "",
    get types() {
      return [...store.keys()];
    },
  };
  const handle = screen.getByRole("listitem", { name: path }).querySelector('[draggable="true"]')!;
  fireEvent.dragStart(handle, { dataTransfer });
  fireEvent.dragOver(screen.getByRole("listitem", { name: onto }), { dataTransfer });
  fireEvent.drop(screen.getByRole("listitem", { name: onto }), { dataTransfer });
}

it("keeps a dragged order through a refetch and drops it when the tab unmounts (AC-14)", async () => {
  const api = stubApi({ saved: [a(API_DOC), a(LEDGER)] });
  const { client, remount } = renderPanel();
  await screen.findByRole("checkbox", { name: `Attach ${API_DOC}` });

  drag(LEDGER, API_DOC);
  expect(rowNames()).toEqual([LEDGER, API_DOC, INSIGHTS]);
  await act(() => client.invalidateQueries({ queryKey: ["context-attachments"] }));
  expect(rowNames()).toEqual([LEDGER, API_DOC, INSIGHTS]);
  expect(screen.getByText("Unsaved changes")).toBeInTheDocument();

  remount(false);
  remount(true);
  expect(await screen.findByRole("checkbox", { name: `Attach ${API_DOC}` })).toBeChecked();
  expect(rowNames()).toEqual([API_DOC, LEDGER, INSIGHTS]);
  expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();
  expect(api.puts()).toHaveLength(0);

  drag(LEDGER, API_DOC);
  fireEvent.click(screen.getByRole("button", { name: "Save context" }));
  expect(await screen.findByText("Context saved")).toBeInTheDocument();
  expect(api.puts().map(({ body }) => body)).toEqual([
    JSON.stringify({ attachments: [a(LEDGER), a(API_DOC)] }),
  ]);
});

it("warns with the per-run limit once the attached documents exceed it (AC-19)", async () => {
  stubApi({ saved: [a(API_DOC)], limit: 1500 });
  renderPanel();
  await screen.findByRole("checkbox", { name: `Attach ${API_DOC}` });

  expect(screen.getByText("≈ 1,200 tokens")).toBeInTheDocument();
  expect(screen.queryByText(/per-run limit/)).not.toBeInTheDocument();

  fireEvent.click(checkbox(LEDGER));

  expect(screen.getByText("≈ 2,000 tokens")).toBeInTheDocument();
  expect(
    screen.getByText(
      "The attached documents total 2,000 tokens, over the per-run limit of 1,500 tokens. Documents beyond the limit will be skipped.",
    ),
  ).toBeInTheDocument();

  fireEvent.click(checkbox(API_DOC));
  expect(screen.queryByText(/per-run limit/)).not.toBeInTheDocument();
});

it("shows an attached path the scan no longer lists as a missing row that can be unchecked", async () => {
  const gone = "docs/removed/old-rule.md";
  const api = stubApi({ saved: [a(gone), a(API_DOC)] });
  renderPanel();
  await screen.findByRole("checkbox", { name: `Attach ${API_DOC}` });

  expect(rowNames()).toEqual([gone, API_DOC, LEDGER, INSIGHTS]);
  expect(row(gone).getByText("missing")).toBeInTheDocument();
  expect(row(gone).queryByRole("button", { name: `Preview ${gone}` })).not.toBeInTheDocument();
  expect(screen.getByRole("listitem", { name: gone })).toHaveAttribute("data-muted");
  expect(screen.getByText("1 of 3 attached")).toBeInTheDocument();
  expect(screen.getByText("≈ 1,200 tokens")).toBeInTheDocument();

  fireEvent.click(checkbox(gone));
  expect(screen.queryByRole("listitem", { name: gone })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Save context" }));
  expect(await screen.findByText("Context saved")).toBeInTheDocument();
  expect(api.puts().map(({ body }) => body)).toEqual([
    JSON.stringify({ attachments: [a(API_DOC)] }),
  ]);
});

it("counts attachments in other repositories and keeps them, and the draft, across a repository change (AC-21)", async () => {
  const api = stubApi({ saved: [a(API_DOC), b(GUIDE_B), a(LEDGER)] });
  renderPanel();
  await screen.findByRole("checkbox", { name: `Attach ${API_DOC}` });

  expect(
    screen.getByText("1 document is attached in other repositories. Saving keeps it."),
  ).toBeInTheDocument();
  fireEvent.click(checkbox(INSIGHTS));

  fireEvent.click(screen.getByRole("button", { name: "Switch to billing" }));

  expect(await screen.findByRole("checkbox", { name: `Attach ${GUIDE_B}` })).toBeChecked();
  expect(checkbox("specs/b-spec.md")).not.toBeChecked();
  expect(screen.getByText("1 of 2 attached")).toBeInTheDocument();
  expect(
    screen.getByText("3 documents are attached in other repositories. Saving keeps them."),
  ).toBeInTheDocument();
  expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  expect(api.puts()).toHaveLength(0);

  fireEvent.click(checkbox("specs/b-spec.md"));
  fireEvent.click(screen.getByRole("button", { name: "Save context" }));

  expect(await screen.findByText("Context saved")).toBeInTheDocument();
  expect(api.puts().map(({ body }) => body)).toEqual([
    JSON.stringify({
      attachments: [a(API_DOC), b(GUIDE_B), a(LEDGER), a(INSIGHTS), b("specs/b-spec.md")],
    }),
  ]);
});

it("previews a document read-only without changing the draft (AC-13)", async () => {
  const api = stubApi({ saved: [a(API_DOC)] });
  renderPanel();
  await screen.findByRole("checkbox", { name: `Attach ${API_DOC}` });

  fireEvent.click(row(LEDGER).getByRole("button", { name: `Preview ${LEDGER}` }));

  const preview = within(screen.getByRole("region", { name: "Document preview" }));
  expect(await preview.findByRole("heading", { name: LEDGER })).toBeInTheDocument();
  expect(preview.getByText("Rule text.")).toBeInTheDocument();
  expect(checkbox(LEDGER)).not.toBeChecked();
  expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();
  expect(api.puts()).toHaveLength(0);

  fireEvent.click(preview.getByRole("button", { name: "Close preview" }));
  expect(screen.queryByRole("region", { name: "Document preview" })).not.toBeInTheDocument();
});
