"use client";

import * as Dialog from "@radix-ui/react-dialog";
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { collapsedSidebar, useReducedMotion } from "@/shared/hooks/browser-preferences";

type SidebarContextValue = {
  isCollapsed: boolean;
  toggle: () => void;
  closeMobile: () => void;
};

const SidebarContext = createContext<SidebarContextValue | null>(null);

export function SidebarProvider({ children }: { children: ReactNode }) {
  const { enabled: isCollapsed } = collapsedSidebar.useValue();
  const reducedMotion = useReducedMotion();

  // Include dialogs rendered outside the shell through portals.
  useLayoutEffect(() => {
    document.body.toggleAttribute("data-reduce-motion", reducedMotion);
    return () => document.body.removeAttribute("data-reduce-motion");
  }, [reducedMotion]);

  const [isMobileOpen, setIsMobileOpen] = useState(false);

  const toggle = useCallback(() => {
    collapsedSidebar.set(!collapsedSidebar.snapshot().enabled);
  }, []);

  const closeMobile = useCallback(() => {
    setIsMobileOpen(false);
  }, []);

  const value = useMemo(
    () => ({ isCollapsed, toggle, closeMobile }),
    [isCollapsed, toggle, closeMobile],
  );

  return (
    <SidebarContext.Provider value={value}>
      <Dialog.Root open={isMobileOpen} onOpenChange={setIsMobileOpen}>
        {children}
      </Dialog.Root>
    </SidebarContext.Provider>
  );
}

export function useSidebar(): SidebarContextValue {
  const ctx = useContext(SidebarContext);
  if (!ctx) {
    throw new Error("useSidebar must be used within SidebarProvider");
  }
  return ctx;
}
