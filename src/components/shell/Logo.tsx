import { useId } from "react";

// Brand mark: a three-tone axonometric block with an arched opening, on a
// cobalt tile. Mirrors public/icon.svg (the window/taskbar icon).
export function LogoMark({ size = 26 }: { size?: number }) {
  const id = useId();
  const g = `${id}-g`;
  return (
    <svg
      className="logo-mark"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role="img"
      aria-label="ArchiMaker"
    >
      <defs>
        <linearGradient id={g} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#4a74f5" />
          <stop offset="1" stopColor="#2342c4" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="15" fill={`url(#${g})`} />
      <path d="M32 12.5 50.5 23 32 33.5 13.5 23Z" fill="#fff" fillOpacity="0.96" />
      <path d="M13.5 23 32 33.5V54L13.5 43.5Z" fill="#fff" fillOpacity="0.64" />
      <path d="M50.5 23 32 33.5V54l18.5-10.5Z" fill="#fff" fillOpacity="0.36" />
      <path
        d="M19.6 46.4v-7.2c0-2.6 2.9-2.2 5.2-.9 2.3 1.3 2.6 2.6 2.6 5.2v7.3Z"
        fill="#2648c9"
        fillOpacity="0.9"
      />
    </svg>
  );
}
