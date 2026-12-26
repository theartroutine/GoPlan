"use client";

import { memo, useCallback, useRef, useState } from "react";
import Image from "next/image";
import { ChevronDown, Download, Eye, Files, LockKeyhole, Plus, Search, Share2, Trash2, UsersRound, X } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { Input } from "@/shared/ui/input";
import { uploadDocument, type TripDocument, type Vault } from "./api";
import { ActivityPicker, dialogStyle, FileIcon, UploadDialog } from "./document-fields";
import { DOCUMENT_TYPES } from "./limits";
import { OfflineControls, useOfflineCopies } from "./offline-controls";
import { useDocuments } from "./use-documents";

type Change = "remove" | "toggle";

function OwnerActions({ item, closed, disabled, change }: {
  item: TripDocument;
  closed: boolean;
  disabled: boolean;
  change: (action: Change) => void;
}) {
  const [confirm, setConfirm] = useState<Change | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const canToggle = !closed || item.shared;
  const remove = confirm === "remove";
  const title = remove ? "Remove document?" : item.shared ? "Stop sharing?" : "Share with trip?";
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label={`Manage ${item.name}`} ref={trigger} disabled={disabled}
            className="ml-auto inline-flex min-h-11 items-center gap-1 rounded-lg px-1 font-medium hover:bg-muted disabled:opacity-50 @3xl/tool:col-start-3 @3xl/tool:justify-self-end">
            Manage<ChevronDown aria-hidden className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="rounded-xl motion-reduce:animate-none" onCloseAutoFocus={(event) => {
          if (confirm) event.preventDefault();
        }}>
          {canToggle && <DropdownMenuItem className="min-h-11 px-3" onSelect={() => setConfirm("toggle")}>
            <Share2 aria-hidden />{item.shared ? "Stop sharing" : "Share"}
          </DropdownMenuItem>}
          <DropdownMenuItem className="min-h-11 px-3 text-destructive" onSelect={() => setConfirm("remove")}>
            <Trash2 aria-hidden />Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={!!confirm && (remove || canToggle)} onOpenChange={(next) => { if (!next) setConfirm(null); }}>
        <DialogContent className={dialogStyle} onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
        }}>
          <DialogHeader className="pr-8 text-left">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription className="wrap-anywhere">{item.name}</DialogDescription>
          </DialogHeader>
          <p>{remove ? "Permanently remove this original for everyone?" :
            item.shared ? "Members keep any copies they already downloaded." :
              "Allow all current and future active members to read and download this original, including its metadata?"}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" className="h-11" onClick={() => setConfirm(null)}>Cancel</Button>
            <Button variant={remove ? "destructive" : "default"} className="h-11 rounded-lg" disabled={disabled} onClick={() => {
              if (confirm) change(confirm);
              setConfirm(null);
            }}>{remove ? "Remove permanently" : item.shared ? "Make private" : "Share with trip"}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function matchesName(name: string, query: string) {
  return name.normalize().toLowerCase().includes(query.trim().normalize().toLowerCase());
}

type Documents = ReturnType<typeof useDocuments>;

