import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "GoPlan",
    short_name: "GoPlan",
    description: "Plan group trips, organize itineraries and share expenses with friends.",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    theme_color: "#0a0a0a",
    background_color: "#ffffff",
    icons: [
      { src: "/goplan-192.png", sizes: "192x192", type: "image/png" },
      { src: "/goplan-512.png", sizes: "512x512", type: "image/png" },
      { src: "/goplan-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
