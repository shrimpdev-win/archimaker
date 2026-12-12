import type { Metadata } from "next";
import { SettingsView } from "@/components/tools/SettingsView";

export const metadata: Metadata = { title: "설정 — ArchiMaker" };

export default function Page() {
  return <SettingsView />;
}
