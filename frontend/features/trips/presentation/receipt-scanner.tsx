"use client";

import { Camera, ReceiptText, ScanLine } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { drawReceipt, scanReceipt } from "@/features/trips/infrastructure/receipt-scan";
import { Button } from "@/shared/ui/button";

type Result = Awaited<ReturnType<typeof scanReceipt>>;

export function ReceiptScanner({ tripId, currency, disabled, onApply }: {
  tripId: string;
  currency: string;
  disabled: boolean;
  onApply: (result: Result) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const job = useRef<AbortController | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [stage, setStage] = useState<"empty" | "loading" | "ready" | "reading" | "applied">("empty");
  const [result, setResult] = useState<Result | null>(null);
  const [vietnamese, setVietnamese] = useState(currency === "VND");
  const [error, setError] = useState("");
  const [attempted, setAttempted] = useState(false);

  useEffect(() => () => job.current?.abort(), []);

  function clear() {
    job.current?.abort();
    if (canvas.current) canvas.current.width = 0;
    setStage("empty");
    setResult(null);
    setError("");
    setAttempted(false);
  }

  async function select(input: HTMLInputElement) {
    const image = input.files?.[0];
    input.value = "";
    if (!image || !canvas.current) return;
    clear();
    const task = new AbortController();
    job.current = task;
    setStage("loading");
    try {
      await drawReceipt(image, canvas.current, task.signal);
      if (!task.signal.aborted) setStage("ready");
    } catch {
      if (task.signal.aborted) return;
      setStage("empty");
      setError("Choose a readable JPEG or PNG up to 10 MB and 20 megapixels, or enter details below.");
    }
  }

  async function scan() {
    if (stage !== "ready" || !canvas.current) return;
    const task = new AbortController();
    job.current = task;
    setResult(null);
    setError("");
    setStage("reading");
    try {
      const reading = await scanReceipt(tripId, canvas.current, currency, vietnamese, attempted, task.signal);
      if (!task.signal.aborted) setResult(reading);
    } catch {
      if (!task.signal.aborted) setError("Could not read this receipt. Try a clearer photo or enter details below.");
    } finally {
      if (!task.signal.aborted) {
        setAttempted(true);
        setStage("ready");
      }
    }
  }

  if (!expanded) {
    return (
      <Button type="button" variant="outline" className="h-auto min-h-11 w-full whitespace-normal" disabled={disabled}
        onClick={() => setExpanded(true)}>
        <ScanLine /> Scan a receipt
      </Button>
    );
  }

  return (
    <section aria-label="Receipt scanner" className="space-y-2 rounded-lg border bg-muted/30 p-3 text-sm">
      <input hidden ref={file} type="file" accept="image/jpeg,image/png" onChange={(e) => void select(e.currentTarget)} />
      <input hidden ref={camera} type="file" accept="image/jpeg,image/png" capture="environment" onChange={(e) => void select(e.currentTarget)} />
      {stage === "empty" && (
        <div className="flex flex-wrap gap-2">
          <Button disabled={disabled} type="button" variant="outline" className="min-h-11 grow" onClick={() => file.current?.click()}>
            <ReceiptText /> Choose receipt
          </Button>
          <Button disabled={disabled} type="button" variant="outline" className="min-h-11 grow" onClick={() => camera.current?.click()}>
            <Camera /> Take photo
          </Button>
        </div>
      )}
      <p className="text-xs text-muted-foreground">JPEG or PNG up to 10 MB. The image stays on this device.</p>
      <canvas ref={canvas} role="img" aria-label="Receipt preview" hidden={stage === "empty" || stage === "loading"}
        className="mx-auto max-h-52 max-w-full rounded-md object-contain" />
      {stage === "ready" && (
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Receipt language" className="h-11 rounded-md border bg-background px-2"
            value={vietnamese ? "vie" : "eng"} onChange={(event) => {
              setVietnamese(event.target.value === "vie");
              setResult(null);
            }}>
            <option value="vie">Vietnamese</option>
            <option value="eng">English</option>
          </select>
          <Button type="button" disabled={disabled} className="min-h-11 grow" onClick={scan}>
            <ScanLine /> {attempted ? "Scan again" : "Scan receipt"}
          </Button>
        </div>
      )}
      <div role="status" className="space-y-1 [overflow-wrap:anywhere]">
        {stage === "loading" && "Opening image..."}
        {stage === "reading" && "Reading on this device..."}
        {result && <>
          {stage === "ready" && <p className="font-medium">{result.title || "Unknown merchant"} · {result.amount ? `${result.amount} ${currency}` : "Check total"}</p>}
          {result.warnings.map((warning) => <p key={warning}>{warning}</p>)}
          {stage === "applied" && <p>Check the name and amount below. Scans can be wrong.</p>}
        </>}
      </div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {stage === "empty" && (
        <Button type="button" variant="ghost" className="min-h-11 w-full" onClick={() => {
          clear();
          setExpanded(false);
        }}>Enter manually</Button>
      )}
      {stage !== "empty" && (
        <div className="flex flex-wrap gap-2">
          {stage === "ready" && result && (result.amount || result.title) && (
            <Button type="button" className="min-h-11 grow" disabled={disabled} onClick={() => {
              setStage("applied");
              onApply(result);
            }}>Use scanned details</Button>
          )}
          <Button type="button" variant="ghost" className="min-h-11 grow" onClick={clear}>
            {stage === "reading" || stage === "loading" ? "Cancel scan" : "Remove image"}
          </Button>
        </div>
      )}
    </section>
  );
}

export function ReceiptReview({ currency, direct = false }: { currency: string; direct?: boolean }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-2 rounded-md bg-muted p-3 text-sm">
      <input type="checkbox" required className="size-5 shrink-0 accent-primary" />
      <span>I checked the name, {currency} total and split. {direct
        ? "Creating this expense does not record a payment."
        : "On approval I become the collector and the full payment counts as my contribution."}</span>
    </label>
  );
}
