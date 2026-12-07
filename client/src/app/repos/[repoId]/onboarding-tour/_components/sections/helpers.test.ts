import { expect, it } from "vitest";
import { MAX_PATH_CHARS, MAX_TASK_CHARS, shortenPath, truncateText } from "./helpers";

it("keeps a path of at most the limit whole", () => {
  const path = "a/".repeat(MAX_PATH_CHARS / 2);
  expect(path).toHaveLength(MAX_PATH_CHARS);
  expect(shortenPath(path)).toBe(path);
});

it("shortens a longer path in the middle to the limit plus the ellipsis, keeping both ends", () => {
  const path = `packages/${"x".repeat(100)}/index.ts`;
  const shown = shortenPath(path);
  expect(shown).toHaveLength(MAX_PATH_CHARS);
  expect(shown).toContain("…");
  expect(shown.startsWith("packages/")).toBe(true);
  expect(shown.endsWith("/index.ts")).toBe(true);
});

it("keeps text of at most 200 characters whole and cuts longer text to 200 including the ellipsis (AC-49)", () => {
  const exact = "t".repeat(MAX_TASK_CHARS);
  expect(truncateText(exact)).toBe(exact);
  const cut = truncateText(exact + "u");
  expect(Array.from(cut)).toHaveLength(MAX_TASK_CHARS);
  expect(cut).toBe("t".repeat(MAX_TASK_CHARS - 1) + "…");
});

it("does not split a character outside the basic plane when cutting", () => {
  const text = "😀".repeat(MAX_TASK_CHARS + 5);
  expect(truncateText(text)).toBe("😀".repeat(MAX_TASK_CHARS - 1) + "…");
});
