import type { Metadata } from "next";
import { Suspense } from "react";
import { GenerateStudio } from "@/components/tools/GenerateStudio";
import { StudioLoading } from "@/components/ui/StudioLoading";

export const metadata: Metadata = { title: "텍스트 → 이미지 — ArchiMaker" };

// The studio reads ?from= / ?prompt= via useSearchParams, which needs a
// Suspense boundary for static prerendering.
export default function Page() {
  return (
    <Suspense fallback={<StudioLoading label="이미지 생성" />}>
      <GenerateStudio />
    </Suspense>
  );
}
