/* A cluster's action status (AC-55): nothing while every original is open, "Accepted" or
   "Dismissed" when all share it, or "Mixed" with the count of each status present (AC-57). */
"use client";

import { useTranslations } from "next-intl";
import type { ClusterStatus, FindingActionStatus } from "../helpers";
import styles from "./AllFindings.module.css";

const STATUS_ORDER: readonly FindingActionStatus[] = ["accepted", "dismissed", "open"];

export function ClusterStatusLabel({ status }: { status: ClusterStatus }) {
  const t = useTranslations("runs.allFindings");
  if (status.status === "open") return null;
  if (status.status !== "mixed") {
    return <span className={styles.status}>{t(`status.${status.status}`)}</span>;
  }

  const counts = STATUS_ORDER.filter((key) => status.counts[key] > 0)
    .map((key) => t(`count.${key}`, { count: status.counts[key] }))
    .join(", ");
  return <span className={styles.status}>{t("mixed", { counts })}</span>;
}
