import { Check, ChevronDown, Clock3, UserRound, UsersRound } from "lucide-react";
import { DropdownMenu as Menu } from "radix-ui";
import { memo } from "react";

import type { TimelineActivityTimeMode, TripMemberItem } from "@/features/trips/domain/types";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";

const modes = [
  ["AT_TIME", "At time"],
  ["TIME_RANGE", "Time range"],
  ["ALL_DAY", "All day"],
  ["FLEXIBLE", "Flexible"],
] as const;

export function ActivitySchedule({ value, onChange, disabled }: {
  value: TimelineActivityTimeMode;
  onChange: (value: TimelineActivityTimeMode) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="min-w-0" disabled={disabled}>
      <legend className="mb-1.5 text-sm leading-snug font-medium">Schedule *</legend>
      <div className="grid grid-cols-[1fr_1.4fr_1fr_1fr] rounded-lg bg-muted">
        {modes.map(([mode, label]) => (
          <label key={mode} className="relative flex min-w-0 cursor-pointer">
            <input
              className="peer sr-only"
              type="radio"
              name="activity-schedule"
              value={mode}
              checked={value === mode}
              onChange={() => onChange(mode)}
            />
            <span className="m-0.5 flex min-h-10 flex-1 items-center justify-center rounded-md border border-transparent px-1 text-center text-[0.8125rem] font-medium text-muted-foreground hover:text-foreground peer-checked:bg-card peer-checked:text-foreground peer-checked:shadow-sm peer-focus-visible:border-foreground peer-disabled:opacity-50">
              {label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// A numeric phone keyboard need not offer a colon. Keep partial input intact.
export function normalizeActivityTime(value: string) {
  const match = /^(\d{1,2}):?(\d{2})$/.exec(value.trim());
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null;
  return `${match[1].padStart(2, "0")}:${match[2]}`;
}

export function ActivityTimeField({ id, label, value, onChange, disabled, error }: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  error?: string;
}) {
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input
          id={id}
          inputMode="numeric"
          autoComplete="off"
          placeholder="HH:mm"
          className="pr-8 tabular-nums"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={() => {
            const time = normalizeActivityTime(value);
            if (time && time !== value) onChange(time);
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          disabled={disabled}
          required
        />
        <Clock3 aria-hidden className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      </div>
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

export function ActivityAssigneePicker({ members, value, onChange, disabled }: {
  members: TripMemberItem[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const choices = [
    { id: "NONE", label: "Unassigned" },
    { id: "EVERYONE", label: "Everyone" },
    ...members.map(({ user }) => ({ id: `USER:${user.id}`, label: user.display_name })),
  ];
  const selected = choices.find((choice) => choice.id === value);
  const Icon = value === "EVERYONE" ? UsersRound : UserRound;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        id="activity-assignee"
        aria-describedby="activity-assignee-value"
        disabled={disabled}
        className="flex h-11 w-full min-w-0 items-center gap-2 rounded-lg border border-foreground/40 bg-card px-3 text-sm hover:border-foreground/70 focus-visible:border-foreground focus-visible:outline-none! disabled:opacity-50 aria-expanded:border-foreground"
      >
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span id="activity-assignee-value" className="min-w-0 truncate">{selected?.label ?? "Unavailable"}</span>
        <ChevronDown aria-hidden className="ml-auto size-4 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        data-activity-assignee
        aria-label="Assignee"
        collisionPadding={12}
        className="max-h-[min(18rem,var(--radix-dropdown-menu-content-available-height))] w-[max(14rem,var(--radix-dropdown-menu-trigger-width))] max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-xl bg-card p-1.5"
      >
        <Menu.Group>
          {choices.map(({ id, label }) => (
            <AssigneeOption key={id} id={id} label={label} checked={value === id} onChange={onChange} />
          ))}
        </Menu.Group>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Radix RadioGroup broadcasts each change to every row during the exit animation.
// Keep Radix item interactions and pass each row just its own checked state.
const AssigneeOption = memo(function AssigneeOption({ id, label, checked, onChange }: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Menu.Item
      role="menuitemradio"
      aria-checked={checked}
      data-state={checked ? "checked" : "unchecked"}
      onSelect={() => onChange(id)}
      className="flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm wrap-anywhere outline-none select-none data-highlighted:bg-muted"
    >
      {label}
      {checked && <span data-state="checked"><Check aria-hidden className="size-4" /></span>}
    </Menu.Item>
  );
});
