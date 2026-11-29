"use client";

import { useCallback } from "react";
import { useSearchParams } from "next/navigation";
import { SkillsCatalog } from "./SkillsCatalog";

export function CatalogRoute() {
  const params = useSearchParams();
  const select = useCallback((id: string) => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("skill") === id) return;
    url.searchParams.set("skill", id);
    window.history.pushState(null, "", url);
  }, []);
  return <SkillsCatalog selectedId={params.get("skill")} onSelect={select} />;
}
