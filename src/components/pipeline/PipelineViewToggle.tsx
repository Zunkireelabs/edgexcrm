"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { ViewSwitch } from "@/components/ui/view-switch";

interface PipelineViewToggleProps {
  activeView: "funnel" | "pipeline";
}

export function PipelineViewToggle({ activeView }: PipelineViewToggleProps) {
  const router = useRouter();
  const searchParams = useSearchParams();

  function handleSwitch(view: "funnel" | "pipeline") {
    const params = new URLSearchParams(searchParams.toString());
    params.set("view", view);
    router.push(`/pipeline?${params.toString()}`);
  }

  return (
    <ViewSwitch
      aria-label="Pipeline view"
      value={activeView}
      onValueChange={(v) => handleSwitch(v as "funnel" | "pipeline")}
      items={[{ value: "funnel", label: "Funnel board" }, { value: "pipeline", label: "Pipeline board" }]}
    />
  );
}
