"use client";

import type { OnboardingTour } from "@devdigest/shared";
import {
  ArchitectureSection,
  FileListSection,
  FirstTasksSection,
  RunStepsSection,
} from "../sections";
import type { TourSectionKey } from "./helpers";

interface TourSectionBodyProps {
  section: TourSectionKey;
  tour: OnboardingTour;
  /** `owner/name`, the base of the GitHub links. */
  repoFullName: string;
}

/** The body of one tour card, picked by section key from the stored tour. */
export function TourSectionBody({ section, tour, repoFullName }: TourSectionBodyProps) {
  const links = { repoFullName, commitSha: tour.commit_sha };
  switch (section) {
    case "architecture":
      return <ArchitectureSection architecture={tour.architecture} />;
    case "criticalPaths":
      return <FileListSection variant="critical" items={tour.critical_paths} {...links} />;
    case "runLocally":
      return <RunStepsSection steps={tour.run_steps} />;
    case "readingPath":
      return <FileListSection variant="reading" items={tour.reading_path} {...links} />;
    case "firstTasks":
      return <FirstTasksSection tasks={tour.first_tasks} {...links} />;
  }
}
