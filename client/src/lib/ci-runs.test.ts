import { describe, expect, it } from "vitest";
import type { CiRun } from "@devdigest/shared";
import { newestFirst, verdictColors } from "./ci-runs";

const run = (id: string, ran_at: string) => ({ id, ran_at }) as CiRun;

describe("newestFirst", () => {
  it("orders by run time, newest first, without changing the input", () => {
    const a = run("a", "2026-12-17T09:00:00.000Z");
    const b = run("b", "2026-12-17T11:00:00.000Z");
    const c = run("c", "2026-12-16T11:00:00.000Z");
    const input = [a, b, c];
    expect(newestFirst(input).map((r) => r.id)).toEqual(["b", "a", "c"]);
    expect(input.map((r) => r.id)).toEqual(["a", "b", "c"]);
  });
});

describe("verdictColors", () => {
  it("gives each of the four verdicts its own colour pair", () => {
    const pairs = (["running", "passed", "blocked", "error"] as const).map((v) =>
      JSON.stringify(verdictColors(v)),
    );
    expect(new Set(pairs).size).toBe(4);
  });
});
