/* ProjectContextBlock — the Prompt assembly row for the attached project
   context documents. The row's copy and fullscreen act on the whole block sent
   to the model; expanding it lists each included document, which opens to the
   exact wrapped text sent for it. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import type { ProjectContextTrace } from "@devdigest/shared";
import { PROMPT_COLORS } from "../../constants";
import { PromptBlock } from "../PromptBlock";

export function ProjectContextBlock({
  block,
  context,
}: {
  block: string;
  context: ProjectContextTrace;
}) {
  const t = useTranslations("runs");
  const included = context.documents.filter((doc) => doc.status === "read" && doc.text != null);
  return (
    <PromptBlock
      label={t("trace.prompt.projectContext")}
      text={block}
      color={PROMPT_COLORS.specs}
      detail={t("trace.prompt.addedTokens", { count: context.total_tokens })}
    >
      {included.map((doc) => (
        <PromptBlock
          key={doc.path}
          label={doc.path}
          text={doc.text ?? ""}
          color={PROMPT_COLORS.specs}
          detail={t("trace.prompt.documentTokens", { count: doc.tokens ?? 0 })}
        />
      ))}
    </PromptBlock>
  );
}
