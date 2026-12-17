/* Configure step: when the review runs and how it reports (AC-21..AC-24). */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge, Icon } from "@devdigest/ui";
import type { CiTrigger } from "@devdigest/shared";
import {
  CI_TRIGGER_VALUES,
  EXPECTED_SECRETS,
  POST_AS_MESSAGE_KEY,
  POST_AS_VALUES,
} from "./constants";
import { toggleTrigger, type WizardChoices } from "./helpers";
import { s } from "./styles";

const POST_AS_LABEL_ID = "export-wizard-post-as-label";

interface ConfigureStepProps {
  choices: WizardChoices;
  /** Name of the workflow's check, to make required (AC-23). */
  checkName: string;
  onChange: (patch: Partial<WizardChoices>) => void;
}

export function ConfigureStep({ choices, checkName, onChange }: ConfigureStepProps) {
  const t = useTranslations("ci.exportWizard");
  return (
    <div style={s.configure}>
      <div style={s.field}>
        <div style={s.fieldLabel}>{t("triggerLabel")}</div>
        <div style={s.chips}>
          {CI_TRIGGER_VALUES.map((trigger: CiTrigger) => {
            const on = choices.triggers.includes(trigger);
            return (
              <button
                key={trigger}
                type="button"
                aria-pressed={on}
                onClick={() => onChange({ triggers: toggleTrigger(choices.triggers, trigger) })}
                style={s.chip(on)}
              >
                {on && <Icon.Check size={13} />}
                {t(`triggers.${trigger}`)}
              </button>
            );
          })}
        </div>
      </div>
      <div style={s.field}>
        <div style={s.fieldLabel}>{t("secretsLabel")}</div>
        <ul style={s.secrets}>
          {EXPECTED_SECRETS.map(({ key, messageKey, provided }) => (
            <li key={key} style={s.secretRow}>
              <span className="mono" style={s.secretKey}>
                {key}
              </span>
              <span style={s.secretDesc}>{t(`secrets.${messageKey}`)}</span>
              <Badge
                dot
                color={provided ? "var(--ok)" : "var(--warn)"}
                bg={provided ? "var(--ok-bg)" : "var(--warn-bg)"}
              >
                {t(provided ? "secrets.providedStatus" : "secrets.checkStatus")}
              </Badge>
            </li>
          ))}
        </ul>
        <div style={s.hint}>{t("secretsHint")}</div>
      </div>
      <div style={s.field}>
        <div id={POST_AS_LABEL_ID} style={s.fieldLabel}>
          {t("postResultsLabel")}
        </div>
        <div role="radiogroup" aria-labelledby={POST_AS_LABEL_ID} style={s.radios}>
          {POST_AS_VALUES.map((value, i) => (
            <label key={value} style={s.radio}>
              <input
                type="radio"
                name="export-wizard-post-as"
                checked={choices.postAs === value}
                onChange={() => onChange({ postAs: value })}
              />
              {t(`postAs.${POST_AS_MESSAGE_KEY[value]}`)}
              {i === 0 && (
                <Badge color="var(--accent-text)" bg="var(--accent-bg)">
                  {t("recommended")}
                </Badge>
              )}
            </label>
          ))}
        </div>
      </div>
      <div role="note" style={s.note}>
        <Icon.Info size={15} style={s.noteIcon} />
        <span>
          {t.rich("requireCheckNote", {
            name: checkName,
            b: (chunks) => <strong>{chunks}</strong>,
          })}
        </span>
      </div>
    </div>
  );
}
