import { afterEach, describe, expect, it, vi } from "vitest";
import { fanOut, parseJsonReply, pickFatalError } from "@/lib/ai/output";
import { AiError } from "@/lib/ai/tauri";

afterEach(() => {
  vi.restoreAllMocks();
});

// Each call of `one` takes the next outcome in order.
function sequence(outcomes: (string | Error)[]) {
  let i = 0;
  return () => {
    const next = outcomes[i++];
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
}

describe("fanOut", () => {
  it("returns every result when all requests succeed", async () => {
    const out = await fanOut(3, sequence(["a", "b", "c"]));
    expect(out).toEqual({ results: ["a", "b", "c"] });
  });

  it("reports partial failures with their distinct reasons instead of dropping them", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const out = await fanOut(
      4,
      sequence([
        "a",
        new AiError("turn_failed", "이미지 도구가 응답하지 않았습니다."),
        new AiError("turn_failed", "이미지 도구가 응답하지 않았습니다."),
        new AiError("usage_limit", "사용량 한도에 도달했습니다.", 1_800_000_000),
      ]),
    );
    expect(out.results).toEqual(["a"]);
    expect(out.partialFailure).toEqual({
      requested: 4,
      failed: 3,
      reasons: ["이미지 도구가 응답하지 않았습니다.", "사용량 한도에 도달했습니다."],
      resetsAt: 1_800_000_000,
    });
  });

  it("prefers a usage-limit error with its reset time when every request failed", async () => {
    const other = new AiError("turn_failed", "실패");
    const early = new AiError("usage_limit", "한도", 1_700_000_000);
    const late = new AiError("usage_limit", "한도", 1_700_000_600);
    await expect(fanOut(3, sequence([other, early, late]))).rejects.toBe(late);
  });

  it("throws the first error when none of them is a usage limit", async () => {
    const first = new AiError("turn_failed", "첫 번째");
    await expect(fanOut(2, sequence([first, new Error("두 번째")]))).rejects.toBe(first);
  });

  it("turns a cancel during the run into an AbortError even if results arrived", async () => {
    const ctrl = new AbortController();
    const one = async () => {
      ctrl.abort();
      return "late";
    };
    await expect(fanOut(2, one, ctrl.signal)).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("pickFatalError", () => {
  it("keeps a usage-limit error even without a reset time", () => {
    const limit = new AiError("usage_limit", "한도");
    expect(pickFatalError([new Error("x"), limit])).toBe(limit);
  });
});

describe("parseJsonReply", () => {
  it("parses valid JSON", () => {
    expect(parseJsonReply('{"a":1}')).toEqual({ a: 1 });
  });

  it("accepts a BOM or one fenced JSON reply", () => {
    expect(parseJsonReply('\uFEFF{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonReply('\uFEFF\x60\x60\x60json\r\n{"a":1}\r\n\x60\x60\x60')).toEqual({ a: 1 });
  });

  it.each(['{"a":1} {"b":2}', '{"private":', 'explanation {"a":1}', "private words"])(
    "rejects ambiguous or damaged output without echoing it",
    (reply) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      expect(() => parseJsonReply(reply)).toThrow("JSON");
      expect(log).not.toHaveBeenCalled();
    },
  );

  it("says so when the reply was empty", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => parseJsonReply("")).toThrow("빈 응답");
  });
});
