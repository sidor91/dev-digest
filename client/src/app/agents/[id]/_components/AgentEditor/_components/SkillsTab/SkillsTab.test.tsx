import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSkillLink, Skill } from "@devdigest/shared";
import messages from "../../../../../../../../messages/en/agents.json";
import skillMessages from "../../../../../../../../messages/en/skills.json";
import type { AgentSkillSetting } from "@/lib/hooks/agents";
import { SkillsTab } from "./SkillsTab";

const agents = ["reviewer-a", "reviewer-b"] as const;

function skill(id: string, name: string, enabled: boolean): Skill {
  return {
    id,
    name,
    enabled,
    description: "Prompt instructions.",
    body: "# Instructions",
    source: "manual",
    type: "rubric",
    version: 1,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function editor(id: string, client: QueryClient) {
  return (
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={{ agents: messages, skills: skillMessages }}
    >
      <QueryClientProvider client={client}>
        <SkillsTab key={id} agentId={id} />
      </QueryClientProvider>
    </NextIntlClientProvider>
  );
}

describe("Agent Skills tab", () => {
  it("keeps per-agent settings when globally paused and saves order and enabled together", async () => {
    const catalog = [
      skill("first", "Coverage", false),
      skill("second", "Mock fidelity", true),
      skill("third", "Boundaries", true),
    ];
    const links: Record<string, AgentSkillSetting[]> = {
      [agents[0]]: [{ skill_id: "first", enabled: true }],
      [agents[1]]: [{ skill_id: "first", enabled: false }],
    };
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === "/skills") return Response.json(catalog);
      const id = path.split("/")[2]!;
      if (init?.method === "POST") links[id] = JSON.parse(String(init.body)).links;
      return Response.json(
        links[id]!.map((entry, order): AgentSkillLink => ({ ...entry, agent_id: id, order })),
      );
    });
    vi.stubGlobal("fetch", fetch);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(editor(agents[0], client));
    expect(await screen.findByText("Paused in catalog")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Enable Coverage for this agent" })).toBeChecked();
    expect(screen.getByText("0 of 3 enabled")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "Enable Mock fidelity for this agent" }));
    fireEvent.click(screen.getByLabelText("Actions for Mock fidelity"));
    fireEvent.click(screen.getByRole("button", { name: "Move Mock fidelity up" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Enable Mock fidelity for this agent" }));
    fireEvent.click(screen.getByRole("button", { name: "Save skills" }));
    expect(await screen.findByText("Agent skills saved")).toBeInTheDocument();
    expect(fetch.mock.calls.find(([, request]) => request?.method === "POST")?.[1]?.body).toBe(
      '{"links":[{"skill_id":"second","enabled":false},{"skill_id":"first","enabled":true}]}',
    );

    rerender(editor(agents[1], client));
    expect(
      await screen.findByRole("checkbox", { name: "Enable Coverage for this agent" }),
    ).not.toBeChecked();
    fireEvent.click(screen.getByLabelText("Actions for Coverage"));
    fireEvent.click(screen.getByRole("button", { name: "Unlink Coverage" }));
    fireEvent.click(screen.getByRole("button", { name: "Save skills" }));
    expect(await screen.findByText("Agent skills saved")).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "Enable Coverage for this agent" }),
    ).not.toBeChecked();
    expect(screen.queryByLabelText("Actions for Coverage")).not.toBeInTheDocument();

    catalog[0] = { ...catalog[0]!, enabled: true };
    await client.invalidateQueries({ queryKey: ["skills"] });
    rerender(editor(agents[0], client));
    expect(await screen.findByText("1 of 3 enabled")).toBeInTheDocument();
    const rows = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Mock fidelity");
    expect(rows[1]).toHaveTextContent("Coverage");
    expect(screen.getByRole("checkbox", { name: "Enable Coverage for this agent" })).toBeChecked();
    const mockFidelity = screen.getByRole("checkbox", {
      name: "Enable Mock fidelity for this agent",
    });
    expect(mockFidelity).not.toBeChecked();
    expect(screen.queryByText("Paused for this agent")).not.toBeInTheDocument();
    fireEvent.click(mockFidelity);
    fireEvent.click(screen.getByRole("button", { name: "Save skills" }));
    expect(await screen.findByText("Agent skills saved")).toBeInTheDocument();
    expect(links[agents[0]]).toEqual([
      { skill_id: "second", enabled: true },
      { skill_id: "first", enabled: true },
    ]);
  });

  it("counts effective links across the unfiltered catalog and persists a drag reorder", async () => {
    const catalog = Array.from({ length: 10 }, (_, index) =>
      skill(String(index), `Skill ${index}`, true),
    );
    let links = [
      { skill_id: "0", enabled: true },
      { skill_id: "1", enabled: true },
      { skill_id: "2", enabled: false },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (new URL(url).pathname === "/skills") return Response.json(catalog);
        if (init?.method === "POST") links = JSON.parse(String(init.body)).links;
        return Response.json(links.map((link, order) => ({ ...link, order, agent_id: agents[0] })));
      }),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(editor(agents[0], client));
    expect(await screen.findByText("2 of 10 enabled")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Skill 1" } });
    expect(screen.getByText("2 of 10 enabled")).toBeInTheDocument();
    catalog[0] = { ...catalog[0]!, enabled: false };
    await act(() => client.invalidateQueries({ queryKey: ["skills"] }));
    expect(await screen.findByText("1 of 10 enabled")).toBeInTheDocument();
    catalog[0] = { ...catalog[0]!, enabled: true };
    await act(() => client.invalidateQueries({ queryKey: ["skills"] }));
    expect(await screen.findByText("2 of 10 enabled")).toBeInTheDocument();

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
    const [first, second] = screen.getAllByRole("listitem");
    const handle = second!.querySelector('[draggable="true"]')!;
    expect(handle).toBeInTheDocument();
    const store = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => store.set(type, value),
      getData: (type: string) => store.get(type) ?? "",
    };
    fireEvent.dragStart(handle, { dataTransfer });
    fireEvent.drop(first!, { dataTransfer });
    fireEvent.click(screen.getByRole("button", { name: "Save skills" }));
    expect(await screen.findByText("Agent skills saved")).toBeInTheDocument();
    unmount();

    render(editor(agents[0], new QueryClient()));
    expect(await screen.findByText("2 of 10 enabled")).toBeInTheDocument();
    expect(
      screen
        .getAllByRole("listitem")
        .slice(0, 3)
        .map((row) => within(row).getByRole("checkbox").getAttribute("aria-label")),
    ).toEqual([
      "Enable Skill 1 for this agent",
      "Enable Skill 0 for this agent",
      "Enable Skill 2 for this agent",
    ]);
  });

  it("preserves links missing from a stale catalog when changing a visible skill", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const catalog = [skill("first", "Coverage", true)];
    let linked = [
      { skill_id: "first", enabled: true },
      { skill_id: "other", enabled: true },
    ];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (new URL(url).pathname === "/skills") return Response.json(catalog);
      if (init?.method === "POST") linked = JSON.parse(String(init.body)).links;
      return Response.json(
        linked.map((entry, order) => ({ ...entry, order, agent_id: agents[0] })),
      );
    });
    vi.stubGlobal("fetch", fetch);
    render(editor(agents[0], client));

    expect(
      await screen.findByText(
        "1 linked skill isn’t visible in this catalog view. Saved links are kept.",
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Enable Coverage for this agent" }));
    fireEvent.click(screen.getByRole("button", { name: "Save skills" }));

    expect(await screen.findByText("Agent skills saved")).toBeInTheDocument();
    expect(fetch.mock.calls.find(([, request]) => request?.method === "POST")?.[1]?.body).toBe(
      '{"links":[{"skill_id":"first","enabled":false},{"skill_id":"other","enabled":true}]}',
    );

    catalog.push(skill("other", "Newly linked rules", true));
    fireEvent.click(screen.getByRole("button", { name: "Refresh links and catalog" }));
    expect(
      await screen.findByRole("checkbox", { name: "Enable Newly linked rules for this agent" }),
    ).toBeChecked();
  });
});
