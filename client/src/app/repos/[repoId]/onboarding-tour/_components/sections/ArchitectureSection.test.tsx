import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderWithMessages } from "./renderWithMessages";
import { ArchitectureSection } from "./ArchitectureSection";

// The library is the boundary: our MermaidDiagram stays real.
const mermaid = vi.hoisted(() => ({
  initialize: vi.fn(),
  parse: vi.fn(),
  render: vi.fn(),
}));
vi.mock("mermaid", () => ({ default: mermaid }));

const DIAGRAM = "flowchart LR\n  client --> server";

beforeEach(() => {
  mermaid.parse.mockResolvedValue(true);
  mermaid.render.mockResolvedValue({ svg: '<svg data-testid="diagram-svg"></svg>' });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("renders the model summary as Markdown (AC-25)", () => {
  renderWithMessages(
    <ArchitectureSection
      architecture={{ summary_md: "A **Node** service using `src/server.ts`.", diagram: null }}
    />,
  );
  expect(screen.getByText("Node").tagName).toBe("STRONG");
  expect(screen.getByText("src/server.ts").tagName).toBe("CODE");
});

it("renders no diagram when the tour has none (AC-25)", async () => {
  renderWithMessages(
    <ArchitectureSection architecture={{ summary_md: "Summary", diagram: null }} />,
  );
  await act(async () => {});
  expect(mermaid.parse).not.toHaveBeenCalled();
  expect(screen.queryByTestId("diagram-svg")).not.toBeInTheDocument();
});

it("renders a valid diagram below the summary (AC-25)", async () => {
  renderWithMessages(
    <ArchitectureSection architecture={{ summary_md: "Summary", diagram: DIAGRAM }} />,
  );
  expect(await screen.findByTestId("diagram-svg")).toBeInTheDocument();
  expect(screen.getByText("Summary")).toBeInTheDocument();
  expect(mermaid.render).toHaveBeenCalledWith(expect.any(String), DIAGRAM);
});

it("shows only the summary, with no error text, when the diagram does not parse (AC-27)", async () => {
  mermaid.parse.mockResolvedValue(false);
  const { container } = renderWithMessages(
    <ArchitectureSection architecture={{ summary_md: "Summary", diagram: DIAGRAM }} />,
  );
  await waitFor(() => expect(mermaid.parse).toHaveBeenCalled());
  await act(async () => {});
  expect(mermaid.render).not.toHaveBeenCalled();
  expect(screen.queryByTestId("diagram-svg")).not.toBeInTheDocument();
  expect(screen.getByText("Summary")).toBeInTheDocument();
  expect(container).not.toHaveTextContent(/error|syntax|invalid|diagram/i);
});

it("shows only the summary when the diagram text is not Mermaid at all (AC-27)", async () => {
  const { container } = renderWithMessages(
    <ArchitectureSection
      architecture={{ summary_md: "Summary", diagram: "this is prose, not a diagram" }}
    />,
  );
  await act(async () => {});
  expect(mermaid.render).not.toHaveBeenCalled();
  expect(container).toHaveTextContent("Summary");
  expect(container).not.toHaveTextContent(/error|syntax|invalid|diagram/i);
});

it("shows only the summary when rendering throws (AC-27)", async () => {
  mermaid.render.mockRejectedValue(new Error("boom"));
  const { container } = renderWithMessages(
    <ArchitectureSection architecture={{ summary_md: "Summary", diagram: DIAGRAM }} />,
  );
  await waitFor(() => expect(mermaid.render).toHaveBeenCalled());
  await act(async () => {});
  expect(screen.queryByTestId("diagram-svg")).not.toBeInTheDocument();
  expect(container).not.toHaveTextContent(/boom|error/i);
});

it("does not turn raw HTML, images, or javascript: links in the summary into live elements (AC-28)", () => {
  const md = [
    "<script>window.__pwned = 1</script>",
    '<img src="https://evil.test/a.png" onerror="alert(1)">',
    "![logo](https://evil.test/leak.png)",
    "[bad](javascript:alert(1))",
    "[ok](https://example.com/docs)",
    "[mail](mailto:team@example.com)",
    "[rel](/repos/x)",
  ].join("\n\n");
  const { container } = renderWithMessages(
    <ArchitectureSection architecture={{ summary_md: md, diagram: null }} />,
  );

  expect(container.querySelector("script")).toBeNull();
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector("[onerror]")).toBeNull();
  expect(screen.getByText("bad").getAttribute("href")).toBeNull();
  expect(screen.getByRole("link", { name: "ok" })).toHaveAttribute(
    "href",
    "https://example.com/docs",
  );
  expect(screen.getByRole("link", { name: "mail" })).toHaveAttribute(
    "href",
    "mailto:team@example.com",
  );
  expect(screen.getByRole("link", { name: "rel" })).toHaveAttribute("href", "/repos/x");
});
