import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import type {
  Agent,
  AgentContextAttachments,
  AgentSkillLink,
  ContextAttachment,
  ProjectContextDocument,
  ProjectContextList,
  Repo,
  Skill,
} from "@devdigest/shared";
import agentMessages from "../../../../../../../../messages/en/agents.json";
import contextMessages from "../../../../../../../../messages/en/context.json";
import skillMessages from "../../../../../../../../messages/en/skills.json";
import { RepoProvider } from "@/lib/repo-context";
import { ToastProvider } from "@/lib/toast";
import { AgentEditor } from "../../AgentEditor";

vi.mock("next/navigation", () => ({ usePathname: () => "/agents/ag1" }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const REPO_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER_REPO_ID = "bbbbbbbb-0000-4000-8000-000000000002";
const SKILL_ID = "5ce1a000-0000-4000-8000-000000000001";
const OTHER_SKILL_ID = "5ce1a000-0000-4000-8000-000000000002";

const AGENT: Agent = {
  id: "ag1",
  name: "General Reviewer",
  description: "Reviews everything",
  provider: "openai",
  model: "gpt-4.1",
  system_prompt: "You are a reviewer.",
  output_schema: null,
  strategy: "single-pass",
  ci_fail_on: "critical",
  repo_intel: true,
  enabled: true,
  version: 4,
};

const ARCHITECTURE = "docs/architecture.md";
const PUBLIC_API = "specs/public-api.md";
const INSIGHTS = "INSIGHTS.md";

function doc(
  path: string,
  tokens: number | null,
  type: ProjectContextDocument["type"],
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

const documents = [
  doc(ARCHITECTURE, 420, "docs"),
  doc(PUBLIC_API, 80, "specs"),
  doc(INSIGHTS, 30, "insights"),
];

interface Call {
  method: string;
  path: string;
  body?: string;
}

type Route = (path: string, method: string, body: string | undefined) => Response | undefined;

/**
 * Stubs the repositories, the active repository's list, and the agent's
 * attachment read and replace; `route` answers any other request first.
 */
function stubApi(
  saved: AgentContextAttachments,
  { limit = 16000, route }: { limit?: number; route?: Route } = {},
) {
  const calls: Call[] = [];
  let stored = saved;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const method = init?.method ?? "GET";
      const body = init?.body == null ? undefined : String(init.body);
      calls.push({ method, path: url.pathname, body });
      const routed = route?.(url.pathname, method, body);
      if (routed) return routed;
      if (url.pathname === "/repos") {
        const repo: Repo = {
          id: REPO_ID,
          workspace_id: "w",
          owner: "acme",
          name: "payments-api",
          full_name: "acme/payments-api",
          default_branch: "main",
          clone_path: null,
          last_polled_at: null,
          created_by: null,
        };
        return Response.json([repo]);
      }
      if (url.pathname === `/repos/${REPO_ID}/context`) {
        const list: ProjectContextList = {
          status: "ready",
          pattern: "**/{specs,docs,insights}/**/*.md **/INSIGHTS.md",
          limit_tokens: limit,
          scanned_at: "2026-12-06T10:00:00.000Z",
          files: documents.length,
          tokens_total: 530,
          documents,
        };
        return Response.json(list);
      }
      if (url.pathname === `/agents/${AGENT.id}/context`) {
        if (method === "PUT") {
          stored = {
            ...stored,
            attachments: (JSON.parse(String(init!.body)) as { attachments: ContextAttachment[] })
              .attachments,
          };
        }
        return Response.json(stored);
      }
      return Response.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
    }),
  );
  return {
    calls,
    puts: () => calls.filter(({ method }) => method === "PUT"),
    /** What the server would now derive from the agent's skill links. */
    setInherited: (inherited: AgentContextAttachments["inherited"]) => {
      stored = { ...stored, inherited };
    },
  };
}

/** Renders the editor on a tab; `showTab` switches tabs the way the route's ?tab= does. */
function renderTab(
  tab = "context",
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  const ui = (current: string) => (
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={{ agents: agentMessages, context: contextMessages, skills: skillMessages }}
    >
      <QueryClientProvider client={client}>
        <ToastProvider>
          <RepoProvider>
            <AgentEditor agent={AGENT} tab={current} onTab={() => {}} />
          </RepoProvider>
        </ToastProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>
  );
  const view = render(ui(tab));
  return { ...view, showTab: (next: string) => view.rerender(ui(next)) };
}

const direct = (path: string, repo_id = REPO_ID): ContextAttachment => ({ repo_id, path });
const row = (path: string) => within(screen.getByRole("listitem", { name: path }));

