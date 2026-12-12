import type { Metadata } from "next";
import { Suspense } from "react";
import { TransformStudio } from "@/components/tools/TransformStudio";
import { StudioLoading } from "@/components/ui/StudioLoading";

export const metadata: Metadata = { title: "이미지 변환 — ArchiMaker" };

// The studio reads ?from= / ?prompt= via useSearchParams, which needs a
// Suspense boundary for static prerendering.
export default function Page() {
  return (
    <Suspense fallback={<StudioLoading label="이미지 변환" />}>
      <TransformStudio />
    </Suspense>
  );
}
