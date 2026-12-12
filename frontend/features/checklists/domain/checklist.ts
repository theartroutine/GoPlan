export type TaskDetails = { title: string; assignee_id: string | null };
export type Task = TaskDetails & {
  id: string;
  version: number;
  completed_at: string | null;
};

export type Checklist = {
  membership_id: string;
  writable: boolean;
  can_manage: boolean;
  members: { id: string; name: string; tag: string | null }[];
  tasks: Task[];
};

export type TaskChange =
  | { kind: "create"; details: TaskDetails; requestId: string }
  | { kind: "edit"; task: Task; details: TaskDetails }
  | { kind: "complete"; task: Task; done: boolean }
  | { kind: "delete"; task: Task };

export function canComplete(list: Checklist, task: Task) {
  return list.writable && (list.can_manage || task.assignee_id === list.membership_id);
}

export function taskOwnerLabels(members: Checklist["members"]) {
  const counts = new Map<string, number>();
  for (const { name } of members) counts.set(name, (counts.get(name) ?? 0) + 1);
  return new Map(members.map(({ id, name, tag }) => [
    id, tag && counts.get(name) !== 1 ? `${name} (${tag})` : name,
  ]));
}
