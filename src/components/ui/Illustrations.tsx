// Line illustrations for empty states and the home hero. Strokes use
// currentColor; fills use the .ill-* classes so they follow the theme.

type ArtProps = { size?: number };

function Sparkle({ x, y, r }: { x: number; y: number; r: number }) {
  const k = r * 0.28;
  return (
    <path
      className="ill-accent-fill"
      stroke="none"
      d={`M${x} ${y - r}C${x + k * 0.4} ${y - k} ${x + k} ${y - k * 0.4} ${x + r} ${y}C${x + k} ${y + k * 0.4} ${x + k * 0.4} ${y + k} ${x} ${y + r}C${x - k * 0.4} ${y + k} ${x - k} ${y + k * 0.4} ${x - r} ${y}C${x - k} ${y - k * 0.4} ${x - k * 0.4} ${y - k} ${x} ${y - r}Z`}
    />
  );
}

function Frame({ size, children }: { size: number; children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={(size * 120) / 168}
      viewBox="0 0 168 120"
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

// Drafting sheet with an axonometric massing and a spark: "compose".
export function ArtCompose({ size = 168 }: ArtProps) {
  const grid = [24, 38, 52, 66, 80, 94];
  return (
    <Frame size={size}>
      <rect className="ill-paper" x="14" y="8" width="140" height="104" rx="9" />
      <g className="ill-grid" strokeWidth="1">
        {grid.map((y) => (
          <path key={`h${y}`} d={`M15 ${y}h138`} />
        ))}
        {[34, 54, 74, 94, 114, 134].map((x) => (
          <path key={`v${x}`} d={`M${x} 9v102`} />
        ))}
      </g>
      <path className="ill-paper" d="m60 66 32-16 32 16-32 16Z" />
      <path className="ill-soft" d="M60 66v14l32 16V82Z" />
      <path className="ill-soft-2" d="M124 66v14L92 96V82Z" />
      <path d="m60 66 32-16 32 16-32 16Zm0 0v14l32 16 32-16V66M92 82v14" />
      <path className="ill-paper" d="m68 44 14-7 14 7-14 7Z" />
      <path className="ill-soft" d="M68 44v20l14 7V51Z" />
      <path className="ill-soft-2" d="M96 44v20l-14 7V51Z" />
      <path d="m68 44 14-7 14 7-14 7Zm0 0v20l14 7 14-7V44M82 51v20" />
      <path d="M100 74.5v6m6-9v6m6-9v6" strokeWidth="1.2" opacity="0.7" />
      <Sparkle x={130} y={30} r={8} />
      <Sparkle x={143} y={45} r={4.5} />
    </Frame>
  );
}

// Stacked photos with an upload badge: "bring an image".
export function ArtUpload({ size = 168 }: ArtProps) {
  return (
    <Frame size={size}>
      <rect
        className="ill-paper"
        x="34"
        y="22"
        width="88"
        height="66"
        rx="7"
        transform="rotate(-7 78 55)"
        opacity="0.9"
      />
      <rect className="ill-paper" x="44" y="28" width="88" height="66" rx="7" />
      <path className="ill-soft" d="M45 93V75l22-16 18 13 13-9 33 22v8Z" stroke="none" />
      <path d="m45 77 22-18 18 13 13-9 33 22" />
      <circle className="ill-soft-2" cx="112" cy="46" r="6" stroke="none" />
      <circle className="ill-accent-fill" cx="128" cy="92" r="15" stroke="none" />
      <path d="M128 99V85m-6 5.5 6-6 6 6" stroke="#fff" strokeWidth="2" />
    </Frame>
  );
}

// Fanned frames: "empty gallery".
export function ArtGallery({ size = 168 }: ArtProps) {
  return (
    <Frame size={size}>
      <rect
        className="ill-paper"
        x="30"
        y="30"
        width="70"
        height="54"
        rx="6"
        transform="rotate(-10 65 57)"
      />
      <rect
        className="ill-paper"
        x="68"
        y="30"
        width="70"
        height="54"
        rx="6"
        transform="rotate(10 103 57)"
      />
      <rect className="ill-paper" x="49" y="24" width="70" height="56" rx="6" />
      <path className="ill-soft" d="M50 79V67l17-12 13 9 10-6 28 18v3Z" stroke="none" />
      <path d="m50 69 17-14 13 9 10-6 28 18" />
      <circle className="ill-soft-2" cx="103" cy="38" r="5" stroke="none" />
      <path d="M58 98h52M66 106h36" strokeWidth="1.2" opacity="0.5" />
      <Sparkle x={128} y={22} r={6} />
    </Frame>
  );
}

// Photo, magnifier and text lines: "analysis".
export function ArtAnalyze({ size = 168 }: ArtProps) {
  return (
    <Frame size={size}>
      <rect className="ill-paper" x="22" y="18" width="72" height="56" rx="6" />
      <path className="ill-soft" d="M23 73V61l16-12 12 9 9-6 33 21Z" stroke="none" />
      <path d="m23 63 16-14 12 9 9-6 33 21" />
      <rect className="ill-paper" x="76" y="46" width="70" height="56" rx="6" />
      <path d="M86 60h40M86 70h50M86 80h32M86 90h44" strokeWidth="1.2" opacity="0.6" />
      <circle className="ill-paper" cx="70" cy="74" r="15" />
      <circle className="ill-soft-2" cx="70" cy="74" r="11" stroke="none" opacity="0.6" />
      <circle cx="70" cy="74" r="15" />
      <path d="m81 85 11 11" strokeWidth="3" />
      <Sparkle x={140} y={32} r={6} />
    </Frame>
  );
}

// Home hero: an axonometric wireframe of a small building complex on a
// site grid. Coordinates are projected from (x, y, z) in code.
const S = 10.5;
const O = { x: 280, y: 236 };
const iso = (x: number, y: number, z: number) =>
  `${(O.x + (x - y) * 0.866 * S).toFixed(1)} ${(O.y + (x + y) * 0.5 * S - z * S).toFixed(1)}`;

function boxPath(x0: number, y0: number, w: number, d: number, h: number) {
  const x1 = x0 + w;
  const y1 = y0 + d;
  return [
    `M${iso(x0, y0, h)}L${iso(x1, y0, h)}L${iso(x1, y1, h)}L${iso(x0, y1, h)}Z`,
    `M${iso(x1, y0, h)}L${iso(x1, y0, 0)}L${iso(x1, y1, 0)}L${iso(x0, y1, 0)}L${iso(x0, y1, h)}`,
    `M${iso(x1, y1, h)}L${iso(x1, y1, 0)}`,
  ].join("");
}

function floorLines(x0: number, y0: number, w: number, d: number, h: number, step: number) {
  const x1 = x0 + w;
  const y1 = y0 + d;
  let p = "";
  for (let z = step; z < h; z += step) {
    p += `M${iso(x1, y0, z)}L${iso(x1, y1, z)}L${iso(x0, y1, z)}`;
  }
  return p;
}

export function HeroAxonometric({ className }: { className?: string }) {
  const lines: string[] = [];
  for (let i = -14; i <= 14; i += 2) {
    lines.push(`M${iso(i, -14, 0)}L${iso(i, 14, 0)}`, `M${iso(-14, i, 0)}L${iso(14, i, 0)}`);
  }
  return (
    <svg
      className={className}
      viewBox="0 0 560 360"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={lines.join("")} strokeWidth="0.75" opacity="0.55" />
      <path d={boxPath(-9, 2, 8, 7, 3)} strokeWidth="1.2" />
      <path d={floorLines(-9, 2, 8, 7, 3, 1.5)} strokeWidth="0.7" opacity="0.7" />
      <path d={boxPath(-1, -5, 11, 8, 6)} strokeWidth="1.2" />
      <path d={floorLines(-1, -5, 11, 8, 6, 2)} strokeWidth="0.7" opacity="0.7" />
      <path d={boxPath(-7, -8, 5, 5, 17)} className="hero-accent" strokeWidth="1.6" />
      <path d={floorLines(-7, -8, 5, 5, 17, 2.4)} className="hero-accent" strokeWidth="0.8" />
      <path
        d={`M${iso(3, 9, 0)}L${iso(3, 13, 0)}M${iso(6, 9, 0)}L${iso(6, 13, 0)}`}
        strokeWidth="1"
        strokeDasharray="2 3"
      />
      <circle cx={O.x + (12 - -10) * 0.866 * S} cy={O.y + (12 + -10) * 0.5 * S - 9 * S} r="3" />
    </svg>
  );
}
