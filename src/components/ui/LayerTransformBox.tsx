"use client";

import { useState } from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { ChipGroup, PanelSection, PromptInput } from "@/components/ui/controls";
import { LAYER_TRANSFORM_PRESETS } from "@/lib/ai";
import type { LayerRole } from "@/lib/layers";

export function LayerTransformBox({
  role,
  busy,
  ready,
  canUndo,
  onUndo,
  onRun,
}: {
  role: LayerRole;
  busy: boolean;
  ready: boolean;
  canUndo: boolean;
  onUndo: () => void;
  onRun: (instruction: string) => void;
}) {
  const tr = useTranslate();
  const [instruction, setInstruction] = useState("");
  const presets = LAYER_TRANSFORM_PRESETS.filter(
    (p) => p.role === "all" || p.role === (role === "background" ? "background" : "prop"),
  );
  return (
    <PanelSection
      label={tr("레이어 AI 변환")}
      hint={tr(
        "선택 레이어의 위치와 불투명도를 유지합니다. 마지막 변환은 한 번 되돌릴 수 있습니다.",
      )}
      aside={
        canUndo && (
          <button type="button" className="btn-ghost btn-xs" disabled={busy} onClick={onUndo}>
            <Icons.Undo size={13} />
            {tr("변환 되돌리기")}
          </button>
        )
      }
    >
      <div className="lyr-transform">
        <ChipGroup
          size="sm"
          options={presets}
          disabled={busy}
          value={presets.find((p) => tr(p.instruction) === instruction)?.id}
          onChange={(id) => setInstruction(tr(presets.find((p) => p.id === id)?.instruction ?? ""))}
        />
        <PromptInput
          label={tr("레이어 변환 지시")}
          rows={2}
          maxLength={800}
          disabled={busy}
          value={instruction}
          onChange={setInstruction}
          placeholder={tr("외벽을 적벽돌로 바꾸고 창문에 따뜻한 불빛 추가")}
        />
        <button
          type="button"
          className="btn-secondary btn-sm"
          disabled={busy || !ready || !instruction.trim()}
          onClick={() => onRun(instruction.trim())}
        >
          <Icons.Sparkles size={14} />
          {tr("선택 레이어 AI 변환")}
        </button>
      </div>
    </PanelSection>
  );
}
