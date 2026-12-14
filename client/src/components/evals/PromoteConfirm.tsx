"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import type { EvalRun } from "@devdigest/shared/contracts/eval";
import { Button, Modal } from "@devdigest/ui";
import { usePromoteEvalRun } from "../../lib/hooks/evals";
import { useSkills } from "../../lib/hooks/skills";
import { notify } from "../../lib/toast";
import { promoteConfirmLists, promoteFailure, type PromoteFailure } from "./helpers";
import { s } from "./styles";

/** The confirmation of a Promote (EP AC-53, AC-55, AC-56): what changes, the run's skills whose
    version changed or that are disabled now, and the server's refusal when it rejects the run. */
export function PromoteConfirm({ run, onClose }: { run: EvalRun; onClose: () => void }) {
  const t = useTranslations("eval.runs.promote");
  const skills = useSkills();
  const promote = usePromoteEvalRun();
  // `isPending` reaches the button a tick late; a second click must not send a second request.
  const sending = useRef(false);
  const version = `v${run.config.agent_version}`;
  // AC-55: Confirm waits for the skills, so the lists of changed and disabled skills are shown.
  const lists = skills.data ? promoteConfirmLists(run.config.skills, skills.data) : null;
  const failure = promoteFailure(promote.error);

  async function confirm() {
    if (sending.current) return;
    sending.current = true;
    try {
      await promote.mutateAsync(run.id);
      notify.success(t("done", { version }));
      onClose();
    } catch {
      // Shown below from `promote.error`.
    } finally {
      sending.current = false;
    }
  }

  return (
    <Modal
      width={560}
      title={t("title", { version })}
      onClose={onClose}
      footer={
        <div style={s.footer}>
          <Button type="button" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button
            type="button"
            kind="primary"
            loading={promote.isPending}
            disabled={lists === null}
            onClick={confirm}
          >
            {t("confirm", { version })}
          </Button>
        </div>
      }
    >
      <div style={s.body}>
        <p style={s.muted}>{t("body")}</p>
        {skills.isError && (
          <SkillsError retrying={skills.isFetching} onRetry={() => void skills.refetch()} />
        )}
        {lists && lists.versionChanged.length > 0 && (
          <SkillList
            heading={t("versionChangedHeading")}
            items={lists.versionChanged.map((skill) => t("versionChanged", skill))}
          />
        )}
        {lists && lists.disabled.length > 0 && (
          <SkillList
            heading={t("disabledHeading")}
            items={lists.disabled.map((skill) => t("disabled", skill))}
          />
        )}
        {failure && <PromoteError failure={failure} />}
      </div>
    </Modal>
  );
}

function SkillList({ heading, items }: { heading: string; items: string[] }) {
  return (
    <section style={s.section}>
      <h4 style={s.sectionLabel}>{heading}</h4>
      <ul aria-label={heading} style={s.list}>
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

/** The skills could not be loaded, so AC-55's lists are unknown: an inline error with a retry. */
function SkillsError({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
  const t = useTranslations("eval.runs.promote");
  return (
    <div role="alert" style={s.inlineError}>
      <p style={s.error}>{t("skillsError")}</p>
      <Button type="button" size="sm" loading={retrying} onClick={onRetry}>
        {t("retry")}
      </Button>
    </div>
  );
}

/** EP AC-56: the refusal, with the missing skills named; other failures get a short message. */
function PromoteError({ failure }: { failure: PromoteFailure }) {
  const t = useTranslations("eval.runs.promote.errors");

  function message(): string {
    if (failure.kind === "skill_missing") {
      return t("skill_missing", { names: failure.names.join(", ") });
    }
    return failure.kind === "message" ? failure.message : t(failure.kind);
  }

  return (
    <p role="alert" style={s.error}>
      {message()}
    </p>
  );
}
