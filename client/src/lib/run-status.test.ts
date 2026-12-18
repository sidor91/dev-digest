import { describe, expect, it } from "vitest";
import { isActiveRunStatus } from "./run-status";

describe("isActiveRunStatus", () => {
  it.each([
    ["queued", true],
    ["running", true],
    ["done", false],
    ["failed", false],
    ["cancelled", false],
    [null, false],
    [undefined, false],
  ])("status %s is active: %s", (status, active) => {
    // Only a run waiting for a slot or under review has not ended.
    expect(isActiveRunStatus(status)).toBe(active);
  });
});
