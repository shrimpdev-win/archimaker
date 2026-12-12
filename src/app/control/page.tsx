import type { Metadata } from "next";
import { Suspense } from "react";
import { ControlStudio } from "@/components/tools/ControlStudio";
import { StudioLoading } from "@/components/ui/StudioLoading";

export const metadata: Metadata = { title: "구조 제어 렌더 — ArchiMaker" };

// The studio reads ?from= / ?prompt= via useSearchParams, which needs a
// Suspense boundary for static prerendering.
export default function Page() {
  return (
    <Suspense fallback={<StudioLoading label="구조 제어" />}>
      <ControlStudio />
    </Suspense>
  );
}
