export type TripMemoryStatus = "queued" | "rendering" | "ready" | "failed";

export type TripMemorySourceMode = "manual" | "auto";

export type TripMemoryUser = {
  id: string | null;
  display_name: string;
};

export type MemoryMusicSummary = {
  key: string;
  title: string;
  artist: string;
  // Present for CC-BY tracks; we must show this credit to listeners.
  license?: string;
  license_url?: string;
  source_url?: string;
};

export type TripMemoryShare = {
  enabled: boolean;
  url: string | null;
};

export type TripMemoryRenderError = {
  code: string;
  message: string;
};

export type TripMemoryVideo = {
  id: string;
  trip_id: string;
  title: string;
  status: TripMemoryStatus;
  source_mode: TripMemorySourceMode;
  source_photo_count: number;
  music: MemoryMusicSummary;
  duration_seconds: number | null;
  created_by: TripMemoryUser;
  /** Creator or captain. Stays true on cancelled trips so a public link can be disabled. */
  can_manage: boolean;
  /** `can_manage` on a trip that is not cancelled. */
  can_rename: boolean;
  /** `can_rename` and the render failed. */
  can_retry: boolean;
  /** `can_rename` and the render finished (ready or failed). */
  can_delete: boolean;
  /** `can_rename` and the video is ready. */
  can_enable_share: boolean;
  can_download: boolean;
  share: TripMemoryShare;
  render_error: TripMemoryRenderError | null;
  created_at: string;
  updated_at: string;
};

/** BFF list shape: `next` and `previous` are bare cursors, never URLs. */
export type TripMemoryListResponse = {
  next: string | null;
  previous: string | null;
  results: TripMemoryVideo[];
};

export type TripMemoryStatusResponse = {
  results: TripMemoryVideo[];
};

export type TripMemoryPage = {
  nextCursor: string | null;
  previousCursor: string | null;
  results: TripMemoryVideo[];
};

export type MemoryPhotoLimits = {
  min: number;
  max: number;
  auto_pick: number;
};

export type TripMemoryCreateOptionsResponse = {
  photo_limits: MemoryPhotoLimits;
};

export type CreateTripMemoryPayload = {
  title?: string;
  source_mode: TripMemorySourceMode;
  photo_ids?: string[];
};

export type UpdateTripMemoryPayload = {
  title: string;
};

export type TripMemoryResponse = {
  memory: TripMemoryVideo;
};

export type TripMemoryShareResponse = {
  share: TripMemoryShare;
};
