import { useId, useState } from "react";
import { CalendarDays, Check, ChevronDown, FileImage, FileText, LockKeyhole, UsersRound } from "lucide-react";
import { DropdownMenu as Menu } from "radix-ui";
import { formatDateOnly } from "@/features/trips/domain/date-only";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import type { Vault } from "./api";
import { DOCUMENT_TYPES, MAX_DOCUMENT_BYTES } from "./limits";

export const dialogStyle = "grid-cols-[minmax(0,1fr)] gap-5 rounded-[14px] border-0 bg-card p-5 text-sm motion-reduce:animate-none sm:max-w-md sm:p-6 [&>button.absolute]:top-2.5 [&>button.absolute]:right-2.5 [&>button.absolute]:size-11";

export function FileIcon({ pdf }: { pdf: boolean }) {
  const Icon = pdf ? FileText : FileImage;
  return (
    <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
      <Icon aria-hidden className="size-5" />
    </span>
  );
}

export function ActivityPicker({ activities, value, change, linking = false, disabled }: {
  activities: Vault["activities"];
  value: string;
  change: (id: string) => void;
  linking?: boolean;
  disabled?: boolean;
}) {
  const selected = activities.find((activity) => activity.id === value);
  const name = linking ? "Link to activity" : "Filter by activity";
  const empty = linking ? "No activity" : "All activities";
  const label = selected ? selected.title : value ? "Activity removed" : empty;
  const items = [{ id: "", title: empty, date: "" }, ...activities];
  return (
    <Menu.Root>
      <Menu.Trigger type="button" aria-label={name} aria-describedby={linking ? "upload-selection" : "filter-selection"}
        className={cn("flex min-h-11 min-w-0 items-center gap-2 rounded-lg border border-foreground/30 bg-card px-3 text-sm font-medium hover:border-foreground/60 focus-visible:border-foreground focus-visible:outline-none! disabled:opacity-60",
          linking ? "w-full" : "w-full @lg/tool:w-auto @lg/tool:max-w-[45%]")}
        disabled={disabled}>
        <CalendarDays aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span id={linking ? "upload-selection" : "filter-selection"} className={linking ? "py-2 text-left wrap-anywhere" : "truncate"}>
          {selected && formatDateOnly(selected.date, { month: "short", day: "numeric" }) + " · "}{label}
        </span>
        <ChevronDown aria-hidden className="ml-auto size-4 shrink-0" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content align={linking ? "start" : "end"} sideOffset={4} collisionPadding={12} aria-label={name}
          className="z-50 max-h-[min(22rem,var(--radix-dropdown-menu-content-available-height))] w-[max(18rem,var(--radix-dropdown-menu-trigger-width))] max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl border bg-popover p-1 text-sm text-popover-foreground shadow-md">
          <Menu.RadioGroup value={value} onValueChange={change}>
            {items.map((item) => (
              <Menu.RadioItem value={item.id} key={item.id} textValue={item.title}
                className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-3 py-2 outline-none select-none data-[highlighted]:bg-muted">
                {item.date && <time className="shrink-0 text-muted-foreground" dateTime={item.date}>
                  {formatDateOnly(item.date, { month: "short", day: "numeric" })}
                </time>}
                <span className="min-w-0 wrap-anywhere">{item.title}</span>
                <Menu.ItemIndicator className="ml-auto"><Check aria-hidden className="size-4" /></Menu.ItemIndicator>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

const visibility = [
  { shared: false, label: "Only you", hint: "Private until you share it.", Icon: LockKeyhole },
  { shared: true, label: "Share with trip", hint: "All current and future members.", Icon: UsersRound },
] as const;

// Each file starts private. The caller remounts this dialog for every chosen
// file, so a share choice never carries over to another file or attempt.
export function UploadDialog({ file, activities, activity, change, replace, upload, cancel, busy, error }: {
  file: File;
  activities: Vault["activities"];
  activity: string;
  change: (id: string) => void;
  replace: () => void;
  upload: (shared: boolean) => void;
  cancel: () => void;
  busy: boolean;
  error: string;
}) {
  const [shared, setShared] = useState(false);
  const id = useId();
  const missing = !!activity && !activities.some((entry) => entry.id === activity);
  const invalid = file.size > MAX_DOCUMENT_BYTES || !file.size || !DOCUMENT_TYPES.includes(file.type);
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) cancel(); }}>
      <DialogContent className={dialogStyle} showCloseButton={!busy}>
        <DialogHeader className="pr-8 text-left">
          <DialogTitle>Upload file</DialogTitle>
          <DialogDescription>Choose who can see it before you upload.</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-3">
          <FileIcon pdf={file.type === "application/pdf"} />
          <span className="min-w-0 font-medium wrap-anywhere">{file.name}</span>
          <Button className="ml-auto h-11" variant="ghost" disabled={busy} onClick={replace}>Change</Button>
        </div>
        <fieldset className="grid min-w-0 gap-2" disabled={busy}>
          <legend className="mb-2 font-medium">Who can see it</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {visibility.map(({ shared: value, label, hint, Icon }) => (
              <label key={label} className="cursor-pointer has-disabled:cursor-default has-disabled:opacity-60">
                <input type="radio" name={id} className="peer sr-only" checked={shared === value}
                  onChange={() => setShared(value)} aria-describedby={value ? id + "-notice" : undefined} />
                <span className="flex min-h-11 items-start gap-2 rounded-lg border border-foreground/30 bg-card px-3 py-2.5 peer-checked:border-foreground peer-checked:bg-muted peer-focus-visible:ring-2 peer-focus-visible:ring-ring">
                  <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <span className="grid gap-0.5">
                    <span className="font-medium">{label}</span>
                    <span className="text-[0.8125rem] text-muted-foreground">{hint}</span>
                  </span>
                </span>
              </label>
            ))}
          </div>
          {shared && <p id={id + "-notice"} className="rounded-lg bg-muted px-3 py-2.5">
            Everyone active on this trip, including people who join later, can read and download this original
            and its name. Stopping sharing later cannot recall copies already downloaded.
          </p>}
        </fieldset>
        {(activities.length > 0 || missing) && (
          <div className="grid min-w-0 gap-2">
            <span className="font-medium">Link to activity</span>
            <ActivityPicker activities={activities} value={activity} change={change} disabled={busy} linking />
          </div>
        )}
        {missing && <p role="alert" className="text-destructive">Activity removed. Choose another activity or select No activity.</p>}
        {(invalid || error) && <p role="alert" className="text-destructive">{invalid ? "Choose a PDF, PNG or JPEG up to 10 MiB." : error}</p>}
        <div className="flex justify-end gap-2">
          <Button className="h-11" variant="ghost" disabled={busy} onClick={cancel}>Cancel</Button>
          <Button className="h-11 rounded-lg" disabled={busy || missing || invalid} onClick={() => upload(shared)}
            aria-label={`${shared ? "Upload and share" : "Upload"} ${file.name}`}>
            {busy ? "Uploading…" : shared ? "Upload and share" : "Upload"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