const DocumentRow = memo(function DocumentRow({ tripId, data, item, copies, closed, disabled, open, change }: {
  tripId: string;
  data: Vault;
  item: TripDocument;
  copies: ReturnType<typeof useOfflineCopies>;
  closed: boolean;
  disabled: boolean;
  open: Documents["open"];
  change: Documents["change"];
}) {
  const linked = data.activities.find((entry) => entry.id === item.activity_id);
  const pdf = item.content_type === "application/pdf";
  const Privacy = item.shared ? UsersRound : LockKeyhole;
  return (
    <article aria-label={item.name}
      className="flex min-w-0 flex-col gap-x-4 gap-y-1 py-4 @3xl/tool:flex-row @3xl/tool:items-center">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <FileIcon pdf={pdf} />
        <div className="min-w-0 space-y-1">
          <h2 className="text-[0.9375rem] leading-snug font-semibold wrap-anywhere">{item.name}</h2>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5"><Privacy aria-hidden className="size-3.5" />
              {item.shared ? item.is_owner ? "Shared by you" : "Shared with trip" : "Only you"}
            </span>
            <span className="tabular-nums">{Math.ceil(item.size / 1024)} KiB</span>
            {linked && <span className="min-w-0 wrap-anywhere">{linked.title}</span>}
          </div>
        </div>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2 @3xl/tool:grid @3xl/tool:grid-cols-[9.5rem_10rem_6rem] @3xl/tool:justify-items-start">
        <Button variant="outline" className="h-11 rounded-lg shadow-none has-[>svg]:px-2 @lg/tool:has-[>svg]:px-3"
          disabled={disabled} title={pdf ? "Download to view in a trusted reader." : undefined}
          onClick={() => void open(item, pdf)}>
          {pdf ? <><Download className="hidden @lg/tool:block" aria-hidden />Download PDF</> : <><Eye aria-hidden />Preview</>}
        </Button>
        {!closed && <OfflineControls trip={tripId} vault={data} item={item} disabled={disabled}
          copy={copies.find((copy) => copy.id === item.id && copy.version === item.version)} />}
        {item.is_owner && <OwnerActions key={item.version} item={item} closed={closed} disabled={disabled}
          change={(action) => void change(item, action)} />}
      </div>
    </article>
  );
});

const ActivityFilter = memo(ActivityPicker);

export function DocumentsPanel({ tripId, terminal = false }: { tripId: string; terminal?: boolean }) {
  const vault = useDocuments(tripId);
  return <DocumentBrowser tripId={tripId} terminal={terminal} vault={vault} />;
}

