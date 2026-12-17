import { describe, expect, it } from "vitest";
import type { CiInstallation, CiRun } from "@devdigest/shared";
import { RECENT_RUNS_LIMIT, activeRepoCount, isCiEligible, recentRuns } from "./helpers";

type LastRun = NonNullable<CiInstallation["last_run"]>;
const RUN: LastRun = { verdict: "passed", ran_at: "2026-12-17T11:00:00Z", github_url: "" };
const installation = (last_run: LastRun | null) => ({ last_run }) as CiInstallation;

describe("isCiEligible", () => {
  it("accepts an OpenRouter agent and refuses the other providers (AC-2)", () => {
    expect(isCiEligible("openrouter")).toBe(true);
    expect(isCiEligible("openai")).toBe(false);
    expect(isCiEligible("anthropic")).toBe(false);
  });
});

describe("activeRepoCount", () => {
  it("counts the installations with a collected run, whatever its verdict (AC-52)", () => {
    const installations = [
      installation(RUN),
      installation(null),
      installation({ ...RUN, verdict: "error" }),
      installation({ ...RUN, verdict: "running" }),
    ];
    expect(activeRepoCount(installations)).toBe(3);
  });

  it("is zero when nothing is installed or no run was collected", () => {
    expect(activeRepoCount([])).toBe(0);
    expect(activeRepoCount([installation(null)])).toBe(0);
  });
});

describe("recentRuns", () => {
  const runAt = (id: string, minute: number) =>
    ({ id, ran_at: new Date(Date.UTC(2026, 11, 17, 10, minute)).toISOString() }) as CiRun;

  it("orders the runs newest first (AC-56)", () => {
    const runs = [runAt("old", 1), runAt("new", 30), runAt("mid", 10)];
    expect(recentRuns(runs).map((r) => r.id)).toEqual(["new", "mid", "old"]);
  });

  it("keeps only the 10 newest (AC-56)", () => {
    const runs = Array.from({ length: 12 }, (_, i) => runAt(`r${i}`, i));
    const shown = recentRuns(runs);
    expect(RECENT_RUNS_LIMIT).toBe(10);
    expect(shown).toHaveLength(10);
    expect(shown[0]!.id).toBe("r11");
    expect(shown.at(-1)!.id).toBe("r2");
  });

  it("does not change the list it is given", () => {
    const runs = [runAt("a", 1), runAt("b", 2)];
    recentRuns(runs);
    expect(runs.map((r) => r.id)).toEqual(["a", "b"]);
  });
});
