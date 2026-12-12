"use client";

import { z } from "zod";
import { translate } from "@/lib/i18n";
import {
  type EnvironmentPreset,
  type SceneEnvironment,
  SceneEnvironmentSchema,
} from "@/lib/scene-env";

const KEY = "archimaker:env-presets:v1";
const CHANGE = "archimaker:env-presets:change";
const fileSchema = z.strictObject({
  name: z.string().trim().min(1),
  desc: z.string(),
  env: SceneEnvironmentSchema,
});
const storedSchema = fileSchema.extend({
  id: z.string().min(1),
  category: z.literal("custom"),
});

function readStorage(): unknown[] {
  if (typeof window === "undefined") return [];
  const raw = window.localStorage.getItem(KEY);
  if (raw === null) return [];
  const entries: unknown = JSON.parse(raw);
  if (!Array.isArray(entries)) throw new Error(translate("프리셋 목록 형식이 올바르지 않습니다."));
  return entries;
}

export function listCustomEnvPresets(): EnvironmentPreset[] {
  try {
    return readStorage().flatMap((entry) => {
      const result = storedSchema.safeParse(entry);
      return result.success ? [result.data] : [];
    });
  } catch {
    // The list stays usable even when storage is blocked. Writes report errors.
    return [];
  }
}

function updateStorage(change: (entries: unknown[]) => unknown[]): void {
  if (typeof window === "undefined") return;
  try {
    // Preserve unrecognized entries on edits, and never overwrite malformed JSON.
    const entries = readStorage();
    const next = change(entries);
    if (next === entries) return;
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    throw new Error(
      translate(
        "환경 프리셋을 저장하지 못했습니다. 브라우저 저장 권한과 용량, 기존 데이터를 확인해 주세요.",
      ),
    );
  }
  window.dispatchEvent(new Event(CHANGE));
}

export function saveCustomEnvPreset(
  name: string,
  env: SceneEnvironment,
  desc = "",
): EnvironmentPreset {
  const parsed = fileSchema.safeParse({ name, desc, env });
  if (!parsed.success) throw new Error(translate("프리셋 이름과 환경 설정을 확인해 주세요."));
  const preset: EnvironmentPreset = { ...parsed.data, id: crypto.randomUUID(), category: "custom" };
  updateStorage((entries) => [preset, ...entries]);
  return preset;
}

export function deleteCustomEnvPreset(id: string): void {
  updateStorage((entries) => {
    const next = entries.filter((entry) => storedSchema.safeParse(entry).data?.id !== id);
    return next.length === entries.length ? entries : next;
  });
}

export function exportEnvPresetJson({
  name,
  desc,
  env,
}: Pick<EnvironmentPreset, "name" | "desc" | "env">): string {
  return JSON.stringify(fileSchema.parse({ name, desc, env }), null, 2);
}

export function parseEnvPresetJson(raw: string): Omit<EnvironmentPreset, "id" | "category"> {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(
      translate("프리셋 파일을 읽을 수 없습니다. 올바른 JSON 파일인지 확인해 주세요."),
    );
  }
  const parsed = fileSchema.safeParse(data);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path.join(".") || translate("파일 구조");
    throw new Error(
      translate("환경 프리셋 형식이 올바르지 않습니다. {0} 항목을 확인해 주세요.", field),
    );
  }
  return parsed.data;
}

export function onCustomEnvPresetsChange(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY || event.key === null) cb();
  };
  window.addEventListener(CHANGE, cb);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE, cb);
    window.removeEventListener("storage", onStorage);
  };
}
