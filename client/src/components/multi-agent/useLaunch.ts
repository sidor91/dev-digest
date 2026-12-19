/* Launch a multi-run from the PR page picker or the Configure run page and open its results
   page (AC-31). */
"use client";

import React from "react";
import { useRouter } from "next/navigation";
import { useStartMultiRun } from "@/lib/hooks/multi-run";

export function useLaunch() {
  const router = useRouter();
  const start = useStartMultiRun();
  // `isPending` reaches the button a tick late; the ref stops a fast double click
  // (client INSIGHTS 2026-12-08).
  const launching = React.useRef(false);
  // After a successful launch the results route is still loading (`router.push` is a transition),
  // so the page stays busy until it unmounts; only a failed launch lets the user retry.
  const [launched, setLaunched] = React.useState(false);

  async function launch(prId: string, agentIds: string[]) {
    if (launching.current || agentIds.length === 0) return;
    launching.current = true;
    try {
      const multiRun = await start.mutateAsync({ prId, agentIds });
      setLaunched(true);
      router.push(`/multi-agent-review/${multiRun.id}`);
    } catch {
      // Shown from `error` by the caller; the launch can be retried.
      launching.current = false;
    }
  }

  return { launch, pending: start.isPending || launched, error: start.error };
}
