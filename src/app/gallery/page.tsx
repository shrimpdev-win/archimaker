import type { Metadata } from "next";
import { Suspense } from "react";
import { GalleryView } from "@/components/tools/GalleryView";
import { StudioLoading } from "@/components/ui/StudioLoading";

export const metadata: Metadata = { title: "갤러리 — ArchiMaker" };

// GalleryView reads ?open= via useSearchParams, which needs a Suspense
// boundary for static prerendering.
export default function Page() {
  return (
    <Suspense fallback={<StudioLoading label="갤러리" />}>
      <GalleryView />
    </Suspense>
  );
}
