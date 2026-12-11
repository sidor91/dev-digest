import { describe, it, expect } from "vitest";
import { PrBrief, PrBriefState, ReviewFocusItem, BriefInputs, BriefErrorCode } from "./brief";

// Client copy of the PR Brief wire contract (AC-49). The server copy is pinned
// by server/test/contracts.test.ts with the same cases; keep both in step.
describe("PR Brief wire contract (AC-49)", () => {
  const brief = () => ({
    summary: "Adds a token bucket rate limiter in front of the public router.",
    risks: {
      risks: [
        {
          kind: "security",
          title: "Limiter keyed by a spoofable header",
          explanation: "The key comes from X-Forwarded-For.",
          severity: "high",
          file_refs: ["src/middleware/rateLimit.ts", "src/api/public/router.ts"],
        },
      ],
    },
    review_focus: [
      { file: "src/middleware/rateLimit.ts", line: 28, reason: "Where the key is built" },
    ],
    intent: { intent: "Rate limit the public API", in_scope: ["limiter"], out_of_scope: [] },
    blast: { changed_symbols: [], downstream: [], summary: "0 symbols", degraded: true, reason: "no_data" },
    history: { history: [] },
    inputs: {
      used: [
        { input: "diff_stats", cut: false },
        { input: "document:docs/a.md", cut: true },
      ],
      missing: [
        { input: "intent", reason: "not_generated" },
        { input: "blast_radius", reason: "degraded:no_data" },
        { input: "linked_issue", reason: "none" },
        { input: "documents", reason: "none" },
        { input: "findings", reason: "over_budget" },
        { input: "document:docs/b.md", reason: "unavailable" },
      ],
    },
    head_sha: "a1b2c3d4e5f6",
    generated_at: "2026-12-08T10:00:00.000Z",
    model: "gpt-4o-mini",
    tokens_in: 8200,
    tokens_out: 1300,
    cost_usd: 0.014,
  });

  it("parses a full PrBrief", () => {
    expect(PrBrief.safeParse(brief()).success).toBe(true);
  });

  it("parses a brief without an Intent or blast radius snapshot (null)", () => {
    expect(PrBrief.safeParse({ ...brief(), intent: null, blast: null }).success).toBe(true);
  });

  it("rejects a brief without summary or review_focus", () => {
    const { summary: _summary, ...noSummary } = brief();
    const { review_focus: _focus, ...noFocus } = brief();
    expect(PrBrief.safeParse(noSummary).success).toBe(false);
    expect(PrBrief.safeParse(noFocus).success).toBe(false);
  });

  it("rejects a Review focus item on line 0", () => {
    expect(ReviewFocusItem).toBeDefined();
    expect(ReviewFocusItem.safeParse({ file: "a.ts", line: 1, reason: "r" }).success).toBe(true);
    expect(ReviewFocusItem.safeParse({ file: "a.ts", line: 0, reason: "r" }).success).toBe(false);
    const b = brief();
    b.review_focus[0]!.line = 0;
    expect(PrBrief.safeParse(b).success).toBe(false);
  });

  it("parses an unknown cost (cost_usd null)", () => {
    expect(PrBrief.safeParse({ ...brief(), cost_usd: null }).success).toBe(true);
  });

  it("accepts document:<path> inputs and degraded:<blast reason> reasons, rejects unknown ones", () => {
    expect(BriefInputs).toBeDefined();
    const inputs = (missing: { input: string; reason: string }[]) => ({ used: [], missing });
    expect(BriefInputs.safeParse(inputs([{ input: "document:docs/a.md", reason: "unavailable" }])).success).toBe(true);
    expect(BriefInputs.safeParse(inputs([{ input: "blast_radius", reason: "degraded:no_data" }])).success).toBe(true);
    expect(BriefInputs.safeParse(inputs([{ input: "blast_radius", reason: "degraded:unknown" }])).success).toBe(false);
    expect(BriefInputs.safeParse(inputs([{ input: "document:", reason: "unavailable" }])).success).toBe(false);
    expect(BriefInputs.safeParse(inputs([{ input: "pr_history", reason: "none" }])).success).toBe(false);
    expect(BriefInputs.safeParse(inputs([{ input: "intent", reason: "stale" }])).success).toBe(false);
  });

  it("parses a PrBriefState with no brief and with a brief", () => {
    expect(PrBriefState).toBeDefined();
    expect(PrBriefState.safeParse({ brief: null, out_of_date: false, generating: false }).success).toBe(true);
    expect(PrBriefState.safeParse({ brief: brief(), out_of_date: true, generating: true }).success).toBe(true);
    expect(PrBriefState.safeParse({ brief: null, out_of_date: false }).success).toBe(false);
  });

  it("lists the brief error codes", () => {
    expect(BriefErrorCode).toBeDefined();
    for (const code of ["missing_api_key", "provider_error", "timeout", "invalid_output", "internal", "already_generating"]) {
      expect(BriefErrorCode.safeParse(code).success).toBe(true);
    }
    expect(BriefErrorCode.safeParse("checkout_unavailable").success).toBe(false);
  });
});
