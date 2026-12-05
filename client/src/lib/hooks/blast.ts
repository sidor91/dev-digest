/* hooks/blast.ts — React Query hook for a PR's blast radius.
   The schema comes from the zod-only contract module: Next.js webpack cannot
   resolve the `.js` re-exports of the vendored `@devdigest/shared` index. */
"use client";

import { useQuery } from "@tanstack/react-query";
import { BlastRadius } from "@devdigest/shared/contracts/brief";
import { api } from "../api";

/** Read the blast radius of a PR and validate it against the shared contract. */
export function usePullBlast(prId: string | null | undefined) {
  return useQuery({
    queryKey: ["blast", prId],
    queryFn: async () => BlastRadius.parse(await api.get<unknown>(`/pulls/${prId}/blast`)),
    enabled: !!prId,
  });
}
