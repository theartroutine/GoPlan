import { NextResponse, type NextRequest } from "next/server";

const AUTH_PAGES = ["/login", "/register", "/verify-email", "/setup-profile", "/forgot-password", "/reset-password"];
const PUBLIC_PAGES = ["/share/memories/"];
const PUBLIC_ASSETS = new Set([
  "/fonts/be-vietnam-pro-latin-400-normal.woff2",
  "/fonts/be-vietnam-pro-latin-500-normal.woff2",
  "/fonts/be-vietnam-pro-latin-600-normal.woff2",
  "/fonts/be-vietnam-pro-vietnamese-400-normal.woff2",
  "/fonts/be-vietnam-pro-vietnamese-500-normal.woff2",
  "/fonts/be-vietnam-pro-vietnamese-600-normal.woff2",

  "/manifest.webmanifest",
  "/sw.js",
  "/offline.html",
  "/offline-reader.js",
  "/offline-store.js",
  "/offline-documents.js",
  "/offline-document-store.js",
  "/favicon.ico",
  "/apple-touch-icon.png",
  "/goplan-192.png",
  "/goplan-512.png",
  "/goplan-maskable.png",
  "/push-worker.js",
]);

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (PUBLIC_ASSETS.has(pathname)) return NextResponse.next();

  const hasRefreshToken = request.cookies.has("refresh_token");
  const isAuthPage = AUTH_PAGES.includes(pathname);
  const isPublicPage = pathname === "/join" || PUBLIC_PAGES.some((path) => pathname.startsWith(path));

  // Not logged in -> redirect to login for protected pages
  if (!isAuthPage && !isPublicPage && !hasRefreshToken) {
    return NextResponse.redirect(new URL("/login", request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|sitemap.xml|robots.txt).*)",
  ],
};
