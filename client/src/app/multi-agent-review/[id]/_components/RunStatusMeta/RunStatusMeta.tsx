/* The status of one agent run: its badge, duration and cost, then any extra controls the caller
   adds (AC-47, AC-48, AC-54). Shared by the Columns header and the agent tab. */
"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@devdigest/ui";
import type { MultiRunColumn } from "@devdigest/shared";
import { CostValue } from "@/components/review-run/CostValue/CostValue";
import { STATUS_TONE } from "../constants";
import { formatRunDuration } from "../helpers";

export interface RunStatusMetaProps {
  column: Pick<MultiRunColumn, "status" | "duration_ms" | "cost_usd" | "cost_source">;
  /** The caller's own layout class for the row. */
  className?: string;
  children?: ReactNode;
}

export function RunStatusMeta({ column, className, children }: RunStatusMetaProps) {
  const t = useTranslations("runs.column");
  const tone = STATUS_TONE[column.status];
  const duration = formatRunDuration(column.duration_ms);

  return (
    <div className={className}>
      <Badge color={tone.color} bg={tone.bg} icon={tone.icon}>
        {t(`status.${column.status}`)}
      </Badge>
      {duration && <span className="tnum">{duration}</span>}
      <CostValue usd={column.cost_usd} estimated={column.cost_source === "estimated"} />
      {children}
    </div>
  );
}
