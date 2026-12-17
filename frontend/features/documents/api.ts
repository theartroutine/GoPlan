import { bff } from "@/shared/http/bff-client";
import { DOCUMENT_TYPES, MAX_DOCUMENT_BYTES } from "./limits";

export type TripDocument = {
  id: string;
  name: string;
  content_type: string;
  size: number;
  shared: boolean;
  activity_id: string | null;
  is_owner: boolean;
  version: number;
};

export type Vault = {
  viewer_id: string;
  membership_id: string;
  documents: TripDocument[];
  activities: { id: string; title: string; date: string }[];
  terminal: boolean;
};

const path = (tripId: string) => `/api/trips/${encodeURIComponent(tripId)}/documents`;

export async function listDocuments(tripId: string, signal: AbortSignal) {
  return (await bff.get<Vault>(path(tripId), { signal })).data;
}

export async function uploadDocument(tripId: string, file: File, activity: string, shared: boolean, signal: AbortSignal) {
  const body = new FormData();
  body.set("file", file);
  if (activity) body.set("activity_id", activity);
  // Omitting the field keeps Django's private default. Only an explicit opt-in shares.
  if (shared) body.set("shared", "true");
  await bff.post(path(tripId), body, {
    headers: { "Content-Type": "multipart/form-data" }, timeout: 120_000, signal,
  });
}

export async function changeDocument(tripId: string, item: TripDocument, action: "remove" | "toggle", signal: AbortSignal) {
  const url = `${path(tripId)}/${item.id}`;
  const data = { expected_version: item.version };
  if (action === "remove") await bff.delete(url, { data, signal });
  else await bff.patch(url, { ...data, shared: !item.shared }, { signal });
}

export async function original(tripId: string, item: TripDocument, signal: AbortSignal) {
  const { data } = await bff.get<Blob>(`${path(tripId)}/${item.id}/original`, {
    responseType: "blob", timeout: 120_000, signal,
  });
  if (data.type !== item.content_type || !DOCUMENT_TYPES.includes(data.type) ||
      data.size !== item.size || data.size > MAX_DOCUMENT_BYTES) {
    throw new Error("Incomplete document.");
  }
  return data;
}
