import { Unlink } from "lucide-react";

export default function UnavailableMemory() {
  return (
    <main className="trip-shell grid min-h-dvh place-items-center bg-background px-6 text-foreground">
      <div className="max-w-sm space-y-3 text-center">
        <p className="font-semibold">GoPlan</p>
        <Unlink aria-hidden className="mx-auto size-8 text-muted-foreground" />
        <h1 className="text-xl font-semibold">Video unavailable</h1>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Check the link or ask the person who shared the video for a new one.
        </p>
      </div>
    </main>
  );
}
