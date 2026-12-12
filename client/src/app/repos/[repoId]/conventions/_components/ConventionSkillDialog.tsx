"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import type { ConventionCandidate, Skill } from "@devdigest/shared";
import { ApiError } from "@/lib/api";
import { useConventions, useCreateConventionSkill } from "@/lib/hooks/conventions";
import styles from "./conventions.module.css";

type SelectedRule = Pick<ConventionCandidate, "id" | "rule">;
type EditedDraft = {
  body: string;
  rules: SelectedRule[];
  previousBody?: string;
};

function markdownRule({ rule }: SelectedRule) {
  return `- ${rule.replace(/\r?\n/g, "\n  ")}`;
}

function reconcileDraft(
  draft: EditedDraft,
  selected: SelectedRule[],
  generatedBody: string,
): EditedDraft {
  const selectedIds = new Set(selected.map(({ id }) => id));
  const removed = draft.rules.filter(({ id }) => !selectedIds.has(id));
  if (removed.length === 0) return draft;

  let body = `\n${draft.body}\n`;
  for (const rule of removed) {
    const block = `\n${markdownRule(rule)}\n`;
    const start = body.indexOf(block);
    const end = start + block.length;
    const following = body.slice(end);
    const continuesRule =
      /^(?:[ \t]*\n)*[ \t]+\S/.test(following) ||
      (/^\S/.test(following) && !following.startsWith("- "));
    // Keep an ambiguous draft available for reference while rebuilding from current rules.
    if (start === -1 || body.indexOf(block, start + 1) !== -1 || continuesRule) {
      return { body: generatedBody, rules: selected, previousBody: draft.body };
    }
    body = body.slice(0, start) + "\n" + body.slice(end);
  }
  return { ...draft, body: body.slice(1, -1), rules: selected };
}

export function ConventionSkillDialog({
  repoId,
  onClose,
  onCreated,
}: {
  repoId: string;
  onClose: () => void;
  onCreated: (skill: Skill) => void;
}) {
  const t = useTranslations("conventions.dialog");
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const hint = useId();
  const conventions = useConventions(repoId);
  const accepted = (conventions.data ?? []).filter(({ status }) => status === "accepted");
  const create = useCreateConventionSkill(repoId);
  const [refreshState, setRefreshState] = useState<"pending" | "failed" | "ready">();
  const [selectedIds, setSelectedIds] = useState(() => new Set(accepted.map(({ id }) => id)));
  const [name, setName] = useState(t("defaultName"));
  const [description, setDescription] = useState(t("defaultDescription"));
  const [editedDraft, setEditedDraft] = useState<EditedDraft>();
  const selected = accepted.filter(({ id }) => selectedIds.has(id));
  const generatedBody = `# ${name.trim() || t("defaultName")}\n\n${selected.map(markdownRule).join("\n")}\n`;
  const draft = editedDraft && reconcileDraft(editedDraft, selected, generatedBody);
  const markdown = draft?.body ?? generatedBody;
  const stale = create.error instanceof ApiError && create.error.code === "conventions_changed";
  const needsReview = stale || selected.length !== selectedIds.size;
  const canConfirm = needsReview && (!stale || refreshState === "ready");
  const canSave =
    !needsReview &&
    selected.length > 0 &&
    !!name.trim() &&
    !!description.trim() &&
    !!markdown.trim();

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  function toggle(id: string, checked: boolean) {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function refreshAccepted() {
    setRefreshState("pending");
    try {
      await conventions.refetch({ throwOnError: true });
      setRefreshState("ready");
    } catch {
      setRefreshState("failed");
    }
  }

  function confirmSelection() {
    setSelectedIds(new Set(selected.map(({ id }) => id)));
    setEditedDraft(draft);
    setRefreshState(undefined);
    create.reset();
  }

  function dismiss() {
    dialog.current?.close();
    onClose();
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (!canSave || create.isPending) return;
    create.mutate(
      { name, description, body: markdown, candidate_ids: selected.map(({ id }) => id) },
      {
        onSuccess: (skill) => {
          dialog.current?.close();
          onCreated(skill);
        },
        onError: (error) => {
          if (error instanceof ApiError && error.code === "conventions_changed")
            void refreshAccepted();
        },
      },
    );
  }

  return (
    <dialog
      className={styles.dialog}
      ref={dialog}
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!create.isPending) dismiss();
      }}
    >
      <h2 id={title}>{t("title")}</h2>
      <form className={styles.form} onSubmit={save}>
        <fieldset disabled={create.isPending}>
          <legend>{t("rules")}</legend>
          {accepted.length === 0 && <p>{t("noAccepted")}</p>}
          {accepted.map(({ id, rule }) => (
            <label className={styles.choice} key={id}>
              <input
                type="checkbox"
                checked={selectedIds.has(id)}
                onChange={(event) => toggle(id, event.target.checked)}
              />
              <span>{rule}</span>
            </label>
          ))}
        </fieldset>
        <label>
          {t("name")}
          <input
            autoFocus
            value={name}
            required
            maxLength={200}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label>
          {t("description")}
          <input
            value={description}
            required
            maxLength={2000}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <label>
          {t("markdown")}
          <textarea
            value={markdown}
            required
            maxLength={65536}
            rows={8}
            aria-describedby={hint}
            onChange={(event) =>
              setEditedDraft({
                body: event.target.value,
                rules: selected,
                previousBody: draft?.previousBody,
              })
            }
          />
        </label>
        <p className={styles.hint} id={hint}>
          {t("markdownHint")}
        </p>
        {draft?.previousBody !== undefined && (
          <>
            <p className={styles.hint} role="status">
              {t("draftRebuilt")}
            </p>
            <details>
              <summary>{t("previousDraft")}</summary>
              <textarea
                aria-label={t("previousDraft")}
                value={draft.previousBody}
                readOnly
                rows={5}
              />
            </details>
          </>
        )}
        {stale && refreshState === "pending" && (
          <p className={styles.hint} role="status">
            {t("refreshing")}
          </p>
        )}
        {stale && refreshState === "failed" && (
          <p className={styles.error} role="alert">
            {t("refreshError")}
          </p>
        )}
        {canConfirm && (
          <p className={styles.error} role="alert">
            {t("stale")}
          </p>
        )}
        {create.isError && !stale && (
          <p className={styles.error} role="alert">
            {t("createError")}
          </p>
        )}
        <div className={styles.actions}>
          <Button type="button" disabled={create.isPending} onClick={dismiss}>
            {t("cancel")}
          </Button>
          {stale && refreshState === "failed" && (
            <Button type="button" onClick={() => void refreshAccepted()}>
              {t("retryRefresh")}
            </Button>
          )}
          {canConfirm && (
            <Button type="button" disabled={create.isPending} onClick={confirmSelection}>
              {t("confirmSelection")}
            </Button>
          )}
          <Button
            type="submit"
            kind="primary"
            className={styles.primary}
            disabled={!canSave}
            loading={create.isPending}
          >
            {t("submit")}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
