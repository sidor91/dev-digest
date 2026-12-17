import { describe, expect, it } from "vitest";
import type { CiFile, CiPreview, Repo, RunEvent } from "@devdigest/shared";
import { ApiError } from "@/lib/api";
import {
  canContinue,
  canInstall,
  choicesChanged,
  classifyInstallError,
  effectiveInstallMethod,
  githubLink,
  installedFileCount,
  resolveRepoId,
  sizeInUnit,
  toExportChoices,
  toLogLines,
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

describe("effectiveInstallMethod (AC-26, AC-32)", () => {
  it("opens a PR by default", () => {
    expect(effectiveInstallMethod(null, true)).toBe("open_pr");
  });

  it("keeps the PR default while it is not known whether a GitHub token exists", () => {
    expect(effectiveInstallMethod(null, undefined)).toBe("open_pr");
  });

  it("follows the user's choice of the zip", () => {
    expect(effectiveInstallMethod("files", true)).toBe("files");
  });

  it("falls back to the zip when no GitHub token is configured, whatever was chosen", () => {
    expect(effectiveInstallMethod(null, false)).toBe("files");
    expect(effectiveInstallMethod("open_pr", false)).toBe("files");
  });
});

describe("classifyInstallError", () => {
  const apiError = (status: number, code: string, message: string, details?: unknown) =>
    new ApiError(message, status, code, details);

  it("lists each broken workflow rule of a 422 workflow_rules (AC-27)", () => {
    const violations = [
      { rule: "no_pull_request_target", message: "No pull_request_target." },
      { rule: "pinned_actions", message: "Pin every action." },
    ];
    expect(
      classifyInstallError(apiError(422, "workflow_rules", "The workflow breaks...", violations)),
    ).toEqual({ kind: "workflow_rules", violations });
  });

  it("drops details that are not violations, so a malformed answer cannot break the list", () => {
    const error = apiError(422, "workflow_rules", "x", [
      { rule: "valid_yaml", message: "Not YAML." },
      { rule: 7 },
      "text",
      null,
    ]);
    expect(classifyInstallError(error)).toEqual({
      kind: "workflow_rules",
      violations: [{ rule: "valid_yaml", message: "Not YAML." }],
    });
    expect(classifyInstallError(apiError(422, "workflow_rules", "x"))).toEqual({
      kind: "workflow_rules",
      violations: [],
    });
  });

  it("names a token without the workflow scope (AC-31) and a missing token (AC-32)", () => {
    expect(classifyInstallError(apiError(422, "workflow_scope_required", "m"))).toEqual({
      kind: "scope_required",
    });
    expect(classifyInstallError(apiError(422, "github_token_missing", "m"))).toEqual({
      kind: "token_missing",
    });
  });

  it("returns the agent a 409 replace_not_confirmed names (AC-7)", () => {
    const details = { agent_id: "ag2", agent_name: "Style Reviewer" };
    expect(classifyInstallError(apiError(409, "replace_not_confirmed", "m", details))).toEqual({
      kind: "replace_not_confirmed",
      replaces: details,
    });
  });

  it("treats a replace_not_confirmed without the agent as an ordinary failure with its message", () => {
    expect(classifyInstallError(apiError(409, "replace_not_confirmed", "Confirm it."))).toEqual({
      kind: "other",
      message: "Confirm it.",
    });
  });

  it("keeps GitHub's message of any other failure (AC-34)", () => {
    expect(
      classifyInstallError(apiError(502, "external_service_error", "Reference already exists")),
    ).toEqual({ kind: "other", message: "Reference already exists" });
    expect(classifyInstallError(new Error("boom"))).toEqual({ kind: "other", message: "boom" });
    expect(classifyInstallError("odd")).toEqual({ kind: "other", message: "odd" });
  });
});

describe("canInstall (AC-7)", () => {
  const idle = { replaces: null, confirmed: false, busy: false, done: false };
  const replaces = { agent_id: "ag2", agent_name: "Style Reviewer" };

  it("allows Install when nothing is replaced", () => {
    expect(canInstall(idle)).toBe(true);
  });

  it("waits for the confirmation when another agent's installation would be replaced", () => {
    expect(canInstall({ ...idle, replaces })).toBe(false);
    expect(canInstall({ ...idle, replaces, confirmed: true })).toBe(true);
  });

  it("is off while an install runs and after it succeeded", () => {
    expect(canInstall({ ...idle, busy: true })).toBe(false);
    expect(canInstall({ ...idle, done: true })).toBe(false);
  });
});

describe("toExportChoices", () => {
  const repo = { id: "r1", full_name: "acme/web" } as Repo;

  it("builds the export request from the wizard's choices and the edited workflow", () => {
    expect(
      toExportChoices(
        { repo, triggers: ["opened"], postAs: "pr_comment", workflow: "name: x\n" },
        true,
      ),
    ).toEqual({
      repo_id: "r1",
      target: "gha",
      post_as: "pr_comment",
      triggers: ["opened"],
      workflow: "name: x\n",
      confirm_replace: true,
    });
  });
});

describe("toLogLines", () => {
  it("maps the stream events to the lines the live log shows, in order", () => {
    const events: RunEvent[] = [
      { runId: "op", seq: 1, kind: "info", msg: "Committing", t: "00.01" },
      { runId: "op", seq: 2, kind: "result", msg: "Done", t: "00.02" },
    ];
    expect(toLogLines(events)).toEqual([
      { t: "00.01", k: "info", m: "Committing" },
      { t: "00.02", k: "result", m: "Done" },
    ]);
  });
});

describe("githubLink", () => {
  it("keeps a pull request link on github.com", () => {
    expect(githubLink("https://github.com/acme/web/pull/7")).toBe(
      "https://github.com/acme/web/pull/7",
    );
  });

  it("drops a missing link and anything that is not an https github.com URL", () => {
    expect(githubLink(null)).toBeNull();
    expect(githubLink("javascript:alert(1)")).toBeNull();
    expect(githubLink("http://github.com/acme/web/pull/7")).toBeNull();
    expect(githubLink("https://github.com.evil.example/acme")).toBeNull();
    expect(githubLink("not a url")).toBeNull();
  });
});

describe("installedFileCount", () => {
  const preview = (available: boolean): CiPreview => ({
    files: [1, 2, 3, 4].map((n) => ({ path: `f${n}`, contents: "", editable: false })),
    runner: { path: ".devdigest/runner/", file_count: 3, total_bytes: 10, available },
    check_name: "DevDigest Review",
    replaces: null,
  });

  it("counts the generated files and the files of the runner bundle", () => {
    expect(installedFileCount(preview(true))).toBe(7);
  });

  it("leaves the runner out when its bundle was not found", () => {
    expect(installedFileCount(preview(false))).toBe(4);
  });
});
