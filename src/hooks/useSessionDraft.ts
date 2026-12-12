"use client";

import { useEffect, useRef, useState } from "react";

// The caller validates stored data before applying it. Never expose session
// storage during prerender or write initial defaults over a restored draft.
export function useSessionDraft(
  key: string,
  draft: unknown,
  restore: (stored: unknown) => void,
  skipRestore: boolean,
) {
  const [ready, setReady] = useState(false);
  const initial = useRef({ restore, skipRestore });
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    try {
      if (!initial.current.skipRestore) {
        const saved = sessionStorage.getItem(key);
        if (saved) initial.current.restore(JSON.parse(saved));
      }
    } catch {
      console.warn("이번 세션의 생성 초안을 읽을 수 없습니다.");
    }
    setReady(true);
  }, [key]);

  const serialized = JSON.stringify(draft);
  const warned = useRef(false);
  useEffect(() => {
    if (!ready) return;
    try {
      sessionStorage.setItem(key, serialized);
    } catch {
      if (!warned.current) console.warn("이번 세션의 생성 초안을 보관할 수 없습니다.");
      warned.current = true;
    }
  }, [ready, key, serialized]);
}
