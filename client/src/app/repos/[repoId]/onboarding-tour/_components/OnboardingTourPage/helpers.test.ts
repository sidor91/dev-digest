import { expect, it } from "vitest";
import { formatCost } from "./helpers";

it("formats a cost of a cent or more with two decimals", () => {
  expect(formatCost(0.0421)).toBe("$0.04");
  expect(formatCost(12.3)).toBe("$12.30");
});

it("keeps four decimals below a cent so a small cost does not read as zero", () => {
  expect(formatCost(0.0042)).toBe("$0.0042");
  expect(formatCost(0)).toBe("$0.00");
});
