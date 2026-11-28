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

it("uses the shell navigation message for the Conventions link", () => {
  const shell = { ...shellMessages, nav: { ...shellMessages.nav, conventions: "Repository rules" } };
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ shell }}>
      <AppShell><main>Fixture</main></AppShell>
    </NextIntlClientProvider>,
  );

  expect(within(screen.getByRole("complementary")).getByRole("link", { name: "Repository rules" }))
    .toHaveAttribute("href", "/repos/fixture/conventions");
});
