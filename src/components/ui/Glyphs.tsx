import type { ReactNode } from "react";

// Small option pictograms (32×24, 1.5px stroke). Lines use currentColor;
// `.g-fill` / `.g-fill-strong` tint shapes from the same color so a tile's
// active state recolors the whole drawing.

function G({ children }: { children: ReactNode }) {
  return (
    <svg
      className="tile-glyph"
      viewBox="0 0 32 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const VIEW: Record<string, ReactNode> = {
  exterior: (
    <>
      <path className="g-fill" d="M14 6.5 5 9.8v7.6l9 3.1Z" />
      <path d="M14 6.5 5 9.8v7.6l9 3.1M14 6.5l12 3.6v7.6L14 20.5Zm0 0v14" />
      <path d="M18 13.2v4.6m3.5-3.6v3.7" strokeWidth="1.2" />
      <path d="M2 21.5h28" strokeWidth="1" opacity="0.5" />
    </>
  ),
  aerial: (
    <>
      <path className="g-fill" d="m2 15.5 12-5.5 16 5.5-12 5.5Z" />
      <path d="m2 15.5 12-5.5 16 5.5-12 5.5Z" strokeWidth="1" />
      <path className="g-fill-strong" d="m12 12.6 5-2.3 5.5 2.3-5 2.3Z" />
      <path d="m12 12.6 5-2.3 5.5 2.3-5 2.3Zm0 0v2.6l5.5 2.4v-2.7m5-2.3v2.6l-5 2.4" />
      <path d="M4 2.5 9.5 6.5" strokeDasharray="1.5 2" />
      <circle cx="3.6" cy="2.4" r="1.3" />
    </>
  ),
  interior: (
    <>
      <path className="g-fill" d="M3 21.5 11 16h10l8 5.5Z" />
      <path d="M3 2.5h26v19H3Z" />
      <path d="M11 8h10v8H11ZM3 2.5 11 8m18-5.5L21 8M3 21.5 11 16m18 5.5L21 16" />
    </>
  ),
  elevation: (
    <>
      <path className="g-fill" d="M6 20V9l10-5 10 5v11Z" />
      <path d="M6 20V9l10-5 10 5v11" />
      <path d="M9.5 11.5h3.5v3.5H9.5Zm9.5 0h3.5v3.5H19ZM14.5 15h3v5h-3Z" strokeWidth="1.2" />
      <path d="M2.5 20h27" />
    </>
  ),
  section: (
    <>
      <path d="M5 20V9.5L16 4l11 5.5V20Z" />
      <path
        className="g-fill-strong"
        d="M5 9.5h2.2V20H5Zm19.8 0H27V20h-2.2ZM5 13.6h22V15H5Z"
        stroke="none"
      />
      <path d="M10 15v5m12-5v5" strokeWidth="1" opacity="0.6" />
      <path d="M2.5 20h27" />
    </>
  ),
  isometric: (
    <>
      <path className="g-fill" d="M16 3 26 8.5 16 14 6 8.5Z" />
      <path className="g-fill-strong" d="m26 8.5-10 5.5v7.5l10-5.5Z" />
      <path d="M16 3 26 8.5 16 14 6 8.5Zm-10 5.5V16l10 5.5L26 16V8.5M16 14v7.5" />
    </>
  ),
  sketch: (
    <>
      <path d="M3.5 19c2.5-5 4.5 1.5 7-3.5s4-6.5 6.5-1.5" strokeDasharray="0" />
      <path d="M4 21.5h12" strokeWidth="1" opacity="0.5" />
      <path className="g-fill" d="m19.5 4.5 7 7-3 3-7-7Z" />
      <path d="m19.5 4.5 7 7-3 3-7-7Zm-3 3-1.7 4.7 4.7-1.7" />
    </>
  ),
  model: (
    <>
      <path className="g-fill-strong" d="M4 17.5h24v3H4Z" stroke="none" />
      <path d="M4 17.5h24v3H4Z" strokeWidth="1" />
      <path className="g-fill" d="M8 17.5V11l4.5-4 4.5 4v6.5Z" />
      <path d="M8 17.5V11l4.5-4 4.5 4v6.5M12.5 7l8-2.5 4.5 4V15l-8 2.5M17 11l8-2.5" />
    </>
  ),
};

const LIGHT: Record<string, ReactNode> = {
  day: (
    <>
      <circle className="g-fill" cx="16" cy="12" r="4" />
      <path d="M16 3v2.5m0 13V21M7 12h2.5m13 0H25m-15.4-6.4 1.8 1.8m9.2 9.2 1.8 1.8m0-12.8-1.8 1.8m-9.2 9.2-1.8 1.8" />
    </>
  ),
  golden: (
    <>
      <path className="g-fill" d="M9.5 17a6.5 6.5 0 0 1 13 0Z" />
      <path d="M9.5 17a6.5 6.5 0 0 1 13 0M3 17h26M5 21h22" />
      <path d="M16 5.5V8m-7.5.5 1.6 1.6M23.5 8.5l-1.6 1.6" />
    </>
  ),
  blue: (
    <>
      <path className="g-fill" d="M8 21V11.5h8V21Z" />
      <path d="M8 21V11.5h8V21m-5-6.5h2m-2 3h2M3 21h26" />
      <path className="g-fill-strong" d="M10.5 14h1.5v1.5h-1.5Zm0 3h1.5v1.5h-1.5Z" stroke="none" />
      <path d="M24.5 4.5a4.5 4.5 0 1 0 2.9 7.9 3.7 3.7 0 0 1-2.9-7.9Z" />
    </>
  ),
  night: (
    <>
      <path className="g-fill" d="M17.5 4a8 8 0 1 0 8.3 11.5A6.4 6.4 0 0 1 17.5 4Z" />
      <path d="M17.5 4a8 8 0 1 0 8.3 11.5A6.4 6.4 0 0 1 17.5 4Z" />
      <path d="M25 4v3m-1.5-1.5h3M28.5 9.5v2M27.5 10.5h2" strokeWidth="1.2" />
    </>
  ),
  overcast: (
    <>
      <path
        className="g-fill"
        d="M10 19.5a4.5 4.5 0 0 1-.6-9 6.5 6.5 0 0 1 12.4-1.6A5.3 5.3 0 1 1 23 19.5Z"
      />
      <path d="M10 19.5a4.5 4.5 0 0 1-.6-9 6.5 6.5 0 0 1 12.4-1.6A5.3 5.3 0 1 1 23 19.5Z" />
    </>
  ),
};

const CONTROL: Record<string, ReactNode> = {
  canny: (
    <>
      <rect className="g-fill-strong" x="3" y="3" width="26" height="18" rx="2" stroke="none" />
      <path d="M8 18V11l8-5 8 5v7m-11 0v-4h6v4" />
    </>
  ),
  lineart: (
    <>
      <rect x="3" y="3" width="26" height="18" rx="2" strokeWidth="1" opacity="0.55" />
      <path d="M8 18V11l8-5 8 5v7M8 18h16m-11 0v-4h6v4" />
    </>
  ),
  depth: (
    <>
      <path className="g-fill-strong" d="M5 18.5 16 13l11 5.5-11 3Z" stroke="none" />
      <path className="g-fill" d="M7 12.5 16 8l9 4.5-9 3Z" stroke="none" />
      <path d="M5 18.5 16 13l11 5.5-11 3Zm2-6L16 8l9 4.5-9 3Zm2.5-5.3L16 3.5l6.5 3.7L16 9.5Z" />
    </>
  ),
  sketch: (
    <>
      <path d="M6 19c.6-3 .2-6 .8-8.6M6.8 10.4c2.8-2 6-4.3 9.3-6.2 2.8 1.8 6 4 9 6.3M25 10.2c.4 3 .1 6 .7 8.8M4.5 19.3c7.5-.6 15-.4 22.8-.2" />
      <path d="M13.5 19v-4.6c1.4-.3 3.2-.2 4.8.1V19" strokeWidth="1.2" />
    </>
  ),
};

const PRIMITIVE: Record<string, ReactNode> = {
  mass: (
    <>
      <path className="g-fill" d="M16 4.5 25 9.5 16 14.5 7 9.5Z" />
      <path d="M16 4.5 25 9.5 16 14.5 7 9.5Zm-9 5V16l9 5 9-5V9.5m-9 5V21" />
    </>
  ),
  gable: (
    <>
      <path className="g-fill" d="M7 20v-7l4.5-5 4.5 5v7Z" />
      <path d="M7 20v-7l4.5-5 4.5 5v7Zm4.5-12 9-3 4.5 5v7l-9 3M16 13l9-3" />
    </>
  ),
  cylinder: (
    <>
      <ellipse className="g-fill" cx="16" cy="6.5" rx="7" ry="2.8" />
      <path d="M9 6.5v11c0 1.6 3.1 2.8 7 2.8s7-1.2 7-2.8v-11" />
      <ellipse cx="16" cy="6.5" rx="7" ry="2.8" />
    </>
  ),
  tree: (
    <>
      <circle className="g-fill" cx="16" cy="9" r="6" />
      <circle cx="16" cy="9" r="6" />
      <path d="M16 15v6.5m-2.5 0h5" />
    </>
  ),
  person: (
    <>
      <circle className="g-fill" cx="16" cy="5" r="2.3" />
      <circle cx="16" cy="5" r="2.3" />
      <path d="M16 8.5v6.5m-3.5-4h7M16 15l-2.5 6.5M16 15l2.5 6.5" />
    </>
  ),
  car: (
    <>
      <path className="g-fill" d="M4.5 16.5v-3.2l4-1 3-3.3h8.5l3.3 3.3 4.2 1v3.2Z" />
      <path d="M4.5 16.5v-3.2l4-1 3-3.3h8.5l3.3 3.3 4.2 1v3.2Z" />
      <circle cx="10" cy="17" r="2" />
      <circle cx="22" cy="17" r="2" />
    </>
  ),
};

function pick(map: Record<string, ReactNode>, id: string) {
  const body = map[id];
  return body ? <G>{body}</G> : null;
}

export const viewGlyph = (id: string) => pick(VIEW, id);
export const lightingGlyph = (id: string) => pick(LIGHT, id);
export const controlGlyph = (id: string) => pick(CONTROL, id);
export const primitiveGlyph = (id: string) => pick(PRIMITIVE, id);

// Proportional frame for an aspect ratio like "16:9", fitted into 26×18.
export function AspectShape({ ratio }: { ratio: string }) {
  const [w, h] = ratio.split(":").map(Number);
  const box = { w: 26, h: 18 };
  const r = w / h;
  const width = r >= box.w / box.h ? box.w : Math.round(box.h * r);
  const height = r >= box.w / box.h ? Math.round(box.w / r) : box.h;
  return <span className="aspect-shape" style={{ width, height }} aria-hidden="true" />;
}
