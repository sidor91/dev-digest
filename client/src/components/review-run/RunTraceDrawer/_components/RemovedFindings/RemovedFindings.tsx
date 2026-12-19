/* RemovedFindings — findings the engine removed before saving, grouped by the
   filter that removed them. Reasons come from the model and the engine, so they
   render as plain text only. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@devdigest/ui";
import type { RemovedFinding } from "@devdigest/shared";
import { s } from "../../styles";
import { TraceSection } from "../TraceSection";
import { groupRemovedByFilter, formatLocation } from "./helpers";

const SEV_COLOR: Record<string, string> = {
  CRITICAL: "var(--crit)",
  WARNING: "var(--warn)",
  SUGGESTION: "var(--accent)",
};

export function RemovedFindings({ removed }: { removed: RemovedFinding[] }) {
  const t = useTranslations("runs");
  const groups = groupRemovedByFilter(removed);
  return (
    <TraceSection
      icon="AlertOctagon"
      title={t("trace.removed.title")}
      right={<Badge color="var(--text-muted)">{removed.length}</Badge>}
    >
      {groups.length === 0 ? (
        <span style={s.noToolCalls}>{t("trace.removed.none")}</span>
      ) : (
        <div style={s.removedGroups}>
          {groups.map((group) => (
            <div
              key={group.filter}
              role="group"
              aria-label={t(`trace.removed.filter.${group.filter}`)}
            >
              <div style={s.removedGroupTitle}>{t(`trace.removed.filter.${group.filter}`)}</div>
              {group.items.map((item, index) => (
                <div key={index} style={s.removedItem}>
                  <div style={s.removedHead}>
                    <Badge color={SEV_COLOR[item.severity] ?? "var(--text-muted)"} bg="transparent">
                      {item.severity}
                    </Badge>
                    <span style={s.removedTitle}>{item.title}</span>
                  </div>
                  <div className="mono" style={s.removedLocation}>
                    {formatLocation(item)}
                  </div>
                  <div style={s.removedReason}>{item.reason}</div>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </TraceSection>
  );
}
