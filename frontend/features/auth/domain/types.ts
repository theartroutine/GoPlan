export type AuthUser = {
  id: string;
  email: string;
  first_name: string;
  last_name: string;
  display_name: string;
  identify_name: string | null;
  identify_code: string | null;
  identify_tag: string | null;
  avatar_url: string | null;
  email_verified: boolean;
  is_profile_completed: boolean;
  requires_profile_setup: boolean;
};

export type BffAuthResponse = {
  user: AuthUser;
  access_token: string;
};

export type BffRegisterResponse = {
  detail: string;
};

export type FieldErrors = Record<string, string[]>;

export type SessionRetry = {
  /** Next check in epoch milliseconds. Only an offline network wait can end early on reconnect. */
  at: number;
  /** False once only the person can start the next check. */
  automatic: boolean;
};

export type AuthState = {
  user: AuthUser | null;
  /** "waiting": the session could not be checked yet. It is neither confirmed nor over. */
  status: "idle" | "loading" | "waiting" | "authenticated" | "unauthenticated" | "pending_profile";
  /** Set only while waiting. */
  retry: SessionRetry | null;
};

export type AuthAction =
  | { type: "AUTH_LOADING" }
  | { type: "AUTH_WAITING"; retry: SessionRetry }
  | { type: "AUTH_SUCCESS"; user: AuthUser }
  | { type: "AUTH_PENDING_PROFILE"; user: AuthUser }
  | { type: "AUTH_PROFILE_COMPLETED"; user: AuthUser }
  | { type: "AUTH_LOGOUT" };
