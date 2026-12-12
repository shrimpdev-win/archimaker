"use client";

import { useEffect, useRef, useState } from "react";
import { releaseSource, type SourceImage } from "@/lib/client/image";

// State for a SourceImage this component owns: replacing or unmounting
// revokes the previous object URL.
export function useOwnedImage() {
  const [value, setValue] = useState<SourceImage | null>(null);
  const latest = useRef<SourceImage | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      releaseSource(latest.current);
      latest.current = null;
    };
  }, []);

  const set = (next: SourceImage | null) => {
    if (!mounted.current) {
      releaseSource(next);
      return;
    }
    if (latest.current && latest.current !== next) releaseSource(latest.current);
    latest.current = next;
    setValue(next);
  };

  return [value, set] as const;
}
