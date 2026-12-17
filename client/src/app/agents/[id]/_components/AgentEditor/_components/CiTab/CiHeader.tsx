"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge, Button } from "@devdigest/ui";
import { INELIGIBLE_REASON_ID } from "./constants";
import { s } from "./styles";

interface CiHeaderProps {
  /** The agent can be exported; otherwise "Add to CI" is disabled with the reason (AC-2). */
  eligible: boolean;
  /** Installations with a collected run, or null while the agent has none ("Active in N repos"). */
  activeCount: number | null;
  onAdd: () => void;
}

/** Title, the "Active in N repos" count (AC-52) and the "Add to CI" action (AC-1, AC-2). */
export function CiHeader({ eligible, activeCount, onAdd }: CiHeaderProps) {
  const t = useTranslations("ci.ciTab");
  return (
    <>
      <div style={s.header}>
        <h2 style={s.h2}>{t("heading")}</h2>
        {activeCount !== null && (
          <Badge color="var(--ok)" bg="var(--ok-bg)" dot>
            {t("activeIn", { count: activeCount })}
          </Badge>
        )}
        <div style={s.actions}>
          <Button
            kind="primary"
            size="sm"
            icon="Plus"
            disabled={!eligible}
            onClick={onAdd}
            aria-describedby={eligible ? undefined : INELIGIBLE_REASON_ID}
          >
            {t("addToCi")}
          </Button>
        </div>
      </div>
      {!eligible && (
        <p id={INELIGIBLE_REASON_ID} style={s.ineligible}>
          {t("notEligible")}
        </p>
      )}
    </>
  );
}
