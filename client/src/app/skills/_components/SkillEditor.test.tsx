import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import type {
  Agent,
  AgentContextAttachments,
  ProjectContextDocument,
  ProjectContextList,
  Repo,
  Skill,
} from "@devdigest/shared";
import agentMessages from "../../../../messages/en/agents.json";
import contextMessages from "../../../../messages/en/context.json";
import skillMessages from "../../../../messages/en/skills.json";
import { RepoProvider } from "@/lib/repo-context";
import { ToastProvider } from "@/lib/toast";
import { AgentEditor } from "../../agents/[id]/_components/AgentEditor";
import { ProjectContextPage } from "../../repos/[repoId]/context/_components/ProjectContextPage";
import { SkillEditor } from "./SkillEditor";

vi.mock("next/navigation", () => ({ usePathname: () => "/skills" }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const REPO_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const PUBLIC_API = "specs/public-api.md";

const skill: Skill = {
  id: "5ce1a000-0000-4000-8000-000000000001",
  name: "Boundaries",
  description: "Module boundaries.",
  type: "convention",
  source: "manual",
  body: "# Rules",
  enabled: true,
  version: 1,
};

const agent: Agent = {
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
  version: 1,
};

/**
 * A server where the agent inherits `specs/public-api.md` through the skill
 * while the skill exists and is enabled; the document's "used by" follows.
 */
function stubServer() {
  const state = { enabled: true, deleted: false };
  const uses = () => state.enabled && !state.deleted;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const { pathname } = new URL(input);
      const method = init?.method ?? "GET";
      if (pathname === "/repos") {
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
      if (pathname === `/repos/${REPO_ID}/context`) {
        const document: ProjectContextDocument = {
          path: PUBLIC_API,
          name: "public-api.md",
          folder: "specs",
          type: "specs",
          bytes: 10,
          tokens: 80,
          used_by: uses() ? 1 : 0,
        };
        const list: ProjectContextList = {
          status: "ready",
          pattern: "**/{specs,docs,insights}/**/*.md **/INSIGHTS.md",
          limit_tokens: 16000,
          scanned_at: "2026-12-06T10:00:00.000Z",
          files: 1,
          tokens_total: 80,
          documents: [document],
        };
        return Response.json(list);
      }
      if (pathname === `/repos/${REPO_ID}/context/document`) {
        return Response.json({ path: PUBLIC_API, content: "# Public API", tokens: 80 });
      }
      if (pathname === `/agents/${agent.id}/context`) {
        const read: AgentContextAttachments = {
          attachments: [],
          inherited: uses()
            ? [{ repo_id: REPO_ID, path: PUBLIC_API, skill_id: skill.id, skill_name: skill.name }]
            : [],
        };
        return Response.json(read);
      }
      if (pathname === `/skills/${skill.id}` && method === "PATCH") {
        state.enabled = (JSON.parse(String(init!.body)) as { enabled: boolean }).enabled;
        return Response.json({ ...skill, enabled: state.enabled });
      }
      if (pathname === `/skills/${skill.id}` && method === "DELETE") {
        state.deleted = true;
        return Response.json({ ok: true });
      }
      if (pathname === "/skills")
        return Response.json(state.deleted ? [] : [{ ...skill, enabled: state.enabled }]);
      return Response.json([]);
    }),
  );
}

/** Switches between the skill editor and the agent's Context tab beside the Project Context page. */
function renderViews() {
  // The studio keeps reads fresh for 30 seconds (src/lib/providers.tsx).
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
  });
  const ui = (view: "agent" | "skill") => (
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={{ agents: agentMessages, context: contextMessages, skills: skillMessages }}
    >
      <QueryClientProvider client={client}>
        <ToastProvider>
          <RepoProvider>
            {view === "skill" ? (
              <SkillEditor skill={skill} />
            ) : (
              <>
                <AgentEditor agent={agent} tab="context" onTab={() => {}} />
                <ProjectContextPage repoId={REPO_ID} />
              </>
            )}
          </RepoProvider>
        </ToastProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>
  );
  const view = render(ui("agent"));
  return { show: (next: "agent" | "skill") => view.rerender(ui(next)) };
}

const usedBy = async () => {
  const page = within(screen.getByRole("list", { name: "Documents" }));
  fireEvent.click(await page.findByRole("button"));
  return within(screen.getByRole("region", { name: "Document preview" }));
};

async function expectSkillDocumentsGone() {
  expect(await screen.findByText("0 of 1 attached")).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText("from skill Boundaries")).not.toBeInTheDocument());
  await waitFor(async () =>
    expect((await usedBy()).getByText("Used by 0 agents")).toBeInTheDocument(),
  );
}

it("drops a paused skill's documents from the agent tab and the used-by count without waiting for a stale read", async () => {
  stubServer();
  const { show } = renderViews();
  expect(await screen.findByText("from skill Boundaries")).toBeInTheDocument();
  expect((await usedBy()).getByText("Used by 1 agent")).toBeInTheDocument();

  show("skill");
  fireEvent.click(screen.getByRole("switch", { name: "Enabled" }));
  await waitFor(() => expect(screen.getByRole("switch", { name: "Enabled" })).toBeEnabled());

  show("agent");
  await expectSkillDocumentsGone();
});

it("drops a deleted skill's documents from the agent tab and the used-by count without waiting for a stale read", async () => {
  stubServer();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const { show } = renderViews();
  expect(await screen.findByText("from skill Boundaries")).toBeInTheDocument();
  expect((await usedBy()).getByText("Used by 1 agent")).toBeInTheDocument();

  show("skill");
  fireEvent.click(screen.getByRole("button", { name: "Delete skill" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Delete skill" })).toBeEnabled());

  show("agent");
  await expectSkillDocumentsGone();
});
