"use client";

import { createContext, useContext, useEffect, useEffectEvent } from "react";
import type { TripInvalidation } from "@/features/trips/application/trip-tab-sync";

export type TripListener = (domain: TripInvalidation) => void;
export const TripInvalidations = createContext<Set<TripListener> | null>(null);

// Scoped to the authenticated trip layout. Collapsed panels have no listener
// and fetch their own current snapshot when opened.
export function useTripInvalidation(callback: TripListener) {
  const listeners = useContext(TripInvalidations);
  const onChange = useEffectEvent(callback);
  useEffect(() => {
    if (!listeners) return;
    const listener: TripListener = (domain) => onChange(domain);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, [listeners]);
}
