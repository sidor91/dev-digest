"use client";

import { Markdown } from "@devdigest/ui";
import type { OnboardingTour } from "@devdigest/shared";
import { MermaidDiagram } from "@/components/mermaid-diagram";
import styles from "./sections.module.css";

/**
 * The model's summary as safe Markdown (no raw HTML, images, or script links) and, when the
 * model returned one, its diagram. `MermaidDiagram` validates the source and renders nothing
 * for an invalid one, so a broken diagram leaves the summary alone with no error text.
 */
export function ArchitectureSection({
  architecture,
}: {
  architecture: OnboardingTour["architecture"];
}) {
  return (
    <div className={styles.architecture}>
      <Markdown>{architecture.summary_md}</Markdown>
      {architecture.diagram && <MermaidDiagram chart={architecture.diagram} />}
    </div>
  );
}
