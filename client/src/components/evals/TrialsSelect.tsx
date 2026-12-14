"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import { s } from "./styles";

/** EP AC-22: the trial counts a run can use; the default is 1. */
const TRIAL_COUNTS = [1, 2, 3, 4, 5] as const;

/** The trial count chosen before "Run evals", "Run eval" or "Run all agents"; the confirmation
    shows it. */
export function TrialsSelect({
  value,
  onChange,
}: {
  value: number;
  onChange: (trials: number) => void;
}) {
  const t = useTranslations("eval");
  const id = useId();
  return (
    <span style={s.control}>
      <label htmlFor={id} style={s.controlLabel}>
        {t("trials")}
      </label>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        style={s.select}
      >
        {TRIAL_COUNTS.map((count) => (
          <option key={count} value={count}>
            {count}
          </option>
        ))}
      </select>
    </span>
  );
}
