import type { Metadata } from "next";
import { Suspense } from "react";
import { LayersStudio } from "@/components/tools/LayersStudio";
import "../layers.css";
import { StudioLoading } from "@/components/ui/StudioLoading";

export const metadata: Metadata = { title: "레이어 분해 — ArchiMaker" };

// The studio reads ?from= via useSearchParams, which needs a Suspense
// boundary for static prerendering.
export default function Page() {
  return (
    <Suspense fallback={<StudioLoading label="레이어 분해" />}>
      <LayersStudio />
    </Suspense>
  );
}
