/* Runs the install of the Install step: opens the PR (with its live log) or downloads the zip,
   and sorts a refusal into what the step shows (AC-7, AC-27, AC-28, AC-30, AC-31, AC-34). */
"use client";

import React from "react";
import { useCiExport, useDownloadCiZip } from "@/lib/hooks";
import { safeGithubUrl } from "@/lib/github-urls";
import {
  classifyInstallError,
  toExportChoices,
  type ShownFailure,
  type InstallMethod,
  type InstallStepProps,
  type ReplacedAgent,
} from "./helpers";

/** What a finished install leaves: the pull request link (only a GitHub one) or just the zip. */
export type InstallOutcome = { method: "open_pr"; prUrl: string | null } | { method: "files" };

type Request = Pick<InstallStepProps, "agentId" | "repo" | "triggers" | "postAs" | "workflow">;

export function useInstallAction(request: Request, method: InstallMethod, confirmed: boolean) {
  const exportPr = useCiExport(request.agentId);
  const download = useDownloadCiZip(request.agentId);
  const [failure, setFailure] = React.useState<ShownFailure | null>(null);
  const [outcome, setOutcome] = React.useState<InstallOutcome | null>(null);
  // A replacement only the server knew about, found when the install was refused (AC-7).
  const [reportedReplaces, setReportedReplaces] = React.useState<ReplacedAgent | null>(null);
  // `isPending` reaches the button a tick late; the ref makes a fast second click a no-op.
  const running = React.useRef(false);

  async function run(): Promise<InstallOutcome> {
    const choices = toExportChoices(request, confirmed);
    if (method === "files") {
      await download.mutateAsync(choices);
      return { method };
    }
    const result = await exportPr.mutateAsync(choices);
    return { method, prUrl: safeGithubUrl(result.pr_url) };
  }

  async function install() {
    if (running.current) return;
    running.current = true;
    setFailure(null);
    try {
      setOutcome(await run());
    } catch (error) {
      const classified = classifyInstallError(error);
      if (classified.kind === "replace_not_confirmed") setReportedReplaces(classified.replaces);
      else setFailure(classified);
    } finally {
      running.current = false;
    }
  }

  return {
    install,
    busy: exportPr.isPending || download.isPending,
    events: exportPr.events,
    failure,
    clearFailure: () => setFailure(null),
    outcome,
    reportedReplaces,
  };
}
