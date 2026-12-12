"use client";

import { useEffect, useState } from "react";

// A clock that advances once a minute so time labels ("N분 전", "오늘",
// reset times) don't freeze while a screen stays open. Labels take it as an
// argument: a bare Date.now()/new Date() inside render would be memoized away
// by the React Compiler.
export function useMinuteClock(): number {
  const [now, setNow] = useState(0);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const t = setInterval(tick, 60_000);
    // Timers are throttled while the window is hidden; catch up on return.
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", tick);
    };
  }, []);
  return now;
}
