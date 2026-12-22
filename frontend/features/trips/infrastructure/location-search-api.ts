import axios from "axios";

import { extractApiErrorDetail } from "@/shared/http/api-errors";
import { bff } from "@/shared/http/bff-client";

export type LocationSuggestion = {
  provider: "here";
  provider_id: string;
  title: string;
  subtitle: string;
};

export type ResolvedDestination = {
  destination: string;
  destination_provider: "here";
  destination_provider_id: string;
  destination_lat: number | null;
  destination_lng: number | null;
  destination_country_code: string;
};

type SuggestResponse = { suggestions: LocationSuggestion[] };

export class LocationSearchError extends Error {
  readonly status?: number;

  constructor(message: string, options: { status?: number } = {}) {
    super(message);
    this.name = "LocationSearchError";
    this.status = options.status;
  }
}

/** A canceled request is not a failure, so it keeps its own error type. */
function toLocationSearchError(error: unknown, fallback: string): unknown {
  if (axios.isCancel(error)) return error;

  if (axios.isAxiosError(error)) {
    return new LocationSearchError(
      extractApiErrorDetail(error.response?.data) ?? fallback,
      { status: error.response?.status },
    );
  }

  if (error instanceof Error && error.message.length > 0) {
    return new LocationSearchError(error.message);
  }

  return new LocationSearchError(fallback);
}

export async function bffSuggestLocations(
  query: string,
  signal?: AbortSignal,
): Promise<LocationSuggestion[]> {
  try {
    const res = await bff.get<SuggestResponse>("/api/location-search/suggest", {
      params: { q: query },
      signal,
    });
    const data = res.data;
    return data.suggestions ?? [];
  } catch (error) {
    throw toLocationSearchError(error, "Location search is unavailable.");
  }
}

export async function bffLookupLocation(
  providerId: string,
  signal?: AbortSignal,
): Promise<ResolvedDestination> {
  try {
    const res = await bff.get<ResolvedDestination>("/api/location-search/lookup", {
      params: { id: providerId },
      signal,
    });
    return res.data;
  } catch (error) {
    throw toLocationSearchError(error, "Location details are unavailable.");
  }
}
