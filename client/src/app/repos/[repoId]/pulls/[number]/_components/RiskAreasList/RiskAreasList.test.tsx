import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { Risk } from "@devdigest/shared/contracts/brief";
import briefMessages from "../../../../../../../../messages/en/brief.json";
import { RiskAreasList, type RiskAreasListProps } from "./RiskAreasList";

afterEach(cleanup);

const m = briefMessages;
const CHANGED = ["src/middleware/ratelimit.ts", "package.json"];

function risk(overrides: Partial<Risk> = {}): Risk {
  return {
    kind: "security",
    title: "Auth surface touched",
    explanation: "The limiter key comes from a header the client controls.",
    severity: "high",
    file_refs: ["src/middleware/ratelimit.ts"],
    ...overrides,
  };
}

function renderList(props: Partial<RiskAreasListProps> = {}) {
  return render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ brief: m }}>
      <RiskAreasList risks={[risk()]} changedFiles={CHANGED} onOpenFile={vi.fn()} {...props} />
    </NextIntlClientProvider>,
  );
}

const list = () => screen.getByRole("list", { name: m.riskAreas.title });

describe("RiskAreasList", () => {
  it("shows each risk with its title, a severity icon with text, and its file paths without lines (AC-37)", () => {
    renderList({
      risks: [
        risk(),
        risk({ title: "New dependency: ioredis", severity: "medium", file_refs: ["package.json"] }),
        risk({
          title: "Adds Redis round-trip per request",
          severity: "low",
          file_refs: ["src/middleware/ratelimit.ts", "src/server.ts"],
        }),
      ],
    });

    const items = Array.from(list().children);
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent(m.severity.high);
    expect(items[0]).toHaveTextContent("Auth surface touched");
    expect(items[0]).toHaveTextContent("src/middleware/ratelimit.ts");
    expect(items[1]).toHaveTextContent(m.severity.medium);
    expect(items[1]).toHaveTextContent("package.json");
    expect(items[2]).toHaveTextContent(m.severity.low);
    expect(items[2]).toHaveTextContent("src/server.ts");
    expect(items[0]!.querySelector("svg[aria-hidden='true']")).not.toBeNull();
    expect(list()).not.toHaveTextContent(/ratelimit\.ts:\d/);
  });

  it("shows the explanation only after the risk is expanded with a native, keyboard-operable button (AC-38)", () => {
    renderList();
    const expand = screen.getByRole("button", {
      name: "Show explanation for Auth surface touched",
    });
    expect(expand.tagName).toBe("BUTTON");
    expect(expand).toHaveAttribute("type", "button");
    expect(expand).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(risk().explanation)).not.toBeInTheDocument();

    fireEvent.click(expand);

    expect(screen.getByText(risk().explanation)).toBeVisible();
    const collapse = screen.getByRole("button", {
      name: "Hide explanation for Auth surface touched",
    });
    expect(collapse).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(collapse.getAttribute("aria-controls")!)).toHaveTextContent(
      risk().explanation,
    );
    fireEvent.click(collapse);
    expect(screen.queryByText(risk().explanation)).not.toBeInTheDocument();
  });

  it("opens a changed file of a risk in Files changed (AC-39)", () => {
    const onOpenFile = vi.fn();
    renderList({ onOpenFile });

    fireEvent.click(
      screen.getByRole("button", { name: "Open src/middleware/ratelimit.ts in Files changed" }),
    );

    expect(onOpenFile).toHaveBeenCalledTimes(1);
    expect(onOpenFile).toHaveBeenCalledWith("src/middleware/ratelimit.ts");
  });

  it("shows a blast radius file that is not a changed file as plain text without a link (AC-40)", () => {
    renderList({
      risks: [risk({ file_refs: ["src/middleware/ratelimit.ts", "src/api/public/index.ts"] })],
    });

    expect(screen.getByText("src/api/public/index.ts")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /src\/api\/public\/index\.ts/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /src\/api\/public\/index\.ts/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("src/api/public/index.ts").closest("button, a")).toBeNull();
  });

  it("shows the noRisks message when the brief has no risk (AC-41)", () => {
    renderList({ risks: [] });

    expect(screen.getByText(m.noRisks)).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: m.riskAreas.title })).not.toBeInTheDocument();
  });

  it("renders model-written title, explanation, and paths as plain text (AC-48)", () => {
    renderList({
      risks: [
        risk({
          title: "<b>bold</b> **strong**",
          explanation: "<img src=x onerror=alert(1)> _em_",
          file_refs: ["<i>x</i>.ts"],
        }),
      ],
    });

    expect(screen.getByText("<b>bold</b> **strong**")).toBeInTheDocument();
    expect(screen.getByText("<i>x</i>.ts")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Show explanation/ }));
    expect(screen.getByText("<img src=x onerror=alert(1)> _em_")).toBeInTheDocument();
    expect(document.querySelector("b, i, img, strong, em")).toBeNull();
  });

  it("shortens a long path in the middle and keeps the full path on hover", () => {
    const long =
      "src/modules/very/deeply/nested/folder/structure/with/many/levels/rate-limit-middleware.ts";
    renderList({ risks: [risk({ file_refs: [long] })], changedFiles: [long] });

    const button = screen.getByRole("button", { name: `Open ${long} in Files changed` });
    expect(button).toHaveAttribute("title", long);
    expect(button.textContent).toContain("…");
    expect(button.textContent!.length).toBeLessThan(long.length);
  });

  it("shows a busy Risk areas skeleton while the brief generates (AC-3)", () => {
    renderList({ loading: true });

    expect(screen.getByRole("group", { name: m.riskAreas.title })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(screen.queryByText("Auth surface touched")).not.toBeInTheDocument();
  });
});
