"use client";

import { useState } from "react";
import { type CameraSpec, type GuideMode, isCameraEmpty } from "@/lib/camera/spec";

// Camera + composition-guide state for screens where picking a camera turns
// the guide on (a camera without a guide is only text the model may ignore).
// Once the user sets the guide mode themselves, camera edits leave it alone;
// clearing the camera hands the decision back.
export function useGuidedCamera() {
  const [camera, setCamera] = useState<CameraSpec>({});
  const [guideMode, setGuideMode] = useState<GuideMode>("off");
  const [userPickedGuide, setUserPickedGuide] = useState(false);

  const changeCamera = (next: CameraSpec) => {
    setCamera(next);
    const hasCam = !isCameraEmpty(next) || Boolean(next.orbit);
    if (!hasCam) {
      setUserPickedGuide(false);
    } else if (!userPickedGuide && guideMode === "off") {
      setGuideMode("balanced");
    }
  };

  const changeGuideMode = (mode: GuideMode) => {
    setUserPickedGuide(true);
    setGuideMode(mode);
  };

  // Prefill from the URL or a gallery recipe. `pickedGuide`, when given,
  // says whether the restored mode counts as the user's own choice.
  const restore = (next: CameraSpec, mode: GuideMode, pickedGuide?: boolean) => {
    setCamera(next);
    setGuideMode(mode);
    if (pickedGuide !== undefined) setUserPickedGuide(pickedGuide);
  };

  return { camera, setCamera, guideMode, userPickedGuide, changeCamera, changeGuideMode, restore };
}
