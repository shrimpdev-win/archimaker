"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useToast } from "@/components/shell/Toast";
import { type CameraSpec, decodeCamera, isCameraEmpty } from "@/lib/camera/spec";
import {
  type GenerateRecipe,
  getHistory,
  type HistoryItem,
  parseRecipe,
} from "@/lib/client/history";
import { translate } from "@/lib/i18n";

type Handlers = {
  onPrompt?: (value: string) => void;
  // ?camera=<encoded spec> — handed over from image analysis.
  onCamera?: (camera: CameraSpec) => void;
  // ?recipe=<historyId> (or ?from=<historyId>) — the gallery's "이 설정으로
  // 다시" / "보내기". `item` is undefined when the id is not in the gallery.
  onHistory?: (
    item: HistoryItem | undefined,
    recipe: GenerateRecipe | undefined,
    ctx: { cameraFromUrl: boolean },
  ) => void;
  // Whether `onHistory` receives the recipe's camera (default true). A recipe
  // camera describes how its image was made; screens that treat any camera
  // as a change request turn this off so a handed-over image keeps its view.
  inheritRecipeCamera?: boolean;
};

function withoutCamera(recipe: GenerateRecipe | undefined): GenerateRecipe | undefined {
  if (!recipe?.camera) return recipe;
  const { camera: _dropped, ...rest } = recipe;
  return rest;
}

// Shared prefill for every studio. Runs after mount (static export: no URL or
// IndexedDB side effects during prerender). Handlers are read through a ref,
// so callers can pass inline functions without re-triggering the loads.
export function useUrlPrefill(handlers: Handlers) {
  const params = useSearchParams();
  const toast = useToast();
  const cameraParam = params.get("camera");
  const promptParam = params.get("prompt");
  const recipeParam = params.get("recipe") ?? params.get("from");
  const historyKey = recipeParam ? JSON.stringify([recipeParam, cameraParam, promptParam]) : null;
  const [settledKey, setSettledKey] = useState<string | null>(null);

  const latest = useRef({ handlers, toast });
  useEffect(() => {
    latest.current = { handlers, toast };
  });

  // Dev StrictMode re-runs effects; apply (or reject) each camera value once.
  const handledPrompt = useRef<string | null>(null);
  useEffect(() => {
    if (handledPrompt.current === promptParam) return;
    handledPrompt.current = promptParam;
    if (promptParam !== null) latest.current.handlers.onPrompt?.(promptParam);
  }, [promptParam]);

  const handledCamera = useRef<string | null>(null);
  useEffect(() => {
    const { handlers: h, toast: t } = latest.current;
    if (handledCamera.current === cameraParam) return;
    handledCamera.current = cameraParam;
    if (!cameraParam || !h.onCamera) return;
    const decoded = decodeCamera(cameraParam);
    if (decoded && !isCameraEmpty(decoded)) h.onCamera(decoded);
    else t.error(translate("전달된 카메라 구도 설정을 읽지 못했습니다."));
  }, [cameraParam]);

  useEffect(() => {
    if (!recipeParam || !latest.current.handlers.onHistory) {
      setSettledKey(null);
      return;
    }
    setSettledKey(null);
    let alive = true;
    getHistory(recipeParam)
      .then((item) => {
        if (!alive) return;
        const { onHistory, inheritRecipeCamera = true } = latest.current.handlers;
        const recipe = parseRecipe(item?.recipe);
        onHistory?.(item, inheritRecipeCamera ? recipe : withoutCamera(recipe), {
          cameraFromUrl: !isCameraEmpty(decodeCamera(cameraParam)),
        });
      })
      .catch((err: unknown) => {
        console.error("recipe load failed", err);
        if (alive) latest.current.toast.error(translate("저장된 생성 설정을 불러오지 못했습니다."));
      })
      .finally(() => {
        if (alive) setSettledKey(historyKey);
      });
    return () => {
      alive = false;
    };
  }, [recipeParam, cameraParam, historyKey]);
  return Boolean(handlers.onHistory && historyKey && historyKey !== settledKey);
}