it("lists the active repository's documents with their parts, a filter and the attached count (AC-12)", async () => {
  stubApi({ attachments: [direct(ARCHITECTURE)], inherited: [] });
  renderTab();

  expect(screen.getByRole("button", { name: "Context" })).toBeInTheDocument();
  expect(await screen.findByText("1 of 3 attached")).toBeInTheDocument();
  const architecture = row(ARCHITECTURE);
  expect(architecture.getByRole("checkbox", { name: `Attach ${ARCHITECTURE}` })).toBeChecked();
  expect(architecture.getByText("architecture.md")).toBeInTheDocument();
  expect(architecture.getByText("docs", { selector: "[data-doc-type]" })).toBeInTheDocument();
  expect(architecture.getByText("420 tokens")).toBeInTheDocument();
  expect(architecture.getByRole("button", { name: `Preview ${ARCHITECTURE}` })).toBeInTheDocument();
  expect(row(PUBLIC_API).getByRole("checkbox", { name: `Attach ${PUBLIC_API}` })).not.toBeChecked();

  fireEvent.change(screen.getByRole("searchbox", { name: "Filter by path…" }), {
    target: { value: "specs" },
  });
  expect(screen.getAllByRole("listitem").map((item) => item.getAttribute("aria-label"))).toEqual([
    PUBLIC_API,
  ]);
  expect(screen.getByText("1 of 3 attached")).toBeInTheDocument();
});

const inherited = (
  path: string,
  skill_name = "Boundaries",
  skill_id = SKILL_ID,
  repo_id = REPO_ID,
) => ({ repo_id, path, skill_id, skill_name });
const rowNames = () =>
  within(screen.getByRole("list", { name: "Project documents" }))
    .getAllByRole("listitem")
    .map((item) => item.getAttribute("aria-label"));

it("marks direct rows and shows documents from enabled skills as read-only rows, direct winning (AC-17)", async () => {
  stubApi({
    attachments: [direct(ARCHITECTURE), direct("docs/elsewhere.md", OTHER_REPO_ID)],
    inherited: [
      inherited(ARCHITECTURE),
      inherited(PUBLIC_API),
      inherited(PUBLIC_API, "Payments rules", OTHER_SKILL_ID),
      inherited("docs/billing.md", "Boundaries", SKILL_ID, OTHER_REPO_ID),
    ],
  });
  renderTab();
  await screen.findByText("1 of 3 attached");

  expect(rowNames()).toEqual([ARCHITECTURE, PUBLIC_API, INSIGHTS]);
  expect(row(ARCHITECTURE).getByText("direct")).toBeInTheDocument();
  expect(row(ARCHITECTURE).queryByText(/from skill/)).not.toBeInTheDocument();

  const fromSkill = row(PUBLIC_API);
  expect(fromSkill.getByText("from skill Boundaries")).toBeInTheDocument();
  expect(fromSkill.queryByText("direct")).not.toBeInTheDocument();
  expect(fromSkill.getByRole("checkbox", { name: `Attach ${PUBLIC_API}` })).not.toBeChecked();
  expect(fromSkill.queryByLabelText(`Actions for ${PUBLIC_API}`)).not.toBeInTheDocument();
  expect(fromSkill.getByRole("button", { name: `Preview ${PUBLIC_API}` })).toBeInTheDocument();

  expect(row(INSIGHTS).queryByText("direct")).not.toBeInTheDocument();
  expect(row(INSIGHTS).queryByText(/from skill/)).not.toBeInTheDocument();
  expect(screen.queryByText("Payments rules", { exact: false })).not.toBeInTheDocument();
});

it("totals the combined documents of the active repository once each, missing ones as 0, with the footer (AC-18)", async () => {
  stubApi({
    attachments: [
      direct(ARCHITECTURE),
      direct("docs/gone.md"),
      direct("docs/elsewhere.md", OTHER_REPO_ID),
    ],
    inherited: [
      inherited(ARCHITECTURE),
      inherited(PUBLIC_API),
      inherited(INSIGHTS, "Payments rules", OTHER_SKILL_ID),
      inherited(PUBLIC_API, "Payments rules", OTHER_SKILL_ID),
      inherited("specs/removed.md"),
      inherited("docs/billing.md", "Boundaries", SKILL_ID, OTHER_REPO_ID),
    ],
  });
  renderTab();
  await screen.findByText("1 of 3 attached");

  expect(screen.getByText("≈ 530 tokens")).toBeInTheDocument();
  expect(
    screen.getByText("Injected as an untrusted block (## Project context) into every run."),
  ).toBeInTheDocument();
  const removed = row("specs/removed.md");
  expect(removed.getByText("from skill Boundaries")).toBeInTheDocument();
  expect(removed.getByText("missing")).toBeInTheDocument();
  expect(removed.getByRole("checkbox", { name: "Attach specs/removed.md" })).toBeDisabled();
});

