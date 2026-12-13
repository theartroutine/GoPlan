"use client";

import { DocumentsPanel } from "@/features/documents/trip-documents";
import { TripToolPage } from "@/features/trips/presentation/trip-tool-page";

export default function DocumentsPage() {
  return <TripToolPage panel={DocumentsPanel} />;
}
