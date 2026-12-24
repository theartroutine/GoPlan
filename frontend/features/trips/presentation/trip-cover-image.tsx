/// <reference types="next/image-types/global" />
"use client";

import { useState } from "react";
import Image, { type ImageProps } from "next/image";

import {
  DEFAULT_TRIP_COVER_URL,
  getTripCoverUrl,
} from "@/features/trips/domain/get-trip-cover-url";
// The image optimizer reads local files without cookies, so proxy.ts redirects
// its request for the /images URL. The imported file is served by /_next/static.
import defaultCover from "@/public/images/trip-cover-default.jpg";

type Props = Omit<ImageProps, "src" | "sizes" | "unoptimized" | "onError"> & {
  coverUrl: string | null | undefined;
  /** Width the 3:2 default artwork needs to cover its box, which can exceed the box. */
  sizes: string;
};

export function TripCoverImage({ coverUrl, alt, ...rest }: Props) {
  const target = getTripCoverUrl(coverUrl);
  const [failures, setFailures] = useState(0);
  // Start over when the coverUrl prop changes (e.g. right after an upload), so
  // the preview shows the new cover even if the previous one failed.
  const [prevTarget, setPrevTarget] = useState(target);
  if (target !== prevTarget) {
    setPrevTarget(target);
    setFailures(0);
  }

  // Uploaded covers load directly and never enter the optimizer's public cache.
  const sources = [
    ...(target === DEFAULT_TRIP_COVER_URL ? [] : [{ src: target, unoptimized: true }]),
    { src: defaultCover, unoptimized: false },
    { src: DEFAULT_TRIP_COVER_URL, unoptimized: true },
  ];

  return (
    <Image
      {...rest}
      {...sources[failures]}
      alt={alt}
      onError={() => {
        if (failures < sources.length - 1) setFailures(failures + 1);
      }}
    />
  );
}
