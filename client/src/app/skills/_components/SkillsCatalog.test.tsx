import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Skill, SkillStats, SkillVersion } from "@devdigest/shared";
import messages from "../../../../messages/en/skills.json";
import { readSkillFile } from "@/lib/skill-import";
import { SkillsCatalog } from "./SkillsCatalog";
import { VersionDiff } from "./VersionDiff";

vi.mock("@/lib/skill-import", () => ({ readSkillFile: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function CatalogHarness({ initial }: { initial?: string }) {
  const [selected, setSelected] = useState<string | null>(initial ?? null);
  return <SkillsCatalog selectedId={selected} onSelect={setSelected} />;
}

function renderCatalog(initial?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ skills: messages }}>
      <QueryClientProvider client={client}>
        <CatalogHarness initial={initial} />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
  return { ...view, client };
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function fill(name: string, value: string) {
  fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });
}

const initialSkill: Skill = {
  id: "skill-1",
  name: "Coverage",
  description: "Check missing branches.",
  type: "rubric",
  source: "manual",
  body: "# Original rule",
  enabled: true,
  version: 1,
};

function snapshot(version: number, body: string): SkillVersion {
  return { version, body, created_at: "2026-11-01T00:00:00.000Z" };
}

describe("Skills catalog", () => {
  it("starts at the full catalog and keeps the chosen skill open through a refresh", async () => {
    const second = { ...initialSkill, id: "skill-2", name: "Security" };
    let catalog = [initialSkill, second];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        Response.json(new URL(url).pathname === "/skills" ? catalog : []),
      ),
    );
    const { client, unmount } = renderCatalog();

    const firstCard = await screen.findByRole("button", { name: "Coverage" });
    expect(firstCard).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Security" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Skill editor" })).not.toBeInTheDocument();

    fireEvent.click(firstCard);
    const editor = within(screen.getByRole("region", { name: "Skill editor" }));
    expect(editor.getByRole("heading", { name: "Coverage" })).toBeInTheDocument();
    expect(editor.getByRole("textbox", { name: "Description" })).toHaveValue(
      initialSkill.description,
    );
    expect(firstCard).toHaveAttribute("aria-pressed", "true");
    catalog = [second, initialSkill];
    await act(() => client.invalidateQueries({ queryKey: ["skills"] }));
    expect(editor.getByRole("heading", { name: "Coverage" })).toBeInTheDocument();
    click("Security");
    expect(editor.getByRole("heading", { name: "Security" })).toBeInTheDocument();

    unmount();
    renderCatalog(second.id);
    expect(await screen.findByRole("heading", { name: "Security" })).toBeInTheDocument();
  });

  it("shows the catalog when a direct link points to a missing skill", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        Response.json(new URL(url).pathname === "/skills" ? [initialSkill] : []),
      ),
    );
    renderCatalog("missing");
    expect(await screen.findByRole("button", { name: "Coverage" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.queryByRole("region", { name: "Skill editor" })).not.toBeInTheDocument();
  });

  it("creates, edits, compares, and restores Markdown while retaining the version history", async () => {
    let skill: Skill | undefined;
    const history: SkillVersion[] = [];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === "/skills" && init?.method === "POST") {
        const created = { ...initialSkill, ...JSON.parse(String(init.body)) };
        skill = created;
        history.unshift(snapshot(1, created.body));
        return Response.json(created, { status: 201 });
      }
      if (path === "/skills") return Response.json(skill ? [skill] : []);
      if (path === "/skills/summaries") return Response.json([]);
      if (path.endsWith("/versions")) return Response.json(history);
      if (!skill) throw new Error("Expected a saved skill");
      if (path.endsWith("/restore")) {
        skill = { ...skill, version: skill.version + 1, body: initialSkill.body };
        history.unshift(snapshot(skill.version, skill.body));
        return Response.json(skill);
      }
      const change = JSON.parse(String(init?.body));
      const version = change.body === undefined ? skill.version : skill.version + 1;
      const updated: Skill = { ...skill, ...change, version };
      skill = updated;
      if (change.body !== undefined) history.unshift(snapshot(updated.version, updated.body));
      return Response.json(updated);
    });
    vi.stubGlobal("fetch", fetch);

    const mounted = renderCatalog();
    expect(await screen.findByText("No skills in the catalog.")).toBeInTheDocument();
    click("Add Skill");
    click("Create from scratch");
    fill("Name", initialSkill.name);
    fill("Description", initialSkill.description);
    fireEvent.change(screen.getByRole("combobox", { name: "Type" }), {
      target: { value: "rubric" },
    });
    fill("Markdown instructions", initialSkill.body);
    click("Create skill");

    expect(await screen.findByRole("heading", { name: "Coverage" })).toBeInTheDocument();
    click("Preview");
    expect(screen.getByRole("heading", { name: "Original rule" })).toBeInTheDocument();

    click("Config");
    const tokens = screen.getByText(/^≈/).textContent;
    fill("Name", "Unsaved title");
    fill("Markdown instructions", "# Draft rule\n\nThis draft stays through Preview.");
    expect(screen.getByText("Unsaved")).toBeInTheDocument();
    expect(screen.getByText(/^≈/).textContent).not.toBe(tokens);
    click("Preview");
    expect(screen.getByRole("heading", { name: "Draft rule" })).toBeInTheDocument();
    click("Config");

    fireEvent.click(screen.getByRole("switch", { name: "Enabled" }));
    await waitFor(() =>
      expect(screen.getByRole("switch", { name: "Enable Coverage for agents" })).not.toBeChecked(),
    );
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Unsaved title");
    expect(screen.getByRole("textbox", { name: "Markdown instructions" })).toHaveValue(
      "# Draft rule\n\nThis draft stays through Preview.",
    );
    click("Cancel");
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue(initialSkill.name);
    expect(screen.getByRole("textbox", { name: "Markdown instructions" })).toHaveValue(
      initialSkill.body,
    );
    expect(screen.getByText(/^≈/)).toHaveTextContent(tokens!);
    expect(screen.queryByText("Unsaved")).not.toBeInTheDocument();
    expect(screen.getByText("v1")).toBeInTheDocument();
    expect(history).toHaveLength(1);

    fill("Name", "Branch coverage");
    click("Save skill");
    expect(await screen.findByRole("status")).toHaveTextContent("Skill saved");
    expect(
      fetch.mock.calls.some(
        ([url, request]) =>
          url.endsWith("/skill-1") &&
          request?.method === "PATCH" &&
          request.body === '{"name":"Branch coverage"}',
      ),
    ).toBe(true);
    fill("Markdown instructions", "# Updated rule");
    click("Save skill");
    expect(await screen.findByRole("status")).toHaveTextContent("Skill saved");
    click("Versions");
    expect(await screen.findByText("Current")).toBeInTheDocument();
    click("Compare v1 with current");
    const diff = screen.getByRole("region", { name: "Diff" });
    expect(within(diff).getByText("# Original rule")).toBeInTheDocument();
    expect(within(diff).getByText("# Updated rule")).toBeInTheDocument();

    click("Restore v1");
    await waitFor(() => expect(screen.getByText("Current").parentElement).toHaveTextContent("v3"));
    expect(screen.getByRole("button", { name: "Compare v2 with current" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Compare v1 with current" })).toBeInTheDocument();
    click("Preview");
    expect(screen.getByRole("heading", { name: "Original rule" })).toBeInTheDocument();
    mounted.unmount();

    renderCatalog(initialSkill.id);
    expect(await screen.findByRole("heading", { name: "Branch coverage" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Markdown instructions" })).toHaveValue(
      initialSkill.body,
    );
  });

  it("previews an import without writing until a description is supplied and confirmed", async () => {
    let saved: Skill | undefined;
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(saved ? [saved] : []);
      expect(new URL(url).pathname).toBe("/skills");
      saved = { ...initialSkill, ...JSON.parse(String(init.body)) };
      return Response.json(saved, { status: 201 });
    });
    vi.stubGlobal("fetch", fetch);
    vi.mocked(readSkillFile).mockResolvedValue({
      name: "Boundary rules",
      type: "custom",
      description: "",
      body: "# Boundary checks\n\n![tracking](https://example.com/image.png)",
    });
    renderCatalog();
    expect(await screen.findByText("No skills in the catalog.")).toBeInTheDocument();

    const chooseFile = () => {
      click("Add Skill");
      click("Import from file");
      fireEvent.change(screen.getByLabelText("Skill file"), {
        target: { files: [new File(["# Boundary checks"], "boundary.md")] },
      });
    };
    chooseFile();
    expect(await screen.findByRole("heading", { name: "Boundary checks" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm import" })).toBeDisabled();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    click("Cancel");
    expect(fetch.mock.calls.filter(([, request]) => request?.method === "POST")).toHaveLength(0);

    chooseFile();
    await screen.findByRole("heading", { name: "Boundary checks" });
    fill("Description", "Check the exact boundary.");
    click("Confirm import");
    expect(await screen.findByRole("heading", { name: "Boundary rules" })).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Skill editor" })).getByText("Imported from file"),
    ).toBeInTheDocument();
    expect(fetch.mock.calls.filter(([, request]) => request?.method === "POST")).toHaveLength(1);
    expect(fetch.mock.calls.find(([, request]) => request?.method === "POST")?.[1]?.body).toContain(
      '"source":"imported_file"',
    );
  });

  it("shows zero usage and an unknown accept rate on unused skill cards", async () => {
    const unused: Skill = {
      ...initialSkill,
      type: "convention",
      source: "extracted",
      name: "Repository rules",
    };
    const missing = { ...initialSkill, id: "skill-2", name: "Awaiting statistics" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (new URL(url).pathname === "/skills/summaries") {
          return Response.json([
            {
              id: unused.id,
              used_by: 0,
              runs_30d: 0,
              workspace_runs_30d: 8,
              findings_30d: 0,
              accepted_30d: 0,
              decided_30d: 0,
            },
          ]);
        }
        return Response.json([unused, missing]);
      }),
    );
    renderCatalog();

    const card = await screen.findByRole("button", { name: unused.name });
    expect(await within(card).findByText("0 agents")).toBeVisible();
    expect(within(card).getByText("0% pull")).toBeVisible();
    expect(within(card).getByText("— accept")).toBeVisible();
    expect(card).toHaveAccessibleDescription(/0 agents.*0% pull.*— accept/);
    expect(
      within(screen.getByRole("button", { name: missing.name })).getByText("— agents"),
    ).toBeVisible();
  });

  it("shows labeled statistics for the selected skill and divides by decided findings", async () => {
    const sample: SkillStats = {
      agents: [{ id: "test-agent", name: "Test Quality Reviewer", enabled: true }],
      used_by: 1,
      runs_30d: 2,
      workspace_runs_30d: 8,
      findings_30d: 4,
      accepted_30d: 2,
      decided_30d: 3,
      categories: [{ category: "test", count: 4 }],
    };
    const fetch = vi.fn(async (url: string) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/stats")) return Response.json(sample);
      if (path === "/skills/summaries") return Response.json([{ id: initialSkill.id, ...sample }]);
      return Response.json([
        initialSkill,
        { ...initialSkill, id: "skill-2", name: "Another skill" },
      ]);
    });
    vi.stubGlobal("fetch", fetch);
    renderCatalog(initialSkill.id);

    const card = await screen.findByRole("button", { name: "Coverage" });
    expect(await within(card).findByText("1 agent")).toBeInTheDocument();
    expect(within(card).getByText("25% pull")).toBeInTheDocument();
    expect(within(card).getByText("66.7% accept")).toBeInTheDocument();
    expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      "/skills",
      "/skills/summaries",
    ]);

    click("Stats");
    expect(await screen.findByRole("heading", { name: "Last 30 days" })).toBeInTheDocument();
    expect(screen.getByText("Used by").parentElement).toHaveTextContent("1");
    expect(screen.getByText("Pull frequency").parentElement).toHaveTextContent("25%");
    expect(screen.getByText("Accept rate").parentElement).toHaveTextContent("66.7%");
    expect(screen.getByText("Findings (30d)").parentElement).toHaveTextContent("4");
    expect(screen.getByRole("link", { name: "Test Quality Reviewer" })).toHaveAttribute(
      "href",
      "/agents/test-agent?tab=skills",
    );
    expect(screen.getByText("test").parentElement).toHaveTextContent("4");
  });
});

describe("Version Diff", () => {
  it.each([
    { previous: "A\nkeep\nZ", current: "B\nkeep\nY", removed: ["A\n", "Z"], added: ["B\n", "Y"] },
    { previous: "start\n\nend\n", current: "start\n\nnew\nend\n", removed: [], added: ["new\n"] },
    { previous: "a\nold\nz", current: "a\nz", removed: ["old\n"], added: [] },
    { previous: "  same\r\n\r\n", current: "  same\r\n\r\n", removed: [], added: [] },
    { previous: "", current: "\n", removed: [], added: ["\n"] },
  ])(
    "preserves each column and highlights only edited lines ($previous → $current)",
    ({ previous, current, removed, added }) => {
      const { container } = render(
        <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ skills: messages }}>
          <VersionDiff previous={snapshot(1, previous)} current={snapshot(2, current)} />
        </NextIntlClientProvider>,
      );
      const text = (selector: string) =>
        [...container.querySelectorAll(selector)].map((node) => node.textContent);
      expect(text("pre")).toEqual([previous, current]);
      expect(text("del")).toEqual(removed);
      expect(text("ins")).toEqual(added);
    },
  );
});
