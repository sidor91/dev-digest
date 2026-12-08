import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { messages, renderWithMessages } from "./renderWithMessages";
import { FileListSection } from "./FileListSection";

const SHA = "b".repeat(40);
const base = { repoFullName: "acme/payments", commitSha: SHA };

afterEach(cleanup);

const critical = [
  { path: "src/server.ts", importers: 14, reason: "App bootstrap" },
  { path: "src/lib/redis.ts", importers: 3, reason: null },
];

it("shows path, importer count, and reason for each critical path (AC-30, AC-36)", () => {
  renderWithMessages(<FileListSection variant="critical" items={critical} {...base} />);
  const row = screen.getByText("src/server.ts").closest("li") as HTMLElement;
  expect(within(row).getByText("imported by 14 files")).toBeInTheDocument();
  expect(within(row).getByText("App bootstrap")).toBeInTheDocument();
});

it('says "1 file" for a single importer and "N files" otherwise (AC-30)', () => {
  renderWithMessages(
    <FileListSection
      variant="critical"
      items={[
        { path: "a.ts", importers: 1, reason: null },
        { path: "b.ts", importers: 0, reason: null },
      ]}
      {...base}
    />,
  );
  expect(screen.getByText("imported by 1 file")).toBeInTheDocument();
  expect(screen.getByText("imported by 0 files")).toBeInTheDocument();
});

it("shows a file without a reason when the model gave none (AC-38)", () => {
  renderWithMessages(<FileListSection variant="critical" items={critical} {...base} />);
  const row = screen.getByText("src/lib/redis.ts").closest("li") as HTMLElement;
  expect(within(row).getByText("imported by 3 files")).toBeInTheDocument();
  // The path, the count, the number-free Open link: nothing else, no placeholder.
  expect(row).toHaveTextContent(/^src\/lib\/redis\.ts\s*imported by 3 files\s*Open$/);
});

it("links Open to the file at the tour commit in a new tab, with the path encoded (AC-36)", () => {
  renderWithMessages(
    <FileListSection
      variant="critical"
      items={[{ path: "src/my file#1.ts", importers: 1, reason: null }]}
      {...base}
    />,
  );
  const link = screen.getByRole("link", { name: /Open/ });
  expect(link).toHaveAttribute(
    "href",
    `https://github.com/acme/payments/blob/${SHA}/src/my%20file%231.ts`,
  );
  expect(link).toHaveAttribute("target", "_blank");
  expect(link.getAttribute("rel")).toContain("noopener");
  expect(link).toHaveTextContent("Open");
});

it("shortens a long path in the middle and keeps the full path in the title (AC-36)", () => {
  const long = `packages/${"deeply-nested/".repeat(8)}module/index.ts`;
  renderWithMessages(
    <FileListSection
      variant="critical"
      items={[{ path: long, importers: 2, reason: null }]}
      {...base}
    />,
  );
  const shown = screen.getByTitle(long);
  expect(shown.textContent!.length).toBeLessThan(long.length);
  expect(shown.textContent).toContain("…");
  expect(shown.textContent!.startsWith("packages/")).toBe(true);
  expect(shown.textContent!.endsWith("module/index.ts")).toBe(true);
});

it("shows a short path whole", () => {
  renderWithMessages(<FileListSection variant="critical" items={critical} {...base} />);
  expect(screen.getByText("src/server.ts")).toHaveAttribute("title", "src/server.ts");
});

it("numbers the reading path rows in order and shows no importer count (AC-36)", () => {
  renderWithMessages(
    <FileListSection
      variant="reading"
      items={[
        { path: "src/server.ts", reason: "Start here" },
        { path: "src/api/index.ts", reason: null },
        { path: "src/auth.ts", reason: "Auth" },
      ]}
      {...base}
    />,
  );
  const rows = screen.getAllByRole("listitem");
  expect(rows).toHaveLength(3);
  expect(screen.getByRole("list").tagName).toBe("OL");
  ["1", "2", "3"].forEach((n, i) => expect(within(rows[i]!).getByText(n)).toBeInTheDocument());
  expect(within(rows[0]!).getByText("src/server.ts")).toBeInTheDocument();
  expect(within(rows[2]!).getByText("src/auth.ts")).toBeInTheDocument();
  expect(screen.queryByText(/imported by/)).not.toBeInTheDocument();
  expect(within(rows[1]!).getByRole("link", { name: /Open/ })).toHaveAttribute(
    "href",
    `https://github.com/acme/payments/blob/${SHA}/src/api/index.ts`,
  );
});

it("does not number the critical paths", () => {
  renderWithMessages(<FileListSection variant="critical" items={critical} {...base} />);
  const row = screen.getByText("src/server.ts").closest("li") as HTMLElement;
  expect(within(row).queryByText("1")).not.toBeInTheDocument();
});

it("says no eligible file was ranked when Critical paths is empty (AC-39)", () => {
  renderWithMessages(<FileListSection variant="critical" items={[]} {...base} />);
  expect(screen.getByText(messages.cards.noCriticalPaths)).toBeInTheDocument();
  expect(screen.queryByRole("list")).not.toBeInTheDocument();
});

it("says there is no start file when the reading path is empty (AC-40)", () => {
  renderWithMessages(<FileListSection variant="reading" items={[]} {...base} />);
  expect(screen.getByText(messages.cards.noReadingPath)).toBeInTheDocument();
  expect(screen.queryByRole("list")).not.toBeInTheDocument();
});
