"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import { useGenerateOnboardingTour, useOnboardingTour } from "@/lib/hooks/onboarding-tour";
import { OnThisPage } from "./OnThisPage";
import { SectionCard } from "./SectionCard";
import { TOUR_SECTIONS, sectionDomId } from "./helpers";
import { TourEmptyState } from "./TourEmptyState";
import { TourHeader } from "./TourHeader";
import { TourSectionBody } from "./TourSectionBody";
import { TourStatus } from "./TourStatus";
import styles from "./OnboardingTourPage.module.css";

/** The page body for one repository: reads the tour state and lays out header, status, and sections. */
export function TourBody({
  repoId,
  repoName,
  repoFullName,
}: {
  repoId: string;
  repoName: string;
  repoFullName: string;
}) {
  const t = useTranslations("onboarding.page");
  const tSections = useTranslations("onboarding.sections");
  const tour = useOnboardingTour(repoId);
  const generate = useGenerateOnboardingTour(repoId);
  const title = t("title", { name: repoName });
  const state = tour.data;
  const stored = state?.tour ?? null;
  const generating = state?.generation.status === "running" || generate.isPending;
  const startError = generate.isError ? generate.error.message : null;
  const canGenerate = !!state?.availability.can_generate && !generating;

  // `isPending` reaches the button one tick after the click; the ref makes a fast second click a no-op.
  const requesting = useRef(false);
  const start = () => {
    if (requesting.current) return;
    requesting.current = true;
    generate.mutate(undefined, {
      onError: () => tour.refetch(),
      onSettled: () => {
        requesting.current = false;
      },
    });
  };

  return (
    <section className={styles.page} aria-label={title}>
      <div className={state?.tour ? styles.layout : undefined}>
        {state?.tour && <OnThisPage />}
        <div className={styles.main}>
          <TourHeader
            title={title}
            tour={state?.tour ?? null}
            outOfDate={state?.out_of_date ?? false}
            canGenerate={canGenerate}
            generating={generating}
            onGenerate={start}
          />
          {tour.isPending && (
            <p className={styles.muted} role="status">
              {t("loading")}
            </p>
          )}
          {tour.isError && (
            <div className={styles.error} role="alert">
              {t("loadError")}{" "}
              <Button type="button" size="sm" onClick={() => tour.refetch()}>
                {t("retry")}
              </Button>
            </div>
          )}
          {state && (
            <TourStatus
              state={state}
              startError={startError}
              canGenerate={canGenerate}
              onRetry={start}
            />
          )}
          {state && !state.tour && state.availability.can_generate && <TourEmptyState />}
          {stored &&
            TOUR_SECTIONS.map(({ key, icon }) => (
              <SectionCard key={key} id={sectionDomId(key)} title={tSections(key)} icon={icon}>
                <TourSectionBody section={key} tour={stored} repoFullName={repoFullName} />
              </SectionCard>
            ))}
        </div>
      </div>
    </section>
  );
}
