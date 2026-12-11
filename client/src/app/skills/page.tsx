import { Suspense } from "react";
import { AppShell } from "@/components/app-shell";
import { CatalogRoute } from "./_components/CatalogRoute";

export default function SkillsPage() {
  return (
    <AppShell
      compactOnMobile
      crumb={[{ label: "Skills Lab" }, { label: "Skills", href: "/skills" }]}
    >
      <Suspense>
        <CatalogRoute />
      </Suspense>
    </AppShell>
  );
}
