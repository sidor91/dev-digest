/* Display rules of the "Where agents disagree" block (AC-61 to AC-63). The takes and the conflict
   flag come from the server (AC-27, AC-28); the client only picks and orders what to show. */
import type { MultiRunCluster, MultiRunColumn, MultiRunTake } from "@devdigest/shared";

/** AC-62: every cluster while "Show only conflicts" is off, only the conflicts while it is on. */
export function visibleRows(
  clusters: MultiRunCluster[],
  onlyConflicts: boolean,
): MultiRunCluster[] {
  return onlyConflicts ? clusters.filter((cluster) => cluster.conflict) : clusters;
}

/** AC-61: one cell per column of the multi-run, in column order; an agent outside the multi-run
    gets none, and a column without a take keeps its place as an empty (null) cell. */
export function takeCells(
  cluster: Pick<MultiRunCluster, "takes">,
  columns: Pick<MultiRunColumn, "run_id">[],
): (MultiRunTake | null)[] {
  return columns.map(
    (column) => cluster.takes.find((take) => take.run_id === column.run_id) ?? null,
  );
}
