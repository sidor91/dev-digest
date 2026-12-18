import { expect, it } from "vitest";
import { activeKeyFor } from "./helpers";

it("does not mark the add-repo /onboarding page as the Onboarding Tour item (AC-2)", () => {
  expect(activeKeyFor("/onboarding")).toBe("");
});

it("marks the repo's onboarding-tour route as the Onboarding Tour item (AC-1)", () => {
  expect(activeKeyFor("/repos/x/onboarding-tour")).toBe("onboarding-tour");
});

it("leaves the other repo routes unchanged", () => {
  expect(activeKeyFor("/repos/x/context")).toBe("context");
  expect(activeKeyFor("/repos/x/pulls")).toBe("pulls");
  expect(activeKeyFor("/repos/x/conventions")).toBe("conventions");
});

it("marks the Eval Dashboard item on its routes but not on an agent's case editor (EP AC-59)", () => {
  // EP AC-59: /evals and an agent dashboard under it light the "Eval Dashboard" item.
  expect(activeKeyFor("/evals")).toBe("eval");
  expect(activeKeyFor("/evals/agent-1")).toBe("eval");
  // The agent editor's eval case pages stay under Agents.
  expect(activeKeyFor("/agents/agent-1/evals/new")).toBe("agents");
});

it("marks the Multi-Agent Review item on Configure run and on a results page (AC-35)", () => {
  expect(activeKeyFor("/multi-agent-review")).toBe("multi-agent");
  expect(activeKeyFor("/multi-agent-review/0b5e1f7e-1111-4222-8333-444455556666")).toBe(
    "multi-agent",
  );
  // A repository route that merely sits near it stays on its own item.
  expect(activeKeyFor("/repos/x/pulls/12")).toBe("pulls");
});
