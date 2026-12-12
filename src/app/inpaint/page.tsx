import type { Metadata } from "next";
import { Suspense } from "react";
import { InpaintStudio } from "@/components/tools/InpaintStudio";
import { StudioLoading } from "@/components/ui/StudioLoading";
import "../region.css";

export const metadata: Metadata = { title: "마스킹 편집 — ArchiMaker" };

// The studio reads ?from= / ?prompt= via useSearchParams, which needs a
// Suspense boundary for static prerendering.
export default function Page() {
  return (
    <Suspense fallback={<StudioLoading label="마스킹 편집" />}>
      <InpaintStudio />
    </Suspense>
  );
}