// Keep local search updates below the hook so rows receive stable handlers until the vault changes.
function DocumentBrowser({ tripId, terminal, vault }: { tripId: string; terminal: boolean; vault: Documents }) {
  const { data, busy, error, preview, hide, write, open } = vault;
  const copies = useOfflineCopies(tripId, data);
  const [filter, setFilter] = useState("");
  const changeFilter = useCallback((value: string) => {
    hide();
    setFilter(value);
  }, [hide]);
  const [query, setQuery] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [activity, setActivity] = useState("");
  const [pick, setPick] = useState(0);
  const closed = terminal || !!data?.terminal;
  const filtered = data?.activities.some((entry) => entry.id === filter) ? filter : "";
  const visible = data?.documents.filter((doc) => (!filtered || doc.activity_id === filtered) && matchesName(doc.name, query));
  const uploading = !!file && !!data && !closed;
  const image = preview && visible?.find((doc) => doc.id === preview.id);

  function upload(shared: boolean) {
    if (!file) return;
    void write(async (signal) => {
      try {
        await uploadDocument(tripId, file, activity, shared, signal);
      } catch (err) {
        // A retry is a new attempt, so remount the dialog at its private default.
        setPick((count) => count + 1);
        throw err;
      }
      if (signal.aborted) return;
      setFile(null);
      setActivity("");
      if (activity !== filtered) setFilter("");
      if (!matchesName(file.name, query)) setQuery("");
    });
  }

  return (
    <div className="min-w-0 space-y-4 text-sm">
      <header className="flex min-h-11 flex-wrap items-center justify-between gap-2">
        <h1 className="trip-page-title">Documents</h1>
        {data && !closed && (
          <Button className="min-h-11 rounded-lg px-3 shadow-none" onClick={() => picker.current?.click()} disabled={!!busy}>
            <Plus aria-hidden />Add file
          </Button>
        )}
      </header>
      {busy && <p role="status" className={data ? "sr-only" : "text-muted-foreground"}>
        {busy === "loading" ? "Checking access..." : busy === "saving" ? "Saving..." : "Opening..."}
      </p>}
      {!uploading && !image && error && <p className="text-destructive" role="alert">{error}</p>}
      {!busy && !data && <Button variant="outline" className="min-h-11" onClick={() => void vault.refresh()}>Retry</Button>}
      {data && <>
        {!closed && <input type="file" ref={picker} hidden aria-label="Add a private file" disabled={!!busy}
          accept={DOCUMENT_TYPES.join(",")} onChange={(event) => {
            const next = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (!next) return;
            setFile(next);
            setPick((count) => count + 1);
            vault.setError("");
          }} />}
        {file && uploading && <UploadDialog key={pick} file={file} activities={data.activities} activity={activity}
          change={setActivity} replace={() => picker.current?.click()} upload={upload}
          cancel={() => { setFile(null); setActivity(""); vault.setError(""); }} busy={!!busy} error={error} />}
        {closed && <p className="text-muted-foreground">This trip has ended. You can still stop sharing or remove your files.</p>}
        {(data.documents.length > 0 || filtered || query) && (
          <div className="flex min-w-0 flex-col gap-2 @lg/tool:flex-row @lg/tool:justify-between">
            <div className="relative min-w-0 flex-1 @lg/tool:max-w-sm">
              <Search className="pointer-events-none absolute top-3.5 left-3 size-4 text-muted-foreground" aria-hidden />
              <Input aria-label="Search documents" placeholder="Search by file name" value={query}
                onChange={(event) => { hide(); setQuery(event.target.value); }}
                className="h-11 rounded-lg border-foreground/30 bg-card px-10 shadow-none focus-visible:border-foreground focus-visible:outline-none! focus-visible:ring-0" />
              {query && <button type="button" aria-label="Clear search" className="absolute top-0 right-0 grid size-11 place-items-center rounded-lg"
                onClick={() => setQuery("")}><X aria-hidden className="size-4" /></button>}
            </div>
            {data.activities.length > 0 && <ActivityFilter activities={data.activities} value={filtered} change={changeFilter} />}
          </div>
        )}
        {!visible?.length && (
          <div className="grid justify-items-center gap-2 rounded-xl bg-muted/50 px-5 py-12 text-center">
            <Files aria-hidden className="mb-1 size-7 text-muted-foreground" />
            <p role="status" className="text-base font-medium">
              {query.trim() ? "No matching files." : filtered ? "No documents for this activity." : "No documents yet."}
            </p>
            {query || filtered ? (
              <button type="button" className="min-h-11 font-medium underline underline-offset-4"
                onClick={() => { setQuery(""); setFilter(""); }}>Show all documents</button>
            ) : !closed && <p className="text-muted-foreground">Add a ticket or reservation. New files are private by default.</p>}
          </div>
        )}
        <div className="min-w-0 divide-y divide-border/70 empty:hidden">
          {visible?.map((item) => (
            <DocumentRow key={item.id} tripId={tripId} data={data} item={item} copies={copies}
              closed={closed} disabled={!!busy} open={open} change={vault.change} />
          ))}
        </div>
        {image && preview && (
          <Dialog open onOpenChange={(next) => { if (!next) { hide(); vault.setError(""); } }}>
            <DialogContent className={dialogStyle + " sm:max-w-2xl"}>
              <DialogHeader className="pr-8 text-left">
                <DialogTitle className="wrap-anywhere">{image.name}</DialogTitle>
                <DialogDescription>{image.shared ? "Shared with trip" : "Only you"}</DialogDescription>
              </DialogHeader>
              {error ? <p role="alert">{error}</p> : (
                <Image unoptimized width={640} height={640} alt={`Preview of ${image.name}`} src={preview.url}
                  className="mx-auto h-auto max-h-[60dvh] max-w-full object-contain"
                  onError={() => vault.setError("Preview unavailable. Download the original.")} />
              )}
              <Button variant="outline" className="h-11 justify-self-end rounded-lg shadow-none"
                disabled={!!busy} onClick={() => void open(image, true)}>
                <Download aria-hidden />Download original
              </Button>
            </DialogContent>
          </Dialog>
        )}
      </>}
    </div>
  );
}
