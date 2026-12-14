"use client";

import { useEffect, useState, type ReactNode } from "react";

export default function FriendsLayout({ children }: { children: ReactNode }) {
  const [visit, setVisit] = useState(0);

  // Next preserves the current list and selected tab on same-page navigation.
  useEffect(() => {
    const reopen = () => setVisit((current) => current + 1);
    window.addEventListener("goplan:reopen-friends", reopen);
    return () => window.removeEventListener("goplan:reopen-friends", reopen);
  }, []);

  return (
    <div key={visit} className="global-workspace mx-auto max-w-3xl px-4 py-6 sm:px-8 sm:py-10 [&_button]:min-h-11">
      {children}
    </div>
  );
}
