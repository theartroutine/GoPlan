"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { Button } from "@/shared/ui/button";
import { getApiErrorData, getApiErrorCode, getApiErrorStatus } from "@/shared/http/api-errors";
import { PreviewQueue } from "@/features/trips/application/preview-queue";

const PreviewContext = createContext<PreviewQueue | null>(null);

const AccessLostContext = createContext<(() => void) | null>(null);

export function useTripAccessLost() {
  return useContext(AccessLostContext);
}

export function useTripPreviews() {
  return useContext(PreviewContext);
}

// A denied write may only mean the viewer is no longer assigned or allowed to pay.
export function useTripWriteAccessCheck() {
  const previews = useTripPreviews();
  return (error: unknown) => {
    if (getApiErrorStatus(error) === 401 || getApiErrorCode(error) === "TRIP_NOT_FOUND") {
      previews?.checkAccess(error);
    }
  };
}

// The authenticated layout owns this instance. A fresh list must authorize
// each tab's items before their previews can mount and reuse a Blob.
export function TripPreviewProvider({ children }: { children: ReactNode }) {
  const [accessError, setAccessError] = useState<"temporary" | "denied" | null>(null);
  const [queue] = useState(() => new PreviewQueue(
    (seconds) => toast.error(`Preview loading paused. Retrying in ${seconds}s.`, {
      id: "trip-preview-throttle",
      position: "bottom-center",
      closeButton: true,
    }),
    (error) => {
      const status = getApiErrorStatus(error);
      if (status === 401 || status === 403 || getApiErrorCode(error) === "TRIP_NOT_FOUND") {
        const data = getApiErrorData(error);
        const temporary = status === 401 && data && typeof data === "object" &&
          "code" in data && data.code === "refresh_auth_soft_failed";
        setAccessError(temporary ? "temporary" : "denied");
        return true;
      }
      return false;
    },
  ));
  useEffect(() => () => queue.clear(), [queue]);
  const loseAccess = useCallback(() => {
    queue.clear();
    setAccessError("denied");
  }, [queue]);

  if (accessError === "temporary") {
    return (
      <div className="p-6 text-center">
        <p role="alert">Could not verify trip access.</p>
        <Button variant="ghost" onClick={() => setAccessError(null)}>Retry</Button>
      </div>
    );
  }
  if (accessError === "denied") {
    return <p role="alert" className="p-6 text-center">Trip access lost. Reload to try again.</p>;
  }
  return (
    <AccessLostContext.Provider value={loseAccess}>
      <PreviewContext.Provider value={queue}>{children}</PreviewContext.Provider>
    </AccessLostContext.Provider>
  );
}

// A missing trip list, unlike a missing thumbnail, invalidates the whole trip.
export function useTripListAccessCheck() {
  const previews = useTripPreviews();
  const loseAccess = useTripAccessLost();
  return useCallback((error: unknown) => {
    if (getApiErrorStatus(error) === 404) loseAccess?.();
    else previews?.checkAccess(error);
  }, [loseAccess, previews]);
}
