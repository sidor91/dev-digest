/* Step 1 of Configure run: the picker of the active repository's pull requests (AC-36, AC-41). */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { SearchableSelect } from "@devdigest/ui";
import { EmptyBlock } from "./EmptyBlock";
import type { PickablePull } from "./helpers";
import { s } from "./styles";

export function PullRequestStep({
  repoId,
  pulls,
  loaded,
  value,
  onChange,
}: {
  repoId: string | null;
  pulls: PickablePull[];
  /** The pull requests have been read, so an empty list means the repository has none. */
  loaded: boolean;
  value: string | null;
  onChange: (prId: string) => void;
}) {
  const t = useTranslations("runs.page");
  const tc = useTranslations("runs.page.configure");

  if (loaded && pulls.length === 0) {
    return (
      <EmptyBlock
        icon="GitPullRequest"
        title={tc("noPulls.title")}
        body={tc("noPulls.body")}
        cta={tc("noPulls.cta")}
        href={`/repos/${repoId}/pulls`}
      />
    );
  }

  const options = pulls.map((pull) => ({
    value: pull.id,
    label: t("prItem", { number: pull.number, title: pull.title }),
  }));
  return (
    <div style={s.pullPicker}>
      <SearchableSelect
        value={value ?? ""}
        onChange={onChange}
        options={options}
        placeholder={tc("selectPr")}
        mono={false}
      />
    </div>
  );
}
