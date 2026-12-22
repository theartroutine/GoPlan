"use client";

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

import type { WsConnectionStatus } from "@/features/realtime/domain/types";
import { useAuth } from "@/features/auth/application/auth-context";
import { wsManager } from "@/features/realtime/infrastructure/ws-manager";

type WebSocketContextValue = {
  status: WsConnectionStatus;
};

const WebSocketContext = createContext<WebSocketContextValue | null>(null);
const WS_SIGN_OUT_DEBOUNCE_MS = 500;

export function WebSocketProvider({ children }: { children: ReactNode }) {
  const { status: authStatus, user } = useAuth();
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>("disconnected");

  useEffect(() => {
    const unsubscribe = wsManager.onStatusChange(setWsStatus);

    return () => {
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (authStatus === "authenticated") {
      // Trip entry waits for this socket. Defer only past React's Strict Mode
      // replay, because every connection spends a one-use, throttled ticket.
      let current = true;
      queueMicrotask(() => {
        if (current) wsManager.connect();
      });
      return () => {
        current = false;
      };
    }

    const signOutTimer = setTimeout(() => wsManager.disconnect(), WS_SIGN_OUT_DEBOUNCE_MS);
    return () => {
      clearTimeout(signOutTimer);
    };
  }, [authStatus, user?.id]);

  useEffect(() => {
    return () => {
      wsManager.disconnect();
    };
  }, [user?.id]);

  return (
    <WebSocketContext.Provider value={{ status: wsStatus }}>
      {children}
    </WebSocketContext.Provider>
  );
}

export function useWebSocket(): WebSocketContextValue {
  const ctx = useContext(WebSocketContext);
  if (!ctx) {
    throw new Error("useWebSocket must be used within WebSocketProvider");
  }
  return ctx;
}
