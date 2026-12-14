"use client";

import { Download, Loader2, X } from "lucide-react";

import { Button } from "@/shared/ui/button";

export type PhotoSelectionBarProps = {
  selectedCount: number;
  totalCount: number;
  hasMore: boolean;
  error: string | null;
  downloading: boolean;
  onDownload: () => void;
  onSelectAll: () => void;
  onClear: () => void;
  onCancel: () => void;
};

export function PhotoSelectionBar({
  selectedCount,
  totalCount,
  hasMore,
  error,
  downloading,
  onDownload,
  onSelectAll,
  onClear,
  onCancel,
}: PhotoSelectionBarProps) {
  const allSelected = totalCount > 0 && selectedCount === totalCount;

  return (
    <div role="group" aria-label="Photo selection" className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Exit selection mode"
        onClick={onCancel}
        disabled={downloading}
        className="size-11"
      >
        <X />
      </Button>
      <span role="status" className="grow text-sm font-medium tabular-nums">
        {selectedCount} selected
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={allSelected ? onClear : onSelectAll}
        disabled={downloading || totalCount === 0}
        className="h-11"
      >
        {allSelected ? "Clear" : hasMore ? "Select loaded" : "Select all"}
      </Button>
      <Button
        type="button"
        size="sm"
        aria-label={`Download ${selectedCount} selected ${selectedCount === 1 ? "photo" : "photos"}`}
        onClick={onDownload}
        disabled={downloading || selectedCount === 0}
        className="h-11"
      >
        {downloading ? <Loader2 className="animate-spin" /> : <Download />}
        Download
      </Button>
      {error && <p role="alert" className="w-full text-sm text-destructive">{error}</p>}
    </div>
  );
}
