import { cleanup, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import shellMessages from "../../../messages/en/shell.json";
import { AppShell } from "./AppShell";

vi.mock("next/navigation", () => ({
  usePathname: () => "/repos/fixture/conventions",
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("../../lib/repo-context", () => ({
  useActiveRepo: () => ({ repoId: "fixture", repos: [], activeRepo: null, setRepoId: vi.fn() }),
}));
vi.mock("../../lib/hooks", () => ({
  usePulls: () => ({ data: [] }),
  useDeleteRepo: () => ({ mutate: vi.fn() }),
}));

afterEach(cleanup);

it("lists Onboarding Tour between Pull Requests and Project Context and CI Runs last under Workspace and groups Skills, Agents, the localized Conventions link and Eval Dashboard under Skills Lab", () => {
  const shell = {
    ...shellMessages,
    nav: { ...shellMessages.nav, conventions: "Repository rules" },
  };
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ shell }}>
      <AppShell>
        <main>Fixture</main>
      </AppShell>
    </NextIntlClientProvider>,
  );

  const sidebar = within(screen.getByRole("complementary"));
  const workspace = within(sidebar.getByRole("group", { name: "WORKSPACE" }));
  expect(workspace.getAllByRole("link")).toEqual([
    workspace.getByRole("link", { name: /Pull Requests/ }),
    workspace.getByRole("link", { name: "Onboarding Tour" }),
    workspace.getByRole("link", { name: "Project Context" }),
    workspace.getByRole("link", { name: "CI Runs" }),
  ]);
  expect(workspace.getByRole("link", { name: "CI Runs" })).toHaveAttribute("href", "/ci-runs");
  expect(workspace.getByRole("link", { name: "Onboarding Tour" })).toHaveAttribute(
    "href",
    "/repos/fixture/onboarding-tour",
  );
  expect(workspace.getByRole("link", { name: "Project Context" })).toHaveAttribute(
    "href",
    "/repos/fixture/context",
  );

  const skillsLab = within(sidebar.getByRole("group", { name: "SKILLS LAB" }));
  expect(skillsLab.getAllByRole("link")).toEqual([
    skillsLab.getByRole("link", { name: "Skills" }),
    skillsLab.getByRole("link", { name: "Agents" }),
    skillsLab.getByRole("link", { name: "Repository rules" }),
    skillsLab.getByRole("link", { name: "Eval Dashboard" }),
  ]);
  expect(skillsLab.getByRole("link", { name: "Repository rules" })).toHaveAttribute(
    "href",
    "/repos/fixture/conventions",
  );
  // EP AC-59: the Skills Lab group ends with the "Eval Dashboard" item, which opens /evals.
  expect(skillsLab.getByRole("link", { name: "Eval Dashboard" })).toHaveAttribute("href", "/evals");
});

it("shows a Multi-Agent Review item under a Global group that opens Configure run (AC-35)", () => {
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ shell: shellMessages }}>
      <AppShell>
        <main>Fixture</main>
      </AppShell>
    </NextIntlClientProvider>,
  );

  const global = within(
    within(screen.getByRole("complementary")).getByRole("group", { name: "GLOBAL" }),
  );
  expect(global.getAllByRole("link")).toEqual([
    global.getByRole("link", { name: "Multi-Agent Review" }),
  ]);
  expect(global.getByRole("link", { name: "Multi-Agent Review" })).toHaveAttribute(
    "href",
    "/multi-agent-review",
  );
});
