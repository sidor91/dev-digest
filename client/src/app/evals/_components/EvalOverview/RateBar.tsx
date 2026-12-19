"use client";

import { ProgressBar } from "@devdigest/ui";
import { formatRate } from "@/components/evals";
import { s } from "../styles";

/** A rate as a short bar and its whole percentage, as in the design-02 recent runs table; a null
    rate draws an empty bar and "—". */
export function RateBar({ rate, color }: { rate: number | null; color: string }) {
  return (
    <span style={s.rate}>
      <span style={s.rateBar} aria-hidden>
        <ProgressBar value={(rate ?? 0) * 100} color={color} height={5} />
      </span>
      <span style={s.rateText}>{formatRate(rate)}</span>
    </span>
  );
}
