import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { FindingRecord } from "@devdigest/shared";
import messages from "../../../../../../../../messages/en/prReview.json";
import { FindingCard } from "./FindingCard";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const FINDING: FindingRecord = {
  id: "f1",
  severity: "CRITICAL",
  category: "security",
  title: "Hardcoded Stripe secret key",
  file: "src/config.ts",
  start_line: 11,
  end_line: 11,
  rationale: "A **live** Stripe key is committed in source.",
  suggestion: "Move the key to an environment variable.",
  confidence: 0.95,
  kind: "finding",
  trifecta_components: null,
  evidence: null,
  review_id: "r1",
  accepted_at: null,
  dismissed_at: null,
};

function renderWithIntl(ui: React.ReactElement) {
  return render(
    <NextIntlClientProvider locale="en" messages={{ prReview: messages }}>
      {ui}
    </NextIntlClientProvider>,
  );
}

describe("FindingCard (smoke, both themes)", () => {
  (["dark", "light"] as const).forEach((theme) => {
    it(`renders severity + file:line + rationale in ${theme}`, () => {
      renderWithIntl(
        <div data-theme={theme}>
          <FindingCard f={FINDING} defaultExpanded onAction={() => {}} />
        </div>,
      );
      expect(screen.getByText("Hardcoded Stripe secret key")).toBeInTheDocument();
      expect(screen.getByText("src/config.ts:11")).toBeInTheDocument();
      // category label is shown alongside the severity badge
      expect(screen.getByText("security")).toBeInTheDocument();
    });
  });

  it("exposes a keyboard-operable disclosure and hides details when collapsed", () => {
    renderWithIntl(<FindingCard f={FINDING} defaultExpanded />);
    const disclosure = screen.getByRole("button", { name: /Hardcoded Stripe secret key/ });
    expect(disclosure).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(FINDING.title).parentElement).toHaveStyle({
      whiteSpace: "normal",
      overflow: "visible",
    });
    fireEvent.click(disclosure);
    expect(disclosure).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText(FINDING.title).parentElement).toHaveStyle({
      whiteSpace: "nowrap",
      overflow: "hidden",
    });
    expect(screen.queryByText("src/config.ts:11")).not.toBeInTheDocument();
    disclosure.focus();
    fireEvent.click(disclosure);
    expect(screen.getByText("src/config.ts:11")).toBeInTheDocument();
  });

  it("fires accept/dismiss actions", () => {
    const onAction = vi.fn();
    renderWithIntl(<FindingCard f={FINDING} defaultExpanded onAction={onAction} />);
    fireEvent.click(screen.getByText("Accept"));
    expect(onAction).toHaveBeenCalledWith("accept");
    fireEvent.click(screen.getByText("Dismiss"));
    expect(onAction).toHaveBeenCalledWith("dismiss");
  });
});

describe("FindingCard — border styles on rerender", () => {
  it("does not mix shorthand and longhand border properties when `focused` changes", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const card = (focused: boolean) => (
      <NextIntlClientProvider locale="en" messages={{ prReview: messages }}>
        <FindingCard f={FINDING} focused={focused} />
      </NextIntlClientProvider>
    );
    const { rerender } = render(card(false));

    rerender(card(true));

    const conflictWarnings = consoleError.mock.calls.filter((args) =>
      args.some((arg) => String(arg).includes("conflicting property")),
    );
    // Moving focus to another card must not make React warn about updating a border
    // shorthand next to a border longhand.
    expect(conflictWarnings).toEqual([]);
  });

  it("keeps a 3px severity-coloured left edge and 1px other edges, tinted when focused", () => {
    const { container } = renderWithIntl(<FindingCard f={FINDING} focused />);
    const card = container.querySelector<HTMLElement>("[data-finding-id]")!;
    // The visual design: a thick left accent in the severity colour, thin sides elsewhere.
    expect(card.style.borderLeftWidth).toBe("3px");
    expect(card.style.borderTopWidth).toBe("1px");
    expect(card.style.borderRightWidth).toBe("1px");
    expect(card.style.borderBottomWidth).toBe("1px");
    // Focus tints every side with the severity colour; the left side always has it.
    const left = card.style.borderLeftColor;
    expect(left).not.toBe("");
    expect(card.style.borderTopColor).toBe(left);
    expect(card.style.borderRightColor).toBe(left);
    expect(card.style.borderBottomColor).toBe(left);
  });
});

describe("FindingCard — Turn into eval case", () => {
  const AGENT = { id: "agent-1", exists: true };
  const evalButton = () => screen.getByRole("button", { name: "Turn into eval case" });

  it("is disabled with a hint while the finding is undecided", () => {
    renderWithIntl(<FindingCard f={FINDING} defaultExpanded evalAgent={AGENT} />);
    // EP AC-1: the action is disabled and says why.
    expect(evalButton()).toBeDisabled();
    expect(evalButton()).toHaveAccessibleDescription("Accept or dismiss this finding first");
  });

  it("is disabled with a hint when the producing agent was deleted", () => {
    const accepted = { ...FINDING, accepted_at: "2026-12-01T00:00:00.000Z" };
    renderWithIntl(<FindingCard f={accepted} defaultExpanded evalAgent={{ id: null }} />);
    // EP AC-7: the action is disabled and names the deleted agent as the reason.
    expect(evalButton()).toBeDisabled();
    expect(evalButton()).toHaveAccessibleDescription(
      "The agent that produced this finding was deleted",
    );
  });

  it.each([
    ["accepted", { accepted_at: "2026-12-01T00:00:00.000Z" }],
    ["dismissed", { dismissed_at: "2026-12-01T00:00:00.000Z" }],
  ])("opens the case editor for a %s finding without saving anything", (_label, decided) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const onAction = vi.fn();
    renderWithIntl(
      <FindingCard
        f={{ ...FINDING, ...decided }}
        defaultExpanded
        evalAgent={AGENT}
        onAction={onAction}
      />,
    );
    // A native button, so keyboard users can reach and press it.
    expect(evalButton().tagName).toBe("BUTTON");
    expect(evalButton()).toHaveAttribute("type", "button");
    expect(evalButton()).toBeEnabled();

    fireEvent.click(evalButton());

    // EP AC-2, AC-3: the editor opens pre-filled from this finding of this agent.
    expect(router.push).toHaveBeenCalledWith("/agents/agent-1/evals/new?finding=f1");
    // Nothing is saved and the finding is not changed.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onAction).not.toHaveBeenCalled();
  });

  it("is not offered where the card does not know the producing agent", () => {
    renderWithIntl(<FindingCard f={FINDING} defaultExpanded />);
    // Cards outside a review run, such as the diff view's, have no agent to build a case for.
    expect(screen.queryByRole("button", { name: "Turn into eval case" })).not.toBeInTheDocument();
  });
});
