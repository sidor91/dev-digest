/* Accept or Dismiss findings of a multi-run and keep each finding's last failure. The errors live
   here, above the mode and tab switch, so they survive a switch (client INSIGHTS 2026-12-14). */
"use client";

import React from "react";
import { useClusterAction, type ClusterAction } from "@/lib/hooks/multi-run";

export function useFindingActions(multiRunId: string, prId: string | null | undefined) {
  const mutation = useClusterAction(multiRunId, prId);
  const [errors, setErrors] = React.useState<Record<string, string>>({});

  async function act(findingIds: string[], action: ClusterAction) {
    const results = await mutation.mutateAsync({ findingIds, action });
    setErrors((prev) => {
      const next = { ...prev };
      for (const result of results) {
        if (result.ok) delete next[result.findingId];
        else next[result.findingId] = result.error;
      }
      return next;
    });
    return results;
  }

  return { act, errors };
}
