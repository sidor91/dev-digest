import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import type {
  ProjectContextDocument,
  ProjectContextFile,
  ProjectContextList,
} from "@devdigest/shared";
import messages from "../../../../../../../messages/en/context.json";
import { ProjectContextPage } from "./ProjectContextPage";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const REPO_ID = "6f1d2c3b-0000-4000-8000-000000000001";
const PATTERN = "**/{specs,docs,insights}/**/*.md **/INSIGHTS.md";

const documents: ProjectContextDocument[] = [
  {
    path: "docs/adr/0001-api.md",
    name: "0001-api.md",
    folder: "docs/adr",
    type: "docs",
    bytes: 4096,
    tokens: 1234,
    used_by: 2,
  },
  {
    path: "INSIGHTS.md",
    name: "INSIGHTS.md",
    folder: "",
    type: "insights",
    bytes: 120,
    tokens: 1,
    used_by: 0,
  },
  {
    path: "notes/plan.md",
    name: "plan.md",
    folder: "notes",
    type: null,
    bytes: 99_999_999,
    tokens: null,
    used_by: 1,
  },
];

function readyList(
  overrides: Partial<Extract<ProjectContextList, { status: "ready" }>> = {},
): ProjectContextList {
  return {
    status: "ready",
    pattern: PATTERN,
    limit_tokens: 16000,
    scanned_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    files: documents.length,
    tokens_total: 1235,
    documents,
    ...overrides,
  };
}

type Handler = (url: URL, init?: RequestInit) => unknown;

/** Stubs the API: list, refresh and document routes; records every request. */
function stubApi({
  list = () => readyList(),
  refresh = list,
  file = (path: string): ProjectContextFile => ({ path, content: `# ${path}`, tokens: 3 }),
}: { list?: Handler; refresh?: Handler; file?: (path: string) => unknown } = {}) {
  const calls: { method: string; path: string }[] = [];
  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    calls.push({ method, path: `${url.pathname}${url.search}` });
    const route = url.pathname.replace(`/repos/${REPO_ID}/context`, "");
    const body =
      route === "" && method === "GET"
        ? list(url, init)
        : route === "/refresh" && method === "POST"
          ? refresh(url, init)
          : route === "/document" && method === "GET"
            ? file(url.searchParams.get("path") ?? "")
            : undefined;
    if (body instanceof Response) return body;
    if (body === undefined) return Response.json({ error: { code: "not_found" } }, { status: 404 });
    return Response.json(body);
  });
  vi.stubGlobal("fetch", fetch);
  return calls;
}

function renderPage() {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ context: messages }}>
      <QueryClientProvider client={query}>
        <ProjectContextPage repoId={REPO_ID} />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

const rowFor = async (name: string) => within(await screen.findByRole("listitem", { name }));

it("shows each document's file name, folder, token count and type badge (AC-4)", async () => {
  stubApi();
  renderPage();

  const adr = await rowFor("docs/adr/0001-api.md");
  expect(adr.getByText("0001-api.md")).toBeVisible();
  expect(adr.getByText("docs/adr")).toBeVisible();
  expect(adr.getByText("1,234 tokens")).toBeVisible();
  expect(adr.getByText("docs", { selector: "[data-doc-type]" })).toBeVisible();

  const insights = await rowFor("INSIGHTS.md");
  expect(insights.getByText("INSIGHTS.md")).toBeVisible();
  expect(insights.getByText("repository root")).toBeVisible();
  expect(insights.getByText("1 token")).toBeVisible();
  expect(insights.getByText("insights", { selector: "[data-doc-type]" })).toBeVisible();

  const plan = await rowFor("notes/plan.md");
  expect(plan.getByText("plan.md")).toBeVisible();
  expect(plan.getByText("notes")).toBeVisible();
  expect(plan.getByText("— tokens")).toBeVisible();
  expect(plan.queryByText(/./, { selector: "[data-doc-type]" })).not.toBeInTheDocument();
});

it("shows the active pattern in the header and the scan summary in the footer (AC-6)", async () => {
  stubApi();
  renderPage();

  expect(await screen.findByRole("heading", { level: 1, name: "Project Context" })).toBeVisible();
  expect(await screen.findByLabelText("Pattern")).toHaveTextContent(PATTERN);
  expect(await screen.findByText(/^Indexed:/)).toHaveTextContent(
    "Indexed: 3 files · 1,235 tokens total · last 5 minutes ago",
  );
});

