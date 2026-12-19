/* TraceBody — the Trace tab content: Configuration, Stats, Findings, Prompt
   assembly, Tool calls, and Raw output sections for one persisted RunTrace. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@devdigest/ui";
import type { RunTrace, FindingRecord } from "@devdigest/shared";
import { CostValue } from "@/components/review-run/CostValue/CostValue";
import { PROMPT_COLORS } from "../../constants";
import { formatSeconds, formatTokens } from "../../helpers";
import { s } from "../../styles";
import { TraceSection } from "../TraceSection";
import { ToolCallRow } from "../ToolCallRow";
import { PromptBlock } from "../PromptBlock";
import { FindingsSection } from "../FindingsSection";
import { RemovedFindings } from "../RemovedFindings";
import { SpecsRead } from "../SpecsRead";
import { ProjectContextBlock } from "../ProjectContextBlock";
import { Row, Stat } from "../atoms";
import styles from "./TraceBody.module.css";

export function TraceBody({ trace, findings }: { trace: RunTrace; findings: FindingRecord[] }) {
  const t = useTranslations("runs");
  const stats = trace.stats;
  return (
    <>
      <TraceSection icon="Settings" title={t("trace.configuration")}>
        <div style={s.configList}>
          <Row label={t("trace.config.model")}>
            <span className="mono" style={s.configModel}>
              {trace.config.model}
            </span>
          </Row>
          <Row label={t("trace.config.provider")}>
            <span className="mono" style={s.configProvider}>
              {trace.config.provider ?? "—"}
            </span>
          </Row>
          {trace.config.skills && trace.config.skills.length > 0 && (
            <Row label={t("trace.config.skills")}>
              <div style={s.specsWrap}>
                {trace.config.skills.map((skill) => (
                  <span key={skill.id} className="mono" style={s.spec}>
                    {t("trace.config.skillVersion", { name: skill.name, version: skill.version })}
                  </span>
                ))}
              </div>
            </Row>
          )}
          <Row label={t("trace.config.memoryPulled")}>
            <span>{t("trace.config.items", { count: trace.memory_pulled.length })}</span>
          </Row>
          <Row label={t("trace.config.specsRead")}>
            <SpecsRead trace={trace} />
          </Row>
        </div>
      </TraceSection>

      <TraceSection
        icon="Gauge"
        title={t("trace.stats")}
        right={
          <Badge color="var(--ok)" bg="var(--ok-bg)" icon="Check">
            {stats.grounding}
          </Badge>
        }
      >
        <div className={styles.statsContainer}>
          <div className={styles.stats}>
            <Stat label={t("trace.stat.duration")} val={formatSeconds(stats.duration_ms)} />
            <Stat
              label={t("trace.stat.tokens")}
              val={formatTokens(stats.tokens_in, stats.tokens_out)}
            />
            <Stat
              label={t("trace.stat.cost")}
              val={<CostValue usd={stats.cost_usd} estimated={stats.cost_source === "estimated"} />}
            />
            <Stat label={t("trace.stat.findings")} val={stats.findings} />
          </div>
        </div>
      </TraceSection>

      {trace.intent && (
        <TraceSection icon="Gauge" title="Intent preparation">
          <div style={s.configList}>
            <Row label="Status">
              <span>
                {trace.intent.status === "incomplete" ? "incomplete sources" : trace.intent.status}
                {trace.intent.cache_hit ? " · cached" : ""}
              </span>
            </Row>
            <Row label="Model">
              <span>
                {trace.intent.provider ?? "—"} / {trace.intent.model ?? "—"}
              </span>
            </Row>
            <Row label="Duration">
              <span>{formatSeconds(trace.intent.duration_ms)}</span>
            </Row>
            <Row label="Tokens">
              <span>{formatTokens(trace.intent.tokens_in, trace.intent.tokens_out)}</span>
            </Row>
            {trace.intent.model_call && (
              <>
                <Row label="Estimated prompt tokens">
                  <span>{trace.intent.model_call.estimated_tokens}</span>
                </Row>
                <Row label="Prompt blocks">
                  <span>{trace.intent.model_call.blocks.join(", ")}</span>
                </Row>
                <Row label="Source IDs">
                  <span>{trace.intent.model_call.source_ids.join(", ")}</span>
                </Row>
              </>
            )}
            <Row label="Shared cost">
              <CostValue
                usd={trace.intent.cost_usd}
                estimated={trace.intent.cost_source === "estimated"}
              />
            </Row>
            <Row label="Sources">
              <span>
                {Object.entries(trace.intent.source_counts)
                  .map(([kind, count]) => `${kind.replaceAll("_", " ")}: ${count}`)
                  .join(", ") || "None"}
              </span>
            </Row>
            {trace.intent.source_failures &&
              Object.keys(trace.intent.source_failures).length > 0 && (
                <Row label="Source failures">
                  <span>
                    {Object.entries(trace.intent.source_failures)
                      .map(([kind, count]) => `${kind}: ${count}`)
                      .join(", ")}
                  </span>
                </Row>
              )}
            {trace.intent.error && (
              <Row label="Error">
                <span>{trace.intent.error}</span>
              </Row>
            )}
          </div>
        </TraceSection>
      )}

      <FindingsSection findings={findings} />

      {trace.removed_findings && <RemovedFindings removed={trace.removed_findings} />}

      {trace.model_calls && trace.model_calls.length > 0 && (
        <TraceSection icon="Gauge" title="Model calls">
          {trace.model_calls.map((call, index) => (
            <div style={s.configList} key={index}>
              <Row label="Model">
                <span>{call.model}</span>
              </Row>
              <Row label="Estimated prompt tokens">
                <span>{call.estimated_tokens}</span>
              </Row>
              <Row label="Prompt blocks">
                <span>{call.blocks.join(", ")}</span>
              </Row>
              <Row label="Source IDs">
                <span>{call.source_ids.join(", ")}</span>
              </Row>
            </div>
          ))}
        </TraceSection>
      )}

      <TraceSection icon="FileText" title={t("trace.promptAssembly")} defaultOpen={false}>
        <PromptBlock
          label={t("trace.prompt.system")}
          text={trace.prompt_assembly.system}
          color={PROMPT_COLORS.system}
        />
        {trace.prompt_assembly.skills != null && (
          <PromptBlock
            label={t("trace.prompt.skills")}
            text={trace.prompt_assembly.skills}
            color={PROMPT_COLORS.skills}
            detail={
              trace.prompt_assembly.skills_tokens != null
                ? t("trace.prompt.skillTokens", { count: trace.prompt_assembly.skills_tokens })
                : undefined
            }
          />
        )}
        {trace.prompt_assembly.memory != null && (
          <PromptBlock
            label={t("trace.prompt.memory")}
            text={trace.prompt_assembly.memory}
            color={PROMPT_COLORS.memory}
          />
        )}
        {trace.project_context && trace.prompt_assembly.specs != null && (
          <ProjectContextBlock
            block={trace.prompt_assembly.specs}
            context={trace.project_context}
          />
        )}
        {trace.prompt_assembly.repo_map != null && (
          <PromptBlock
            label={t("trace.prompt.repoMap")}
            text={trace.prompt_assembly.repo_map}
            color={PROMPT_COLORS.repoMap}
          />
        )}
        {!trace.project_context && trace.prompt_assembly.specs != null && (
          <PromptBlock
            label={t("trace.prompt.specs")}
            text={trace.prompt_assembly.specs}
            color={PROMPT_COLORS.specs}
          />
        )}
        {trace.prompt_assembly.callers != null && (
          <PromptBlock
            label={t("trace.prompt.callers")}
            text={trace.prompt_assembly.callers}
            color={PROMPT_COLORS.callers}
          />
        )}
        <PromptBlock
          label={t("trace.prompt.user")}
          text={trace.prompt_assembly.user}
          color={PROMPT_COLORS.user}
        />
      </TraceSection>

      <TraceSection
        icon="Wrench"
        title={t("trace.toolCalls")}
        right={<Badge color="var(--text-muted)">{trace.tool_calls.length}</Badge>}
      >
        {trace.tool_calls.length === 0 ? (
          <span style={s.noToolCalls}>{t("trace.noToolCalls")}</span>
        ) : (
          trace.tool_calls.map((tc, i) => <ToolCallRow key={i} tc={tc} />)
        )}
      </TraceSection>

      <TraceSection icon="Code" title={t("trace.rawOutput")} defaultOpen={false}>
        <pre className="mono" style={s.rawPre}>
          {trace.raw_output || "—"}
        </pre>
      </TraceSection>
    </>
  );
}
