/* Install step: choose how to install, confirm a replacement, run it, and show the result
   (AC-7, AC-26..AC-28, AC-30..AC-32, AC-34, AC-68). The workflow and choices come from the wizard
   and stay there, so a refused install keeps the user's text. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Button, LiveLogStream } from "@devdigest/ui";
import { useSecretsStatus } from "@/lib/hooks";
import { InstallFailureNotice } from "./InstallFailureNotice";
import { InstallOptions } from "./InstallOptions";
import { InstallOutcome } from "./InstallOutcome";
import { ReplaceNotice } from "./ReplaceNotice";
import { INSTALL_LOG_HEIGHT } from "./constants";
import {
  canInstall,
  effectiveInstallMethod,
  installedFileCount,
  toLogLines,
  type InstallMethod,
  type InstallStepProps,
} from "./helpers";
import { useInstallAction } from "./useInstallAction";
import { s } from "./styles";

export function InstallStep(props: InstallStepProps) {
  const { repo, preview, onClose, onLockedChange } = props;
  const t = useTranslations("ci.exportWizard");
  const hasGithubToken = useSecretsStatus().data?.github;
  const [chosen, setChosen] = React.useState<InstallMethod | null>(null);
  const [confirmed, setConfirmed] = React.useState(false);
  const method = effectiveInstallMethod(chosen, hasGithubToken);
  const action = useInstallAction(props, method, confirmed);
  const { busy, failure, outcome, events } = action;
  const replaces = preview.replaces ?? action.reportedReplaces;
  const runnerAvailable = preview.runner.available;
  const showLog = method === "open_pr" && (busy || events.length > 0);
  // A running or finished install stays: going Back would drop its state while the server works on,
  // and Install would then send the export a second time.
  const locked = busy || outcome !== null;

  React.useEffect(() => {
    onLockedChange(locked);
    return () => onLockedChange(false);
  }, [locked, onLockedChange]);

  function useZipInstead() {
    setChosen("files");
    action.clearFailure();
  }

  return (
    <div>
      <InstallOptions
        method={method}
        repoName={repo.full_name}
        fileCount={installedFileCount(preview)}
        tokenMissing={hasGithubToken === false}
        locked={locked}
        onChange={setChosen}
      />
      {replaces && (
        <ReplaceNotice
          agentName={replaces.agent_name}
          repoName={repo.full_name}
          confirmed={confirmed}
          onConfirmedChange={setConfirmed}
        />
      )}
      {showLog && (
        <div role="log" aria-label={t("installLogLabel")} style={s.installSection}>
          <LiveLogStream log={toLogLines(events)} running={busy} height={INSTALL_LOG_HEIGHT} />
        </div>
      )}
      {failure && <InstallFailureNotice failure={failure} onUseZip={useZipInstead} />}
      {outcome && <InstallOutcome outcome={outcome} repoName={repo.full_name} />}
      <div style={s.installActions}>
        {outcome ? (
          <Button kind="primary" onClick={onClose}>
            {t("done")}
          </Button>
        ) : (
          <Button
            kind="primary"
            icon="Check"
            disabled={
              !canInstall({ replaces, confirmed, busy, done: outcome !== null, runnerAvailable })
            }
            onClick={() => void action.install()}
          >
            {busy ? t("installing") : t("install")}
          </Button>
        )}
      </div>
    </div>
  );
}
