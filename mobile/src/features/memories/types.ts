export type MemorySourceMode = 'manual' | 'auto';

export interface MemoryMusic {
  key: string;
  title: string;
  artist: string;
  license: string;
  license_url: string;
  source_url: string;
}

export interface MemoryShare {
  enabled: boolean;
  url: string | null;
}

export interface TripMemory {
  id: string;
  trip_id: string;
  title: string;
  status: string;
  source_mode: MemorySourceMode;
  source_photo_count: number;
  music: MemoryMusic;
  duration_seconds: number | null;
  created_by: { id: string | null; display_name: string };
  can_manage: boolean;
  can_download: boolean;
  share: MemoryShare;
  render_error: { code: string; message: string } | null;
  created_at: string;
  updated_at: string;
}

export interface MemoryPhotoLimits {
  min: number;
  max: number;
  auto_pick: number;
}

export interface CreateMemoryInput {
  title: string;
  source_mode: MemorySourceMode;
  photo_ids: string[];
}
