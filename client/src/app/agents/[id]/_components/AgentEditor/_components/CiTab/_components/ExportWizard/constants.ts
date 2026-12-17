import type { CiPostAs, CiTarget, CiTrigger } from "@devdigest/shared";
import type { IconName } from "@devdigest/ui";

/** Triggers in the canonical order the workflow lists them (AC-21). */
export const CI_TRIGGER_VALUES: readonly CiTrigger[] = ["opened", "synchronize", "reopened"];

/** Triggers switched on in a new export: `reopened` is off by default (AC-21). */
export const DEFAULT_TRIGGERS: readonly CiTrigger[] = ["opened", "synchronize"];

/** Where the runner posts its review (AC-22); the first value is the default. */
export const POST_AS_VALUES: readonly CiPostAs[] = ["github_review", "pr_comment", "none"];

/** The wizard steps in order (AC-3); the labels are in the `ci.exportWizard.steps` messages. */
export const WIZARD_STEPS = ["target", "preview", "configure", "install"] as const;

/** Message key of each "Post results as" option under `ci.exportWizard.postAs`. */
export const POST_AS_MESSAGE_KEY = {
  github_review: "githubReview",
  pr_comment: "prComment",
  none: "none",
} as const satisfies Record<CiPostAs, string>;

/** The target offered in the first version (AC-4). */
export const SELECTED_TARGET: CiTarget = "gha";

/** The CI targets in the order they are shown; only GitHub Actions can be chosen (AC-4). The
    names and descriptions are in the `ci.exportWizard.targets` messages. */
export const CI_TARGETS: readonly { key: CiTarget; icon: IconName; available: boolean }[] = [
  { key: "gha", icon: "Workflow", available: true },
  { key: "circle", icon: "RefreshCw", available: false },
  { key: "jenkins", icon: "Settings", available: false },
  { key: "cli", icon: "Command", available: false },
];

/** Secrets the generated workflow reads (AC-24). The wizard never queries them: the user adds
    `OPENROUTER_API_KEY` by hand, GitHub Actions provides `GITHUB_TOKEN`. The texts are in the
    `ci.exportWizard.secrets` messages. */
export const EXPECTED_SECRETS = [
  { key: "OPENROUTER_API_KEY", messageKey: "openrouter", provided: false },
  { key: "GITHUB_TOKEN", messageKey: "github", provided: true },
] as const;

/** Where a missing GitHub token is added (AC-32). */
export const API_KEYS_HREF = "/settings/api-keys";

/** Height of the live log on the Install step (AC-68). */
export const INSTALL_LOG_HEIGHT = 180;
