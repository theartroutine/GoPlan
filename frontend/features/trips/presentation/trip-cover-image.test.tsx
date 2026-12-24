import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { TripCoverImage } from "./trip-cover-image";

// Next.js turns this import into a hashed /_next/static file. Vitest does not.
vi.mock("@/public/images/trip-cover-default.jpg", () => ({
  default: { src: "/_next/static/media/trip-cover-default.hash.jpg", width: 4554, height: 3039 },
}));

const ORIGINAL = "/images/trip-cover-default.jpg";
const CUSTOM = "/media/trip-covers/beach.webp";

const cover = (coverUrl: string | null) => (
  <TripCoverImage coverUrl={coverUrl} alt="Cover" fill sizes="96px" />
);
const image = () => screen.getByRole<HTMLImageElement>("img", { name: "Cover" });

function expectOptimizedDefault() {
  const candidates = image().getAttribute("srcset")!.split(", ");
  expect(candidates.length).toBeGreaterThan(1);
  for (const candidate of candidates) {
    expect(candidate).toMatch(/^\/_next\/image\?url=%2F_next%2Fstatic%2Fmedia%2Ftrip-cover-default\.hash\.jpg&w=\d+&q=75 \d+w$/);
  }
  expect(image()).toHaveAttribute("sizes", "96px");
}

function expectDirect(url: string) {
  expect(new URL(image().src).pathname).toBe(url);
  expect(image()).not.toHaveAttribute("srcset");
}

describe("TripCoverImage", () => {
  it.each([null, "", "https://example.com/cover.jpg", "/media/avatars/a.webp"])(
    "offers resized default artwork for %j", (url) => {
      render(cover(url));
      expectOptimizedDefault();
    });

  it("loads an uploaded cover directly, outside the public image cache", () => {
    render(cover(CUSTOM));
    expectDirect(CUSTOM);
  });

  it("falls back from a broken cover to the default, then to the original file", () => {
    render(cover(CUSTOM));
    fireEvent.error(image());
    expectOptimizedDefault();
    fireEvent.error(image());
    expectDirect(ORIGINAL);
    fireEvent.error(image());
    expectDirect(ORIGINAL);
  });

  it("shows a newly uploaded cover after earlier sources failed", () => {
    const { rerender } = render(cover(null));
    fireEvent.error(image());
    expectDirect(ORIGINAL);
    rerender(cover(CUSTOM));
    expectDirect(CUSTOM);
  });
});
