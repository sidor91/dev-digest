/* usePrPageUrl — the PR page's view state in the URL (SPEC-2026-12-08-pr-brief, AC-39, AC-43,
   AC-45): `tab`, the run `trace`, and the Files changed target `file` and `line`, so that a
   reload or a shared URL opens the same place. Changes replace the history entry and keep the
   parameters they do not own; only `openFile` (a click on a brief item) pushes a new entry, so
   the browser's Back button returns to the Overview and the brief. */
"use client";

import React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { DiffTarget } from "@/components/diff-viewer";

const POSITIVE_INTEGER = /^[1-9]\d*$/;

/** The target in the URL: the file, with the line only when it is a positive integer. */
function parseTarget(file: string | null, line: string | null): DiffTarget | null {
  if (!file) return null;
  return line != null && POSITIVE_INTEGER.test(line)
    ? { path: file, line: Number(line) }
    : { path: file };
}

export function usePrPageUrl(basePath: string) {
  const search = useSearchParams();
  const router = useRouter();
  const query = search.toString();

  const update = (
    change: (params: URLSearchParams) => void,
    history: "replace" | "push" = "replace",
  ) => {
    const params = new URLSearchParams(query);
    change(params);
    const next = params.toString();
    router[history](`${basePath}${next ? `?${next}` : ""}`);
  };

  const file = search.get("file");
  const line = search.get("line");
  // Stable while the URL is unchanged, so effects keyed on the target run once per target.
  const target = React.useMemo(() => parseTarget(file, line), [file, line]);

  return {
    tab: search.get("tab") ?? "overview",
    /** The run whose trace drawer is open. */
    trace: search.get("trace"),
    target,
    setParam: (key: string, val: string | null) =>
      update((params) => {
        if (val == null) params.delete(key);
        else params.set(key, val);
      }),
    /** Switch tabs from the header: the Files changed target belongs to the click that set it. */
    setTab: (tab: string) =>
      update((params) => {
        params.set("tab", tab);
        params.delete("file");
        params.delete("line");
      }),
    /** Open Files changed at a file, and at a line when one is given (a risk file has none). */
    openFile: (path: string, line?: number) =>
      update((params) => {
        params.set("tab", "diff");
        params.set("file", path);
        if (line != null) params.set("line", String(line));
        else params.delete("line");
      }, "push"),
  };
}
