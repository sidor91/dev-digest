/* CodeLine — one rendered diff line: gutter number, +/- sign, text, plus the
   hover "+" affordance, any anchored comment threads, and an inline composer. */
"use client";

import React from "react";
import { commentTargetFor, type CommentThread, type DiffCommentApi, cs } from "../comments";
import { type Line } from "../helpers";
import { s, lineRowFor, lineSignFor } from "../styles";
import { CommentThreadView } from "../CommentThreadView";
import { InlineComposer } from "../InlineComposer";

export function CodeLine({
  ln,
  path,
  threads,
  commenting,
  findings = [],
  renderFinding,
  findingLabels,
}: {
  ln: Line;
  path: string;
  threads: CommentThread[];
  commenting?: DiffCommentApi;
  findings?: import("@devdigest/shared").FindingRecord[];
  renderFinding?: (finding: import("@devdigest/shared").FindingRecord) => React.ReactNode;
  findingLabels?: { file: string; blocker: string; warning: string; suggestion: string };
}) {
  const [hover, setHover] = React.useState(false);
  const [composing, setComposing] = React.useState(false);

  if (ln.kind === "hunk") {
    return (
      <div className="mono" style={s.hunk}>
        {ln.text}
      </div>
    );
  }

  const sign = ln.kind === "add" ? "+" : ln.kind === "del" ? "−" : "";
  const target = commenting?.canComment ? commentTargetFor(ln) : null;
  const showAdd = hover && !!target && !composing;

  return (
    <div
      style={cs.rowWrap}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <div
        data-new-line={ln.newNo}
        style={{
          ...lineRowFor(ln.kind),
          borderLeft: findings.length
            ? `3px solid ${findings.some((f) => f.severity === "CRITICAL") ? "var(--crit)" : findings.some((f) => f.severity === "WARNING") ? "var(--warn)" : "var(--sugg)"}`
            : undefined,
        }}
      >
        <span className="mono tnum" style={{ ...s.lineNo, position: "relative" }}>
          {showAdd && target && (
            <button
              type="button"
              title="Add a comment on this line"
              aria-label="Add a comment on this line"
              onClick={() => setComposing(true)}
              style={cs.addBtn}
            >
              +
            </button>
          )}
          {ln.newNo ?? ln.oldNo ?? ""}
        </span>
        <span className="mono" style={lineSignFor(ln.kind)}>
          {sign}
        </span>
        <span className="mono" style={s.lineText}>
          {ln.text || " "}
        </span>
        {findings.length > 0 && (
          <span
            style={{
              color: "var(--text-muted)",
              fontSize: 11,
              marginLeft: "auto",
              padding: "0 8px",
            }}
          >
            {findings.some((f) => f.severity === "CRITICAL")
              ? findingLabels?.blocker
              : findings.some((f) => f.severity === "WARNING")
                ? findingLabels?.warning
                : findingLabels?.suggestion}
          </span>
        )}
      </div>

      {commenting?.showComments &&
        findings.map((f) => <React.Fragment key={f.id}>{renderFinding?.(f)}</React.Fragment>)}
      {commenting &&
        commenting.showComments &&
        threads.map((th) => (
          <CommentThreadView key={th.rootId} thread={th} commenting={commenting} path={path} />
        ))}

      {commenting && composing && target && (
        <InlineComposer
          commenting={commenting}
          path={path}
          line={target.line}
          side={target.side}
          onClose={() => setComposing(false)}
        />
      )}
    </div>
  );
}
