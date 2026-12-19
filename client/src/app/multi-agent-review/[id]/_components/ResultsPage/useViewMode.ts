/* The results mode the user last chose in this browser (AC-76). The stored choice is read after
   mount, so the server render and the first client render agree on Columns. */
"use client";

import React from "react";
import { readViewMode, writeViewMode, type ViewMode } from "../helpers";

export function useViewMode(): [ViewMode, (mode: ViewMode) => void] {
  const [mode, setModeState] = React.useState<ViewMode>("columns");

  React.useEffect(() => {
    setModeState(readViewMode());
  }, []);

  const setMode = React.useCallback((next: ViewMode) => {
    setModeState(next);
    writeViewMode(next);
  }, []);

  return [mode, setMode];
}
