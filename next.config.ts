import type { NextConfig } from "next";

// Tauri serves the static export from ../out; there is no Node server at
// runtime, so no route handlers, proxy, or SSR — every screen is a client
// component and AI calls go through Tauri commands (see src/lib/ai).
const nextConfig: NextConfig = {
  output: "export",
  images: { unoptimized: true },
  reactCompiler: true,
};

export default nextConfig;
