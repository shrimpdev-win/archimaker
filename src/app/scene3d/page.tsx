import type { Metadata } from "next";
import { Suspense } from "react";
import { Scene3DStudio } from "@/components/tools/Scene3DStudio";
import { StudioLoading } from "@/components/ui/StudioLoading";

export const metadata: Metadata = { title: "3D 모델 → 이미지 — ArchiMaker" };

export default function Page() {
  return (
    <Suspense fallback={<StudioLoading label="3D 스튜디오" />}>
      <Scene3DStudio />
    </Suspense>
  );
}
