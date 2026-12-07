import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import messages from "../../../../messages/en/context.json";
import { DocumentRow } from "./DocumentRow";

afterEach(cleanup);

const longFolder = "packages/payments/services/settlement/internal/reconciliation/specs";
const document = {
  path: `${longFolder}/ledger-close.md`,
  name: "ledger-close.md",
  folder: longFolder,
  type: "specs" as const,
  tokens: 2048,
};

function renderRow(props: Partial<Parameters<typeof DocumentRow>[0]> = {}) {
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ context: messages }}>
      <ul>
        <DocumentRow document={document} {...props} />
      </ul>
    </NextIntlClientProvider>,
  );
  return within(screen.getByRole("listitem", { name: document.path }));
}

it("shortens a long folder in the middle and keeps the full path on hover", () => {
  const row = renderRow();

  expect(screen.getByRole("listitem")).toHaveAttribute("title", document.path);
  const folder = row.getByText(/^packages\/payme.*….*reconciliation\/specs$/);
  expect(folder.textContent!.length).toBe(48);
  expect(row.getByText("specs", { selector: "[data-doc-type]" })).toBeVisible();
  expect(row.getByText("2,048 tokens")).toBeVisible();
});

it("selects the document by path and places caller controls around the body", () => {
  const onSelect = vi.fn();
  const row = renderRow({
    onSelect,
    selected: true,
    leading: <input type="checkbox" aria-label="Attach" />,
    trailing: <button type="button">Preview</button>,
  });

  const body = row.getByRole("button", { name: /ledger-close\.md/ });
  expect(body).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(body);
  expect(onSelect).toHaveBeenCalledWith(document.path);
  expect(row.getByRole("checkbox", { name: "Attach" })).toBeInTheDocument();
  expect(row.getByRole("button", { name: "Preview" })).toBeInTheDocument();
});
