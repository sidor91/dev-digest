import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { messages, renderWithMessages } from "./renderWithMessages";
import { RunStepsSection } from "./RunStepsSection";

const steps = [
  { folder: "", command: "pnpm install", note: null, source_path: "README.md" },
  {
    folder: "",
    command: "cp .env.example .env",
    note: "add OPENAI + STRIPE keys",
    source_path: ".env.example",
  },
  {
    folder: "client",
    command: "pnpm dev",
    note: "http://localhost:3000",
    source_path: "client/package.json",
  },
];

let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});
afterEach(() => {
  cleanup();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
});

it("shows the review warning above the commands (AC-45)", () => {
  renderWithMessages(<RunStepsSection steps={steps} />);
  const warning = screen.getByText(messages.cards.runWarning);
  expect(warning.textContent).toBe(
    "Commands come from the repository files. Review them before you run them.",
  );
  const list = screen.getByRole("list");
  expect(warning.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("numbers the steps in the stored order (AC-44)", () => {
  renderWithMessages(<RunStepsSection steps={steps} />);
  const rows = screen.getAllByRole("listitem");
  expect(rows).toHaveLength(3);
  expect(screen.getByRole("list").tagName).toBe("OL");
  expect(within(rows[0]!).getByText("1")).toBeInTheDocument();
  expect(within(rows[0]!).getByText("pnpm install")).toBeInTheDocument();
  expect(within(rows[1]!).getByText("2")).toBeInTheDocument();
  expect(within(rows[1]!).getByText("cp .env.example .env")).toBeInTheDocument();
  expect(within(rows[2]!).getByText("3")).toBeInTheDocument();
  expect(within(rows[2]!).getByText("pnpm dev")).toBeInTheDocument();
});

it("shows the folder only when the step is not in the root (AC-44)", () => {
  renderWithMessages(<RunStepsSection steps={steps} />);
  const rows = screen.getAllByRole("listitem");
  expect(within(rows[2]!).getByText("client")).toBeInTheDocument();
  expect(rows[0]).not.toHaveTextContent("client");
  expect(rows[1]).not.toHaveTextContent("client");
});

it("shows the note after the command and nothing when there is none (AC-44)", () => {
  renderWithMessages(<RunStepsSection steps={steps} />);
  const rows = screen.getAllByRole("listitem");
  const command = within(rows[1]!).getByText("cp .env.example .env");
  const note = within(rows[1]!).getByText("add OPENAI + STRIPE keys");
  expect(command.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(rows[0]!).queryByText(/#/)).not.toBeInTheDocument();
});

it("copies only the command, never the note or the folder (AC-44)", async () => {
  renderWithMessages(<RunStepsSection steps={steps} />);
  const rows = screen.getAllByRole("listitem");
  await act(async () => {
    fireEvent.click(within(rows[2]!).getByRole("button", { name: /copy/i }));
  });
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(writeText).toHaveBeenCalledWith("pnpm dev");
  await act(async () => {
    fireEvent.click(within(rows[1]!).getByRole("button", { name: /copy/i }));
  });
  expect(writeText).toHaveBeenLastCalledWith("cp .env.example .env");
});

it("confirms the copy on the clicked row only, then clears the confirmation", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    renderWithMessages(<RunStepsSection steps={steps} />);
    const rows = screen.getAllByRole("listitem");
    await act(async () => {
      fireEvent.click(within(rows[0]!).getByRole("button", { name: /copy/i }));
    });
    expect(within(rows[0]!).getByText(messages.cards.copied)).toBeInTheDocument();
    expect(within(rows[1]!).queryByText(messages.cards.copied)).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(screen.queryByText(messages.cards.copied)).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it('shows "Copy failed" on that row, not "Copied", when the clipboard refuses the write', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    writeText.mockRejectedValue(new Error("denied"));
    renderWithMessages(<RunStepsSection steps={steps} />);
    const rows = screen.getAllByRole("listitem");
    await act(async () => {
      fireEvent.click(within(rows[0]!).getByRole("button", { name: /copy/i }));
    });
    expect(writeText).toHaveBeenCalledWith("pnpm install");
    expect(within(rows[0]!).getByText("Copy failed")).toBeInTheDocument();
    expect(within(rows[1]!).queryByText("Copy failed")).not.toBeInTheDocument();
    expect(screen.queryByText(messages.cards.copied)).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(screen.queryByText("Copy failed")).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it('shows "Copy failed" when the browser offers no clipboard', async () => {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  renderWithMessages(<RunStepsSection steps={steps} />);
  await act(async () => {
    fireEvent.click(
      within(screen.getAllByRole("listitem")[0]!).getByRole("button", { name: /copy/i }),
    );
  });
  expect(screen.getByText("Copy failed")).toBeInTheDocument();
  expect(screen.queryByText(messages.cards.copied)).not.toBeInTheDocument();
});

it("says no run command was found, without the warning, when no step is kept (AC-46)", () => {
  renderWithMessages(<RunStepsSection steps={[]} />);
  expect(screen.getByText(messages.cards.noRunSteps)).toBeInTheDocument();
  expect(screen.queryByText(messages.cards.runWarning)).not.toBeInTheDocument();
  expect(screen.queryByRole("list")).not.toBeInTheDocument();
});
