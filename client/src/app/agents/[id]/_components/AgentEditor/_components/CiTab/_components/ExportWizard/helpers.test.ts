import { describe, expect, it } from "vitest";
import type { CiFile } from "@devdigest/shared";
import {
  canContinue,
  choicesChanged,
  resolveRepoId,
  sizeInUnit,
  toPreviewInput,
  toggleTrigger,
  workflowEdited,
  workflowText,
  type ContinueState,
  type WizardChoices,
} from "./helpers";

describe("toggleTrigger", () => {
  it("adds a switched-on trigger in the canonical order, not at the end", () => {
    expect(toggleTrigger(["synchronize"], "opened")).toEqual(["opened", "synchronize"]);
  });

  it("removes a trigger that is already on, which can leave none", () => {
    expect(toggleTrigger(["opened", "synchronize"], "synchronize")).toEqual(["opened"]);
    expect(toggleTrigger(["opened"], "opened")).toEqual([]);
  });
});

const CHOICES: WizardChoices = {
  repoId: "r1",
  triggers: ["opened", "synchronize"],
  postAs: "github_review",
};

describe("choicesChanged", () => {
  it("is false for equal choices, whatever the order of the triggers", () => {
    expect(choicesChanged(CHOICES, { ...CHOICES, triggers: ["synchronize", "opened"] })).toBe(
      false,
    );
  });

  it("is true when the repository, the triggers or the post-as choice differ", () => {
    expect(choicesChanged(CHOICES, { ...CHOICES, repoId: "r2" })).toBe(true);
    expect(choicesChanged(CHOICES, { ...CHOICES, triggers: ["opened"] })).toBe(true);
    expect(choicesChanged(CHOICES, { ...CHOICES, postAs: "none" })).toBe(true);
  });
});

describe("workflowEdited", () => {
  it("is false for the generated text and true after any change to it", () => {
    expect(workflowEdited("name: DevDigest Review\n", "name: DevDigest Review\n")).toBe(false);
    expect(workflowEdited("name: DevDigest Review \n", "name: DevDigest Review\n")).toBe(true);
  });
});

const READY: ContinueState = {
  repoId: "r1",
  triggers: ["opened", "synchronize"],
  hasPreview: true,
  generating: false,
};

describe("canContinue on the Target step", () => {
  it("needs a chosen repository (AC-6)", () => {
    expect(canContinue("target", READY)).toBe(true);
    expect(canContinue("target", { ...READY, repoId: null })).toBe(false);
  });

  it("does not wait for a preview, which the step itself starts", () => {
    expect(canContinue("target", { ...READY, hasPreview: false })).toBe(true);
  });
});

describe("canContinue on the Preview step", () => {
  it("waits for the generated files and for a running request", () => {
    expect(canContinue("preview", READY)).toBe(true);
    expect(canContinue("preview", { ...READY, hasPreview: false })).toBe(false);
    expect(canContinue("preview", { ...READY, generating: true })).toBe(false);
  });
});

describe("canContinue on the Configure step", () => {
  it("needs at least one trigger (AC-21)", () => {
    expect(canContinue("configure", READY)).toBe(true);
    expect(canContinue("configure", { ...READY, triggers: [] })).toBe(false);
  });

  it("waits while the workflow is regenerated from the new choices", () => {
    expect(canContinue("configure", { ...READY, generating: true })).toBe(false);
    expect(canContinue("configure", { ...READY, hasPreview: false })).toBe(false);
  });
});

describe("canContinue on the Install step", () => {
  it("is never enabled: the Install step has its own action", () => {
    expect(canContinue("install", READY)).toBe(false);
  });
});

describe("toPreviewInput", () => {
  it("builds the preview request from the choices", () => {
    expect(toPreviewInput({ ...CHOICES, postAs: "pr_comment" })).toEqual({
      repo_id: "r1",
      triggers: ["opened", "synchronize"],
      post_as: "pr_comment",
    });
  });

  it("is null while no repository is chosen, so no request is sent", () => {
    expect(toPreviewInput({ ...CHOICES, repoId: null })).toBeNull();
  });
});

describe("workflowText", () => {
  const files: CiFile[] = [
    { path: ".devdigest/memory.jsonl", contents: "", editable: false },
    {
      path: ".github/workflows/devdigest-review.yml",
      contents: "name: DevDigest Review\n",
      editable: true,
    },
  ];

  it("is the contents of the editable file, not of a read-only one", () => {
    expect(workflowText(files)).toBe("name: DevDigest Review\n");
  });

  it("is empty when no file is editable", () => {
    expect(workflowText([files[0]!])).toBe("");
  });
});

describe("sizeInUnit", () => {
  it("keeps small sizes in bytes and moves up a unit at each thousand", () => {
    expect(sizeInUnit(812)).toEqual({ amount: 812, unit: "byte" });
    expect(sizeInUnit(1500)).toEqual({ amount: 1.5, unit: "kilobyte" });
    expect(sizeInUnit(1_600_000)).toEqual({ amount: 1.6, unit: "megabyte" });
  });
});

describe("resolveRepoId", () => {
  const repos = [{ id: "r1" }, { id: "r2" }, { id: "r3" }];

  it("takes the first candidate that is among the repositories", () => {
    expect(resolveRepoId(repos, [null, "r3", "r2"])).toBe("r3");
  });

  it("skips a candidate that is no longer a repository, then falls back to the first one", () => {
    expect(resolveRepoId(repos, ["gone", undefined])).toBe("r1");
    expect(resolveRepoId(repos, [])).toBe("r1");
  });

  it("is null when no repository was added (AC-6)", () => {
    expect(resolveRepoId([], ["r1"])).toBeNull();
  });
});
