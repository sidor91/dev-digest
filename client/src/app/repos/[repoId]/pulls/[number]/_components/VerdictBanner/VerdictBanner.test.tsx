import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../../../../../messages/en/prReview.json";
import { VerdictBanner } from "./VerdictBanner";

afterEach(cleanup);

function renderWithIntl(ui: React.ReactElement) {
  return render(
    <NextIntlClientProvider locale="en" messages={{ prReview: messages }}>
      {ui}
    </NextIntlClientProvider>,
  );
}

describe("VerdictBanner (smoke)", () => {
  it("shows verdict label + score + finding/blocker counts", () => {
    renderWithIntl(
      <VerdictBanner
        verdict="request_changes"
        summary="Hardcoded secret introduced."
        score={42}
        findingsCount={1}
        blockers={1}
        agentName="Security Reviewer"
      />,
    );
    expect(screen.getByText("Request changes")).toBeInTheDocument();
    expect(screen.getByText("42")).toBeInTheDocument();
    expect(screen.getByText(/1 findings · 1 blockers/)).toBeInTheDocument();
  });
});

describe("VerdictBanner without a review (PR Brief)", () => {
  it("shows only the summary when the verdict is null: no verdict label, counts, or score", () => {
    renderWithIntl(
      <VerdictBanner
        verdict={null}
        summary="Adds a rate limiter."
        score={null}
        findingsCount={0}
        blockers={0}
      />,
    );
    expect(screen.getByText("Adds a rate limiter.")).toBeInTheDocument();
    expect(screen.queryByText(/Request changes|Approve|Comment/)).not.toBeInTheDocument();
    expect(screen.queryByText(/findings/)).not.toBeInTheDocument();
    expect(screen.queryByText("PR SCORE")).not.toBeInTheDocument();
  });

  it("renders the actions slot next to the summary", () => {
    renderWithIntl(
      <VerdictBanner
        verdict="approve"
        summary="Fine."
        score={90}
        findingsCount={0}
        blockers={0}
        actions={<button type="button">Refresh brief</button>}
      />,
    );
    expect(screen.getByRole("button", { name: "Refresh brief" })).toBeInTheDocument();
    expect(screen.getByText("Approve")).toBeInTheDocument();
  });
});
