import type { Metadata } from "next";
import { Suspense } from "react";
import { EntourageStudio } from "@/components/tools/EntourageStudio";
import { StudioLoading } from "@/components/ui/StudioLoading";
import "../entourage.css";

export const metadata: Metadata = { title: "엔투라지 배치 — ArchiMaker" };

// The studio reads ?from= via useSearchParams, which needs a Suspense
// boundary for static prerendering.
export default function Page() {
  return (
    <Suspense fallback={<StudioLoading label="엔투라지 배치" />}>
      <EntourageStudio />
    </Suspense>
  );
}