it("previews the selected document as Markdown without running its HTML or script (AC-8)", async () => {
  const hostile = [
    "# Payments API",
    "",
    "Money is **integer cents**.",
    "",
    '<script>window.__projectContextPwned = "script"</script>',
    "",
    '<img src="x" onerror="window.__projectContextPwned = \'img\'">',
    "",
    "[click](javascript:alert(1))",
  ].join("\n");
  const calls = stubApi({ file: (path) => ({ path, content: hostile, tokens: 42 }) });
  renderPage();

  fireEvent.click((await rowFor("docs/adr/0001-api.md")).getByRole("button"));

  const preview = within(screen.getByRole("region", { name: "Document preview" }));
  expect(await preview.findByRole("heading", { name: "Payments API" })).toBeVisible();
  expect(preview.getByText("integer cents").tagName).toBe("STRONG");
  expect(preview.getByText("42 tokens")).toBeVisible();
  expect(preview.getByText("Used by 2 agents")).toBeVisible();
  const region = screen.getByRole("region", { name: "Document preview" });
  expect(region.querySelector("script, img, [onerror]")).toBeNull();
  expect(preview.getByText("click")).not.toHaveAttribute("href");
  expect((window as { __projectContextPwned?: string }).__projectContextPwned).toBeUndefined();
  expect(calls).toContainEqual({
    method: "GET",
    path: `/repos/${REPO_ID}/context/document?path=docs%2Fadr%2F0001-api.md`,
  });
});

it("explains when the selected document cannot be previewed (AC-8)", async () => {
  stubApi({ file: (path) => ({ path, content: null, tokens: null }) });
  renderPage();

  fireEvent.click((await rowFor("notes/plan.md")).getByRole("button"));

  const preview = within(screen.getByRole("region", { name: "Document preview" }));
  expect(await preview.findByText(/can’t be previewed/)).toBeVisible();
  expect(preview.getByText("Used by 1 agent")).toBeVisible();
});

it("says the repository is not cloned yet instead of listing documents (AC-9)", async () => {
  stubApi({ list: () => ({ status: "not_cloned", pattern: PATTERN, limit_tokens: 16000 }) });
  renderPage();

  expect(await screen.findByText("Repository not cloned yet")).toBeVisible();
  expect(screen.queryByRole("list")).not.toBeInTheDocument();
  expect(screen.queryByText(/^Indexed:/)).not.toBeInTheDocument();
});

it("names the pattern in the empty state when no file matches (AC-10)", async () => {
  stubApi({ list: () => readyList({ documents: [], files: 0, tokens_total: 0 }) });
  renderPage();

  expect(await screen.findByText("No matching documents")).toBeVisible();
  expect(screen.getByText(`No Markdown file in the local copy matches ${PATTERN}.`)).toBeVisible();
  expect(screen.queryByRole("list")).not.toBeInTheDocument();
});

it("is view-only: offers only Refresh and document selection and sends only reads plus the refresh (AC-11, AC-7)", async () => {
  const added: ProjectContextDocument = {
    path: "specs/public-api.md",
    name: "public-api.md",
    folder: "specs",
    type: "specs",
    bytes: 10,
    tokens: 5,
    used_by: 0,
  };
  const calls = stubApi({
    refresh: () =>
      readyList({
        documents: [...documents, added],
        files: 4,
        tokens_total: 1240,
        scanned_at: new Date(Date.now() + 30_000).toISOString(),
      }),
  });
  renderPage();

  fireEvent.click((await rowFor("INSIGHTS.md")).getByRole("button"));
  expect(await screen.findByRole("heading", { name: "INSIGHTS.md", level: 2 })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await rowFor("specs/public-api.md")).toBeTruthy();
  expect(screen.getByText(/^Indexed:/)).toHaveTextContent(
    "Indexed: 4 files · 1,240 tokens total · last now",
  );

  const documentButtons = screen
    .getAllByRole("listitem")
    .map((item) => within(item).getByRole("button"));
  const otherButtons = screen
    .getAllByRole("button")
    .filter((button) => !documentButtons.includes(button));
  expect(otherButtons.map((button) => button.textContent)).toEqual(["Refresh"]);
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(document.querySelector("input, textarea, [contenteditable]")).toBeNull();
  expect(
    screen.queryByText(/edit|new file|new folder|upload|rename|delete/i),
  ).not.toBeInTheDocument();

  const writes = calls.filter(({ method }) => method !== "GET");
  expect(writes).toEqual([{ method: "POST", path: `/repos/${REPO_ID}/context/refresh` }]);
  expect(calls.every(({ path }) => path.startsWith(`/repos/${REPO_ID}/context`))).toBe(true);
});
