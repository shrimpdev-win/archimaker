// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GalleryPickerModal,
  type GalleryPickerModalProps,
} from "@/components/ui/GalleryPickerModal";
import { ImageDropzone } from "@/components/ui/ImageDropzone";
import {
  getHistory,
  type HistoryPreview,
  listHistoryActivity,
  listHistoryPage,
} from "@/lib/client/history";

const { error } = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("@/components/shell/Toast", () => ({ useToast: () => ({ error }) }));
vi.mock("@/lib/client/history", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client/history")>()),
  getHistory: vi.fn(),
  listHistoryPage: vi.fn(),
  listHistoryActivity: vi.fn(),
}));

const entries: HistoryPreview[] = Array.from({ length: 7 }, (_, i) => ({
  id: `image-0${i}-long-id`,
  tool: "generate",
  createdAt: 100 - i,
  width: 800,
  height: 600,
  prompt: `주택 ${i}`,
  provider: "codex",
  model: "test",
  thumbnail: null,
}));
const blob = new Blob(["original"], { type: "image/jpeg" });
const onPick = vi.fn<(files: File[]) => void>();
const onClose = vi.fn();
let root: Root;
let opener: HTMLButtonElement;

function render(props: Partial<GalleryPickerModalProps> = {}) {
  root.render(createElement(GalleryPickerModal, { open: true, onPick, onClose, ...props }));
}
function buttons(selector: string) {
  return document.querySelectorAll<HTMLButtonElement>(selector);
}
async function click(button: HTMLButtonElement) {
  await act(async () => button.click());
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  vi.mocked(listHistoryActivity).mockResolvedValue(entries);
  vi.mocked(listHistoryPage).mockResolvedValue({ entries, nextCursor: null });
  vi.mocked(getHistory).mockImplementation(async (id) => {
    const item = entries.find((entry) => entry.id === id);
    return item && { ...item, blob };
  });
  opener = document.body.appendChild(document.createElement("button"));
  opener.focus();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("gallery image import", () => {
  it("opens on demand, traps Tab, handles Escape and restores the opener", async () => {
    await act(async () => render({ open: false }));
    expect(listHistoryPage).not.toHaveBeenCalled();
    await act(async () => render());
    expect(document.activeElement).toBe(document.querySelector('[aria-modal="true"] input'));
    const controls = buttons('[role="dialog"] button');
    controls[controls.length - 1].focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", cancelable: true }));
    expect(document.activeElement).toBe(controls[0]);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(onClose).toHaveBeenCalledOnce();
    await act(async () => render({ open: false }));
    expect(document.activeElement).toBe(opener);
  });

  it("returns the original as a named File on a single click", async () => {
    await act(async () => render());
    expect(getHistory).not.toHaveBeenCalled();
    await click(buttons(".gallery-picker-card")[0]);
    expect(onPick.mock.calls[0][0]).toMatchObject([
      {
        name: "archimaker-generate-image-00.jpg",
        size: blob.size,
        type: blob.type,
        lastModified: 100,
      },
    ]);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("respects remaining capacity and preserves click order when selections change", async () => {
    await act(async () => render({ multi: true, max: 2 }));
    const cards = buttons(".gallery-picker-card");
    await click(cards[2]);
    await click(cards[0]);
    expect(cards[1].disabled).toBe(true);
    await click(cards[0]);
    await click(cards[1]);
    expect(getHistory).not.toHaveBeenCalled();
    await click(buttons(".gallery-picker-foot .btn-primary")[0]);
    expect(onPick.mock.calls[0][0].map((file) => file.lastModified)).toEqual([98, 99]);
  });

  it("leaves the dialog open and reports a missing original", async () => {
    vi.mocked(getHistory).mockResolvedValueOnce(undefined);
    await act(async () => render());
    await click(buttons(".gallery-picker-card")[0]);
    expect(error).toHaveBeenCalledOnce();
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("discards a late original after dismissal", async () => {
    let finish!: (item: { blob: Blob } & HistoryPreview) => void;
    vi.mocked(getHistory).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await act(async () => render());
    await click(buttons(".gallery-picker-card")[0]);
    expect(document.querySelector(".gallery-picker-foot .spinner")).toBeTruthy();
    await act(async () => render({ open: false }));
    await act(async () => finish({ ...entries[0], blob }));
    expect(onPick).not.toHaveBeenCalled();
  });

  it("offers local selection in an empty gallery", async () => {
    vi.mocked(listHistoryActivity).mockResolvedValue([]);
    vi.mocked(listHistoryPage).mockResolvedValue({ entries: [], nextCursor: null });
    const onOpenLocalFile = vi.fn();
    await act(async () => render({ onOpenLocalFile }));
    await click(buttons(".gallery-picker-empty button")[0]);
    expect(onOpenLocalFile).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("opens one of six recent items directly and keeps both compact actions", async () => {
    const onFile = vi.fn();
    await act(async () => root.render(createElement(ImageDropzone, { onFile })));
    expect(buttons(".dropzone-recent-item")).toHaveLength(6);
    await click(buttons(".dropzone-recent-item")[1]);
    expect(onFile).toHaveBeenCalledWith(expect.objectContaining({ lastModified: 99 }));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => root.render(createElement(ImageDropzone, { onFile, compact: true })));
    expect(buttons(".dropzone-cta button")).toHaveLength(2);
    expect(buttons(".dropzone-recent-item")).toHaveLength(0);
    expect(document.querySelector('input[type="file"][hidden]')).toBeTruthy();
    expect(document.querySelector("button button")).toBeNull();
  });
});
