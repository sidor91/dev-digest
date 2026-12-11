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

it("lists Onboarding Tour between Pull Requests and Project Context under Workspace and groups Skills, Agents and the localized Conventions link under Skills Lab", () => {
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
  ]);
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
  ]);
  expect(skillsLab.getByRole("link", { name: "Repository rules" })).toHaveAttribute(
    "href",
    "/repos/fixture/conventions",
  );
});
