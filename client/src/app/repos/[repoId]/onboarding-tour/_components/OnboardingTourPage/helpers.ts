/** Cost in US dollars: two decimals from a cent up, four below so a small cost does not read as zero. */
export function formatCost(costUsd: number): string {
  return `$${costUsd.toFixed(costUsd >= 0.01 || costUsd === 0 ? 2 : 4)}`;
}

/** The five tour sections in display order; `key` is also the key under `onboarding.sections`. */
export const TOUR_SECTIONS = [
  { key: "architecture", icon: "Boxes" },
  { key: "criticalPaths", icon: "Activity" },
  { key: "runLocally", icon: "Command" },
  { key: "readingPath", icon: "FileText" },
  { key: "firstTasks", icon: "ListChecks" },
] as const;

export type TourSectionKey = (typeof TOUR_SECTIONS)[number]["key"];

/** DOM id of a section's card, the target of the "On this page" list. */
export function sectionDomId(key: TourSectionKey): string {
  return `onboarding-section-${key}`;
}
