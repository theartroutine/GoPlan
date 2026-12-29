"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { Button } from "@/shared/ui/button";
import { getApiErrorData, getApiErrorCode, getApiErrorStatus } from "@/shared/http/api-errors";
import { PreviewQueue } from "@/features/trips/application/preview-queue";

const PreviewContext = createContext<PreviewQueue | null>(null);

const RoleDeniedContext = createContext<(() => void) | undefined>(undefined);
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
  const onRoleDenied = useContext(RoleDeniedContext);
  return useCallback((error: unknown, permission?: "role") => {
    const code = getApiErrorCode(error);
    const status = getApiErrorStatus(error);
    const roleDenied = code === "NOT_CAPTAIN" || (permission === "role" && code === "PERMISSION_DENIED");
    if (status === 403 && roleDenied) {
      onRoleDenied?.();
    } else if (status === 401 || code === "TRIP_NOT_FOUND") {
      previews?.checkAccess(error);
    }
  }, [onRoleDenied, previews]);
}

export function TripAccessLost() {
  return <p role="alert" className="p-6 text-center">Trip access lost. Reload to try again.</p>;
}

// The authenticated layout owns this instance. A fresh list must authorize
// each tab's items before their previews can mount and reuse a Blob.
export function TripPreviewProvider({ children, onRoleDenied }: {
  children: ReactNode;
  onRoleDenied?: () => void;
}) {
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
        // A confirmed denial outlasts a temporary failure that arrives later.
        setAccessError((current) => temporary && current !== "denied" ? "temporary" : "denied");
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
    return <TripAccessLost />;
  }
  return (
    <AccessLostContext.Provider value={loseAccess}>
      <RoleDeniedContext.Provider value={onRoleDenied}>
        <PreviewContext.Provider value={queue}>{children}</PreviewContext.Provider>
      </RoleDeniedContext.Provider>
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
