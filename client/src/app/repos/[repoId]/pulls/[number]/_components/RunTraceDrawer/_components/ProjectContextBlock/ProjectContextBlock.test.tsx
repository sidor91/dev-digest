import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ProjectContextTrace } from "@devdigest/shared";
import messages from "../../../../../../../../../../messages/en/runs.json";
import { ProjectContextBlock } from "./ProjectContextBlock";

const ARCH_TEXT =
  '<untrusted source="docs/architecture.md">\napi/ does not import db/\n\n  - keep layers\n</untrusted>';
const API_TEXT =
  '<untrusted source="specs/public-api.md">\nKeep the public API stable.\n</untrusted>';
const BLOCK = `## Project context\nThese documents come from this repository.\n\n${ARCH_TEXT}\n\n${API_TEXT}`;

const CONTEXT: ProjectContextTrace = {
  limit_tokens: 16000,
  total_tokens: 1530,
  documents: [
    {
      path: "docs/architecture.md",
      origin: "agent",
      status: "read",
      version: "head",
      tokens: 1200,
      text: ARCH_TEXT,
    },
    {
      path: "docs/gone.md",
      origin: "agent",
      status: "missing",
      version: null,
      tokens: null,
      text: null,
    },
    {
      path: "specs/public-api.md",
      origin: { skill_id: "s1", skill_name: "API" },
      status: "read",
      version: "head",
      tokens: 330,
      text: API_TEXT,
    },
    {
      path: "docs/huge.md",
      origin: "agent",
      status: "over_limit",
      version: "head",
      tokens: 20000,
      text: null,
    },
  ],
};

const exact = { normalizer: (text: string) => text };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ProjectContextBlock", () => {
  it("shows the total added tokens and opens each included document to the exact text sent (AC-36)", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    render(
      <NextIntlClientProvider locale="en" messages={{ runs: messages }}>
        <ProjectContextBlock block={BLOCK} context={CONTEXT} />
      </NextIntlClientProvider>,
    );

    const row = screen.getByRole("button", {
      name: "Project context — attached specs (untrusted) ~1,530 added tokens",
    });
    expect(row).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(row);
    expect(row).toHaveAttribute("aria-expanded", "true");

    // Only included documents are listed in the row; skipped ones are not sent.
    expect(screen.queryByRole("button", { name: /docs\/gone\.md/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /docs\/huge\.md/ })).not.toBeInTheDocument();

    const arch = screen.getByRole("button", { name: "docs/architecture.md 1,200 tokens" });
    expect(
      screen.getByRole("button", { name: "specs/public-api.md 330 tokens" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(ARCH_TEXT, exact)).not.toBeInTheDocument();
    fireEvent.click(arch);
    expect(screen.getByText(ARCH_TEXT, exact)).toBeInTheDocument();

    fireEvent.click(within(arch.parentElement!).getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith(ARCH_TEXT);
  });
});
