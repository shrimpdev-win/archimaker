import { describe, expect, it } from "vitest";
import { describePartialFailure, formatReset, formatWindow } from "@/lib/ai/status";

// Local-time instants (the formatter works in the user's time zone).
const at = (y: number, mo: number, d: number, h: number, mi: number) =>
  new Date(y, mo - 1, d, h, mi).getTime();
const sec = (ms: number) => Math.floor(ms / 1000);

describe("formatReset", () => {
  it("is empty without a reset time", () => {
    expect(formatReset(null, Date.now())).toBe("");
    expect(formatReset(undefined, Date.now())).toBe("");
    expect(formatReset(0, Date.now())).toBe("");
  });

  it("shows only the time when the reset is on the same day as `now`", () => {
    const now = at(2026, 11, 27, 9, 0);
    const label = formatReset(sec(at(2026, 11, 27, 18, 30)), now);
    expect(label).toContain("30");
    expect(label).not.toContain("27");
  });

  it("adds the date when the reset is on another day than `now`", () => {
    const now = at(2026, 11, 27, 23, 50);
    const label = formatReset(sec(at(2026, 11, 28, 0, 10)), now);
    expect(label).toContain("28");
    expect(label).toContain("11");
  });

  it("depends on the given clock, not on the real time", () => {
    const reset = sec(at(2026, 11, 28, 8, 0));
    expect(formatReset(reset, at(2026, 11, 28, 1, 0))).not.toContain("28");
    expect(formatReset(reset, at(2026, 11, 27, 22, 0))).toContain("28");
  });
});

describe("formatWindow", () => {
  it("labels the window, usage and reset", () => {
    const now = at(2026, 11, 27, 9, 0);
    const text = formatWindow(
      { usedPercent: 42, windowDurationMins: 300, resetsAt: sec(at(2026, 11, 27, 12, 0)) },
      now,
    );
    expect(text).toMatch(/^5시간 한도 42% 사용 · .+ 리셋$/);
    expect(formatWindow({ usedPercent: 10, windowDurationMins: 10080 }, now)).toBe(
      "1주 한도 10% 사용",
    );
    expect(formatWindow(null, now)).toBeNull();
  });
});

describe("describePartialFailure", () => {
  it("states how many of the requested images failed and why", () => {
    const text = describePartialFailure(
      { requested: 4, failed: 2, reasons: ["시간 초과", "도구 오류"] },
      Date.now(),
    );
    expect(text).toBe("4장 중 2장은 실패했습니다 — 시간 초과 / 도구 오류");
  });

  it("adds when the usage limit resets", () => {
    const now = at(2026, 11, 27, 9, 0);
    const text = describePartialFailure(
      { requested: 2, failed: 1, reasons: ["한도"], resetsAt: sec(at(2026, 11, 27, 14, 5)) },
      now,
    );
    expect(text).toMatch(/^2장 중 1장은 실패했습니다 — 한도 \(사용 한도 리셋 .+05\)$/);
  });
});
