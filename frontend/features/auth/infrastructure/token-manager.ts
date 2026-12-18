let accessToken: string | null = null;
let sessionVersion = 0;

export const tokenManager = {
  get(): string | null {
    return accessToken;
  },
  version(): number {
    return sessionVersion;
  },
  set(token: string): void {
    accessToken = token;
    sessionVersion += 1;
  },
  refresh(token: string, expectedVersion: number): boolean {
    if (expectedVersion !== sessionVersion) return false;
    accessToken = token;
    return true;
  },
  clear(): void {
    accessToken = null;
    sessionVersion += 1;
  },
};
