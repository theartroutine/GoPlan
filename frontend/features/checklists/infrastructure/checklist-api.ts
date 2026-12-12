import type { Checklist, TaskChange } from "@/features/checklists/domain/checklist";
import { bff } from "@/shared/http/bff-client";

export async function getChecklist(tripId: string, signal?: AbortSignal) {
  return (await bff.get<Checklist>(`/api/trips/${tripId}/checklist`, { signal })).data;
}

export async function changeChecklist(tripId: string, change: TaskChange, signal?: AbortSignal) {
  const url = `/api/trips/${tripId}/checklist`;
  if (change.kind === "create") {
    const data = { ...change.details, request_id: change.requestId };
    return (await bff.post<Checklist>(url, data, { signal })).data;
  }
  const { id, version } = change.task;
  const path = `${url}/${id}`;
  if (change.kind === "delete") {
    return (await bff.delete<Checklist>(path, { data: { version }, signal })).data;
  }
  const fields = change.kind === "edit" ? change.details : { done: change.done };
  return (await bff.patch<Checklist>(path, { ...fields, version }, { signal })).data;
}
