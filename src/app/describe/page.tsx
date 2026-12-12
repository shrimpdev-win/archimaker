import type { Metadata } from "next";
import { Suspense } from "react";
import { DescribeStudio } from "@/components/tools/DescribeStudio";
import { StudioLoading } from "@/components/ui/StudioLoading";

export const metadata: Metadata = { title: "이미지 → 텍스트 — ArchiMaker" };

// The studio reads ?from= / ?prompt= via useSearchParams, which needs a
// Suspense boundary for static prerendering.
export default function Page() {
  return (
    <Suspense fallback={<StudioLoading label="이미지 분석" />}>
      <DescribeStudio />
    </Suspense>
  );
}
