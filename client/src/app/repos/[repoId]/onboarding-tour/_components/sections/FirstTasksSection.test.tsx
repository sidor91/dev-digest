import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { messages, renderWithMessages } from "./renderWithMessages";
import { FirstTasksSection } from "./FirstTasksSection";

const SHA = "c".repeat(40);
const base = { repoFullName: "acme/payments", commitSha: SHA };

afterEach(cleanup);

it("shows marker, path:line, and text, linked to the line at the tour commit in a new tab (AC-49)", () => {
  renderWithMessages(
    <FirstTasksSection
      tasks={[
        { path: "src/api/charge.ts", line: 42, marker: "TODO", text: "TODO: handle retries" },
      ]}
      {...base}
    />,
  );
  const row = screen.getByRole("listitem");
  expect(within(row).getByText("TODO", { selector: "span" })).toBeInTheDocument();
  expect(within(row).getByText("TODO: handle retries")).toBeInTheDocument();
  const link = within(row).getByRole("link", { name: "src/api/charge.ts:42" });
  expect(link).toHaveAttribute(
    "href",
    `https://github.com/acme/payments/blob/${SHA}/src/api/charge.ts#L42`,
  );
  expect(link).toHaveAttribute("target", "_blank");
  expect(link.getAttribute("rel")).toContain("noopener");
});

it("cuts a 300-character task to 200 characters including the ellipsis (AC-49)", () => {
  const text = "a".repeat(200) + "b".repeat(100);
  renderWithMessages(
    <FirstTasksSection tasks={[{ path: "x.ts", line: 1, marker: "FIXME", text }]} {...base} />,
  );
  const shown = screen.getByText(/^a+/);
  expect(shown.textContent).toBe("a".repeat(199) + "…");
  expect(Array.from(shown.textContent!)).toHaveLength(200);
  expect(screen.queryByText(/b/)).not.toBeInTheDocument();
});

it("keeps a task of exactly 200 characters whole", () => {
  const text = "c".repeat(200);
  renderWithMessages(
    <FirstTasksSection tasks={[{ path: "x.ts", line: 1, marker: "TODO", text }]} {...base} />,
  );
  expect(screen.getByText(text)).toBeInTheDocument();
});

it("shows the task text as plain text, never as Markdown or HTML (AC-49)", () => {
  const text = "TODO: **bold** <b>tag</b> [x](https://e.test) <img src=x onerror=alert(1)>";
  const { container } = renderWithMessages(
    <FirstTasksSection tasks={[{ path: "x.ts", line: 1, marker: "TODO", text }]} {...base} />,
  );
  expect(screen.getByText(text)).toBeInTheDocument();
  expect(container.querySelector("strong, b, img")).toBeNull();
  expect(screen.getAllByRole("link")).toHaveLength(1);
});

it("lists the tasks in the stored order", () => {
  renderWithMessages(
    <FirstTasksSection
      tasks={[
        { path: "a.ts", line: 3, marker: "TODO", text: "TODO: one" },
        { path: "b.ts", line: 9, marker: "FIXME", text: "FIXME: two" },
      ]}
      {...base}
    />,
  );
  const rows = screen.getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  expect(within(rows[0]!).getByText("TODO: one")).toBeInTheDocument();
  expect(within(rows[1]!).getByText("FIXME: two")).toBeInTheDocument();
});

it("says no TODO or FIXME was found when there are no tasks (AC-50)", () => {
  renderWithMessages(<FirstTasksSection tasks={[]} {...base} />);
  expect(screen.getByText(messages.cards.noFirstTasks)).toBeInTheDocument();
  expect(screen.queryByRole("list")).not.toBeInTheDocument();
});
