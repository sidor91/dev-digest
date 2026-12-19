/* providers.tsx — client provider stack: React Query + Theme + active Repo. */
"use client";

import React from "react";
import { QueryClient, QueryClientProvider, QueryCache, MutationCache } from "@tanstack/react-query";
import { ThemeProvider } from "./theme";
import { RepoProvider } from "./repo-context";
import { ToastProvider, notify } from "./toast";
import { ApiError } from "./api";

function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return "Something went wrong";
}

/** True when the failed mutation's caller shows this error itself: its `meta.inlineErrorCodes`
    lists the API error code, as the eval case editor does for a 409 `name_taken` or a 422
    `validation_error` with per-row reasons. Those errors are not toasted a second time. */
function isShownInline(err: unknown, meta: Record<string, unknown> | undefined): boolean {
  const codes = meta?.inlineErrorCodes;
  return (
    err instanceof ApiError &&
    err.code !== undefined &&
    Array.isArray(codes) &&
    codes.includes(err.code)
  );
}

/** The studio's query client: query defaults and the global error toasts. */
export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        staleTime: 30_000,
        refetchOnWindowFocus: false,
      },
    },
    // Global error surfacing (errors anywhere → toast). Mutations toast (they
    // are user actions) unless their caller shows the error inline. Queries only toast on network/5xx —
    // expected 4xx like a 404 "no tour yet" stay silent for inline empty states.
    queryCache: new QueryCache({
      onError: (err) => {
        const status = err instanceof ApiError ? err.status : 500;
        if (status === 0 || status >= 500) notify.error(errorMessage(err));
      },
    }),
    mutationCache: new MutationCache({
      onError: (err, _variables, _context, mutation) => {
        if (!isShownInline(err, mutation.meta)) notify.error(errorMessage(err));
      },
    }),
  });
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [qc] = React.useState(createAppQueryClient);
  return (
    <QueryClientProvider client={qc}>
      <ThemeProvider>
        <ToastProvider>
          <RepoProvider>{children}</RepoProvider>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
