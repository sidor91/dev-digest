"use client";

import React from "react";
import { useFormatter, useNow } from "next-intl";

/** How long ago an ISO time was ("4 minutes ago"), renewed every minute. The full time is the
    tooltip. `useNow` is passed an interval because the layout sets no global `now`. */
export function RelativeTime({ iso }: { iso: string }) {
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const date = new Date(iso);
  return (
    <time dateTime={iso} title={format.dateTime(date, { dateStyle: "medium", timeStyle: "short" })}>
      {format.relativeTime(date, now)}
    </time>
  );
}
