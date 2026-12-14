import type { Metadata, Viewport } from "next";
import "./globals.css";

import { Providers } from "@/app/providers";

export const viewport: Viewport = { viewportFit: "cover" };

export const metadata: Metadata = {
  title: "GoPlan",
  description: "Plan group trips, organize itineraries and share expenses with friends.",
  icons: { apple: "/apple-touch-icon.png" },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Apply the saved browser preference before the first paint. */}
        <script dangerouslySetInnerHTML={{ __html: `
          try {
            if (localStorage.getItem("goplan:dark-mode:v1") === "true") document.documentElement.classList.add("dark");
          } catch {}
        ` }} />
      </head>
      <body className="antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
