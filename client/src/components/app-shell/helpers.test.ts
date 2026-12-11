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
