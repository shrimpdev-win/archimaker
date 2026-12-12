import type { Metadata, Viewport } from "next";
import { AppShell } from "@/components/shell/AppShell";
import "./globals.css";
import "./shell.css";
import "./studio.css";
import "./tools.css";
import "./responsive.css";

export const metadata: Metadata = {
  title: "ArchiMaker — 건축 설계 AI 스튜디오",
  description: "텍스트·이미지·마스크·구조 제어로 건축 이미지를 생성하고 편집하는 AI 스튜디오",
  icons: { icon: "/icon.svg" },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  colorScheme: "light dark",
};

// Runs before first paint so dark-mode users don't see a light flash.
// A saved "light"/"dark" wins; otherwise (unset or "system") follow the OS.
// Key must match THEME_KEY in components/shell/theme.ts.
const THEME_BOOT =
  'try{var t=localStorage.getItem("archimaker:theme");if(t!=="light"&&t!=="dark")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";document.documentElement.dataset.theme=t}catch(e){}';

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ko" data-theme="light" suppressHydrationWarning>
      <head>
        {[400, 500, 600, 700].map((weight) => (
          <link
            key={weight}
            rel="preload"
            href={`/fonts/ui-${weight}.woff2`}
            as="font"
            type="font/woff2"
            crossOrigin="anonymous"
          />
        ))}
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: static theme bootstrap, no user input */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      </head>
      <body>
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