it("warns with the per-run limit when inherited documents take the combined total over it (AC-19)", async () => {
  stubApi(
    {
      attachments: [direct(ARCHITECTURE)],
      inherited: [inherited(PUBLIC_API), inherited(INSIGHTS)],
    },
    { limit: 500 },
  );
  renderTab();
  await screen.findByText("1 of 3 attached");

  expect(screen.getByText("≈ 530 tokens")).toBeInTheDocument();
  expect(
    screen.getByText(
      "The attached documents total 530 tokens, over the per-run limit of 500 tokens. Documents beyond the limit will be skipped.",
    ),
  ).toHaveAttribute("role", "status");
});

it("attaches an inherited document directly in the draft and stores the ordered list only on Save (AC-14)", async () => {
  const elsewhere = direct("docs/elsewhere.md", OTHER_REPO_ID);
  const api = stubApi({
    attachments: [direct(ARCHITECTURE), elsewhere],
    inherited: [inherited(PUBLIC_API)],
  });
  renderTab();
  await screen.findByText("1 of 3 attached");

  // fireEvent.click toggles a disabled checkbox in jsdom, so check that it is enabled first.
  expect(screen.getByRole("checkbox", { name: `Attach ${PUBLIC_API}` })).toBeEnabled();
  fireEvent.click(screen.getByRole("checkbox", { name: `Attach ${PUBLIC_API}` }));
  expect(row(PUBLIC_API).getByRole("checkbox", { name: `Attach ${PUBLIC_API}` })).toBeChecked();
  expect(row(PUBLIC_API).getByText("direct")).toBeInTheDocument();
  expect(row(PUBLIC_API).queryByText("from skill Boundaries")).not.toBeInTheDocument();
  expect(screen.getByText("2 of 3 attached")).toBeInTheDocument();
  expect(screen.getByText("≈ 500 tokens")).toBeInTheDocument();

  fireEvent.click(screen.getByLabelText(`Actions for ${PUBLIC_API}`));
  fireEvent.click(screen.getByRole("button", { name: `Move ${PUBLIC_API} up` }));
  expect(rowNames()).toEqual([PUBLIC_API, ARCHITECTURE, INSIGHTS]);
  expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  expect(api.puts()).toEqual([]);

  fireEvent.click(screen.getByRole("button", { name: "Save context" }));
  expect(await screen.findByText("Context saved")).toBeInTheDocument();
  expect(api.puts()).toEqual([
    {
      method: "PUT",
      path: `/agents/${AGENT.id}/context`,
      body: JSON.stringify({ attachments: [direct(PUBLIC_API), direct(ARCHITECTURE), elsewhere] }),
    },
  ]);
  expect(rowNames()).toEqual([PUBLIC_API, ARCHITECTURE, INSIGHTS]);
  expect(row(PUBLIC_API).getByText("direct")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save context" })).toBeDisabled();
});

it("shows a skill's documents as soon as the Skills tab enables the skill, without waiting for a stale read", async () => {
  const boundaries: Skill = {
    id: SKILL_ID,
    name: "Boundaries",
    description: "Module boundaries.",
    type: "convention",
    source: "manual",
    body: "# Rules",
    enabled: true,
    version: 1,
  };
  let links: AgentSkillLink[] = [
    { agent_id: AGENT.id, skill_id: SKILL_ID, enabled: false, order: 0 },
  ];
  const api = stubApi(
    { attachments: [], inherited: [] },
    {
      route: (path, method, body) => {
        if (path === "/skills") return Response.json([boundaries]);
        if (path !== `/agents/${AGENT.id}/skills`) return undefined;
        if (method === "POST") {
          links = (JSON.parse(body!) as { links: AgentSkillLink[] }).links.map((link, order) => ({
            ...link,
            agent_id: AGENT.id,
            order,
          }));
          api.setInherited(links.some(({ enabled }) => enabled) ? [inherited(PUBLIC_API)] : []);
        }
        return Response.json(links);
      },
    },
  );
  // The studio keeps reads fresh for 30 seconds (src/lib/providers.tsx).
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
  });
  const { showTab } = renderTab("context", client);
  expect(await screen.findByText("0 of 3 attached")).toBeInTheDocument();
  expect(screen.queryByText("from skill Boundaries")).not.toBeInTheDocument();

  showTab("skills");
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Enable Boundaries for this agent" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save skills" }));
  expect(await screen.findByText("Agent skills saved")).toBeInTheDocument();

  showTab("context");
  expect(await screen.findByText("from skill Boundaries")).toBeInTheDocument();
});
