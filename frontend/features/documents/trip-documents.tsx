"use client";

import { useState } from "react";
import Image from "next/image";
import { ChevronRight, Download, FileText, LockKeyhole, Share2, Ticket, Trash2 } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { uploadDocument, type TripDocument } from "./api";
import { DOCUMENT_TYPES, MAX_DOCUMENT_BYTES } from "./limits";
import { OfflineControls, useOfflineCopies } from "./offline-controls";
import { useDocuments } from "./use-documents";

export function TripDocuments({ tripId }: { tripId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button type="button" className="flex w-full items-center gap-3 rounded-xl border border-border/60 bg-card p-4 text-left text-sm shadow-xs hover:bg-muted/50 focus-visible:ring-2">
          <span className="rounded-lg bg-primary/10 p-2 text-primary"><Ticket className="size-5" /></span>
          <span className="flex-1">
            <span className="block font-semibold">Documents</span>
            <span className="text-muted-foreground">Tickets, QR codes and reservations</span>
          </span>
          <ChevronRight className="size-4" />
        </button>
      </DialogTrigger>
      {open && <VaultDialog key={tripId} tripId={tripId} />}
    </Dialog>
  );
}

function VaultDialog({ tripId }: { tripId: string }) {
  const vault = useDocuments(tripId);
  const { data, busy, error, preview, hide, write, open } = vault;
  const copies = useOfflineCopies(tripId, data);
  const [activity, setActivity] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [confirm, setConfirm] = useState<{ item: TripDocument; action: "remove" | "toggle" } | null>(null);
  const selected = data?.activities.find((entry) => entry.id === activity);
  const missingActivity = !!activity && !selected;
  const visible = data?.documents.filter((doc) => !selected || doc.activity_id === selected.id);

  function upload() {
    if (!file) return;
    if (file.size > MAX_DOCUMENT_BYTES || !file.size || !DOCUMENT_TYPES.includes(file.type)) {
      vault.setError("Choose a PDF, PNG or JPEG up to 10 MiB.");
      return;
    }
    void write(async (signal) => {
      await uploadDocument(tripId, file, activity, signal);
      if (!signal.aborted) setFile(null);
    });
  }

  return (
    <DialogContent className="grid-cols-[minmax(0,1fr)] p-4 text-sm sm:max-w-xl sm:p-6">
      <DialogHeader className="pr-9 text-left">
        <DialogTitle>Trip documents</DialogTitle>
        <DialogDescription>Only you can read new files. Sharing gives all current and future active members access to the original.</DialogDescription>
      </DialogHeader>
      {busy && <p role="status">{busy === "loading" ? "Checking access..." : busy === "saving" ? "Saving..." : "Opening..."}</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {!busy && !data && <Button onClick={() => void vault.refresh()}>Retry</Button>}
      {data && <>
        {(data.activities.length > 0 || missingActivity) && (
          <div className="grid min-w-0 gap-1 font-medium">
            <label htmlFor="document-activity">Activity</label>
            <select id="document-activity" className="h-11 w-full min-w-0 truncate rounded-md border bg-background px-2 font-normal"
              value={activity} disabled={!!busy} onChange={(e) => { setActivity(e.target.value); hide(); setConfirm(null); }}>
              {missingActivity && <option value={activity} disabled>Activity removed</option>}
              <option value="">All documents</option>
              {data.activities.map((entry) => <option key={entry.id} value={entry.id}>{entry.date} · {entry.title}</option>)}
            </select>
            {missingActivity && <p role="alert" className="text-destructive">Choose another activity or select All documents to upload without a link.</p>}
          </div>
        )}
        {data.terminal ? <p>This trip has ended. You can still stop sharing or remove your files.</p> : (
          <div className="grid min-w-0 gap-2 rounded-lg bg-muted/50 p-3">
            <label htmlFor="trip-file" className="font-medium">Add a private file</label>
            <p className="break-words text-xs text-muted-foreground">PDF, PNG or JPEG up to 10 MiB. {selected ? `Links to ${selected.title}.` : data.activities.length ? "Select an activity above to link a file." : ""}</p>
            <Input id="trip-file" type="file" className="h-11 cursor-pointer py-2 text-sm" disabled={!!busy}
              accept={DOCUMENT_TYPES.join(",")} onChange={(e) => { setFile(e.target.files?.[0] ?? null); vault.setError(""); }} />
            {file && <Button className="h-11 max-w-full" disabled={!!busy || missingActivity} onClick={upload}>
              <LockKeyhole />Upload <span className="truncate">{file.name}</span>
            </Button>}
          </div>
        )}
        {visible?.length === 0 && <p className="text-muted-foreground">{selected ? "No documents for this activity." : "No documents yet."}</p>}
        {visible?.map((item) => {
          const activityName = data.activities.find((a) => a.id === item.activity_id)?.title;
          const pending = confirm?.item.id === item.id && confirm.item.version === item.version ? confirm.action : null;
          return (
            <article key={item.id} aria-label={item.name} className="min-w-0 space-y-2 rounded-lg border p-3">
              <h3 className="flex items-center gap-2 font-semibold"><FileText className="size-4 shrink-0" /><span className="break-all">{item.name}</span></h3>
              <p className="break-words text-xs text-muted-foreground">
                {item.shared ? "Shared with trip" : "Only you"} · {Math.ceil(item.size / 1024)} KiB{activityName && ` · ${activityName}`}
              </p>
              {item.content_type === "application/pdf" && <p>Download to view this PDF in a trusted reader.</p>}
              {preview?.id === item.id && (
                <Image unoptimized width={480} height={480} alt={`Preview of ${item.name}`} src={preview.url} className="mx-auto h-auto max-h-[50dvh] max-w-full object-contain"
                  onError={() => { hide(); vault.setError("Preview unavailable. Download the original."); }} />
              )}
              <div className="flex flex-wrap gap-2">
                {item.content_type !== "application/pdf" && (
                  <Button className="h-11" disabled={!!busy} onClick={() => preview?.id === item.id ? hide() : void open(item, false)}>
                    {preview?.id === item.id ? "Hide preview" : "Preview"}
                  </Button>
                )}
                <Button className="h-11" variant="outline" disabled={!!busy} onClick={() => void open(item, true)}><Download />Download</Button>
                {item.is_owner && !pending && <>
                  {(!data.terminal || item.shared) && (
                    <Button className="h-11" variant="outline" disabled={!!busy} onClick={() => setConfirm({ item, action: "toggle" })}>
                      <Share2 />{item.shared ? "Stop sharing" : "Share"}
                    </Button>
                  )}
                  <Button className="h-11" variant="ghost" disabled={!!busy} onClick={() => setConfirm({ item, action: "remove" })}><Trash2 />Remove</Button>
                </>}
              </div>
              {pending && (
                <div className="space-y-2 rounded-md bg-muted p-3">
                  <p>{pending === "remove" ? "Permanently remove this original for everyone?" :
                    item.shared ? "Stop sharing? Members keep any copies they already downloaded." :
                      "Allow all current and future active members to read and download this original, including its metadata?"}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" className="h-11" disabled={!!busy} onClick={() => setConfirm(null)}>Cancel</Button>
                    <Button variant={pending === "remove" ? "destructive" : "default"} className="h-11" disabled={!!busy} onClick={() => {
                      setConfirm(null);
                      void vault.change(item, pending);
                    }}>{pending === "remove" ? "Remove permanently" : item.shared ? "Make private" : "Share with trip"}</Button>
                  </div>
                </div>
              )}
              {!data.terminal && <OfflineControls trip={tripId} vault={data} item={item} disabled={!!busy}
                copy={copies.find((copy) => copy.id === item.id && copy.version === item.version)} />}
            </article>
          );
        })}
      </>}
    </DialogContent>
  );
}
