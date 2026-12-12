"use client";

import { useRef, type ReactNode } from "react";
import { ChevronDown, MapPin } from "lucide-react";

import { TripCoverImage } from "@/features/trips/presentation/trip-cover-image";
import { TripStatusBadge } from "@/features/trips/presentation/trip-status-badge";
import type { TripStatus } from "@/features/trips/domain/types";
import { useMainScroll } from "@/shared/hooks/use-main-scroll";

type Props = {
  tripName: string;
  destination: string;
  coverImageUrl: string | null | undefined;
  status: TripStatus;
};

function AnimatedBackdrop({ children }: { children: ReactNode }) {
  const layerRef = useRef<HTMLDivElement>(null);
  const scrollY = useMainScroll(layerRef);

  // The 30% overscan is 18.75% of the 160%-tall layer, even after a resize.
  return (
    <>
      <div
        ref={layerRef}
        className="absolute inset-x-0 top-[-30%] h-[160%]"
        style={{ transform: `translate3d(0, min(${scrollY * 0.3}px, 18.75%), 0)` }}
      >
        <div className="relative h-full w-full animate-ken-burns">{children}</div>
      </div>

      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(circle at 70% 30%, rgba(255,220,180,0.18), transparent 50%)",
        }}
      />

      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2"
        style={{
          background:
            "linear-gradient(180deg, transparent 0%, rgba(0,0,0,0.45) 75%, rgba(0,0,0,0.65) 100%)",
        }}
      />

      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 animate-particle-drift"
        style={{
          backgroundImage: [
            "radial-gradient(2px 2px at 20% 30%, rgba(255,255,255,0.6) 50%, transparent 51%)",
            "radial-gradient(1.5px 1.5px at 80% 20%, rgba(255,255,255,0.5) 50%, transparent 51%)",
            "radial-gradient(2px 2px at 60% 70%, rgba(255,255,255,0.4) 50%, transparent 51%)",
            "radial-gradient(1px 1px at 40% 80%, rgba(255,255,255,0.5) 50%, transparent 51%)",
            "radial-gradient(1.5px 1.5px at 90% 50%, rgba(255,255,255,0.4) 50%, transparent 51%)",
            "radial-gradient(1px 1px at 15% 60%, rgba(255,255,255,0.4) 50%, transparent 51%)",
            "radial-gradient(1.5px 1.5px at 50% 15%, rgba(255,255,255,0.4) 50%, transparent 51%)",
          ].join(", "),
        }}
      />

      <div
        aria-hidden="true"
        className="absolute inset-x-0 bottom-3 z-10 flex justify-center"
      >
        <ChevronDown className="size-5 text-white/70 animate-scroll-cue" />
      </div>
    </>
  );
}

export function OverviewHero({
  tripName,
  destination,
  coverImageUrl,
  status,
}: Props) {
  const compact = status === "ONGOING";
  const cover = (
    <TripCoverImage
      coverUrl={coverImageUrl}
      alt={`${tripName} cover`}
      fill
      loading="eager"
      fetchPriority="high"
      className="object-cover"
      unoptimized
    />
  );

  return (
    <section
      className={compact
        ? "relative flex min-h-[clamp(10rem,23svh,14rem)] flex-col items-start justify-between gap-4 overflow-hidden bg-black px-5 pt-4 pb-5 sm:min-h-[clamp(11rem,26svh,14rem)] sm:px-7 sm:pt-5 sm:pb-6"
        : "relative h-[60vh] w-full overflow-hidden sm:h-[68vh] lg:h-[72vh]"}
    >
      {compact ? (
        <>
          {cover}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-linear-to-b from-black/20 via-black/55 via-40% to-black/75"
          />
        </>
      ) : (
        <AnimatedBackdrop>{cover}</AnimatedBackdrop>
      )}

      <div className={compact ? "relative" : "absolute left-4 top-4 z-10 sm:left-6 sm:top-6"}>
        <TripStatusBadge status={status} variant="hero" className={compact ? "bg-black/60" : undefined} />
      </div>

      <div className={compact ? "relative w-full" : "absolute inset-x-0 bottom-12 z-10 px-5 sm:bottom-14 sm:px-7"}>
        <h1
          className="line-clamp-2 wrap-anywhere text-2xl font-bold leading-tight text-white sm:text-3xl lg:text-4xl"
          style={{ textShadow: "0 2px 12px rgba(0,0,0,0.5)" }}
        >
          {tripName}
        </h1>
        {(!compact || destination?.trim()) && (
          <p
            className="mt-1.5 flex items-center gap-1.5 text-sm text-white/85"
            style={{ textShadow: "0 1px 6px rgba(0,0,0,0.4)" }}
          >
            <MapPin aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="truncate">{destination}</span>
          </p>
        )}
      </div>
    </section>
  );
}
