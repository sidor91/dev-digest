import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReviewFocusItem } from "@devdigest/shared/contracts/brief";
import briefMessages from "../../../../../../../../messages/en/brief.json";
import { ReviewFocusList, type ReviewFocusListProps } from "./ReviewFocusList";

afterEach(cleanup);

const m = briefMessages;
const ITEMS: ReviewFocusItem[] = [
  { file: "src/config.ts", line: 12, reason: "live Stripe key committed in plaintext" },
  {
    file: "src/api/public/webhooks.ts",
    line: 61,
    reason: "callback_url forwards the account token",
  },
  { file: "src/api/users.ts", line: 1450, reason: "N+1 query under the new limiter" },
];

function renderList(props: Partial<ReviewFocusListProps> = {}) {
  return render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ brief: m }}>
      <ReviewFocusList items={ITEMS} onOpenFile={vi.fn()} {...props} />
    </NextIntlClientProvider>,
  );
}

const list = () => screen.getByRole("list", { name: m.focus.title });

describe("ReviewFocusList", () => {
  it("shows the title with the number of items and each item as file:line — reason in stored order (AC-42)", () => {
    renderList();

    const heading = screen.getByRole("heading", { name: new RegExp(`^${m.focus.title}`) });
    expect(heading).toHaveTextContent(`${m.focus.title}3`);
    const items = within(list()).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "src/config.ts:12 — live Stripe key committed in plaintext",
      "src/api/public/webhooks.ts:61 — callback_url forwards the account token",
      "src/api/users.ts:1450 — N+1 query under the new limiter",
    ]);
  });

  it("opens the item's file and line in Files changed when the item is selected (AC-43 callback)", () => {
    const onOpenFile = vi.fn();
    renderList({ onOpenFile });

    const button = screen.getByRole("button", { name: /^src\/api\/public\/webhooks\.ts:61/ });
    expect(button.tagName).toBe("BUTTON");
    expect(button).toHaveAttribute("type", "button");
    fireEvent.click(button);

    expect(onOpenFile).toHaveBeenCalledTimes(1);
    expect(onOpenFile).toHaveBeenCalledWith("src/api/public/webhooks.ts", 61);
  });

  it("says the brief names no place to start when there is no item (AC-46)", () => {
    renderList({ items: [] });

    expect(screen.getByText(m.focus.empty)).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: m.focus.title })).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: new RegExp(`^${m.focus.title}`) }),
    ).toHaveTextContent(`${m.focus.title}0`);
  });

  it("renders a model-written reason and path as plain text (AC-48)", () => {
    renderList({
      items: [
        {
          file: "<i>x</i>.ts",
          line: 3,
          reason: "<b>bold</b> **strong** <img src=x onerror=alert(1)>",
        },
      ],
    });

    expect(within(list()).getByRole("listitem")).toHaveTextContent(
      "<i>x</i>.ts:3 — <b>bold</b> **strong** <img src=x onerror=alert(1)>",
    );
    expect(document.querySelector("b, i, img, strong")).toBeNull();
  });

  it("shortens a long path in the middle and keeps the full file and line on hover", () => {
    const long =
      "src/modules/very/deeply/nested/folder/structure/with/many/levels/rate-limit-middleware.ts";
    renderList({ items: [{ file: long, line: 7, reason: "Why" }] });

    const button = within(list()).getByRole("button");
    expect(button).toHaveAttribute("title", `${long}:7`);
    expect(button.textContent).toContain("…");
    expect(button.textContent).toMatch(/:7 — Why$/);
  });

  it("shows a busy Review focus skeleton while the brief generates (AC-3)", () => {
    renderList({ loading: true });

    expect(screen.getByRole("group", { name: m.focus.title })).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText(/src\/config\.ts/)).not.toBeInTheDocument();
  });
});
