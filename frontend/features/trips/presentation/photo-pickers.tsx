"use client";

import { Camera, Images, RotateCcw } from "lucide-react";
import { useRef, type ChangeEvent } from "react";

import { IMAGE_INPUT_ACCEPT } from "@/shared/lib/image-preprocess";
import { Button } from "@/shared/ui/button";

type PickerProps = {
  disabled: boolean;
  onFilesSelected: (files: File[]) => void;
};

function pick(event: ChangeEvent<HTMLInputElement>, onFilesSelected: PickerProps["onFilesSelected"]) {
  const input = event.currentTarget;
  const files = Array.from(input.files ?? []);
  input.value = "";
  if (files.length && !input.disabled) onFilesSelected(files);
}

export function CameraButton({ disabled, onFilesSelected, retake }: PickerProps & { retake?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        disabled={disabled}
        onChange={(event) => pick(event, onFilesSelected)}
      />
      <Button
        type="button"
        variant={retake ? "ghost" : "default"}
        className={retake ? "h-11 w-full px-1" : "h-11 rounded-full"}
        aria-label={retake ? `Retake ${retake}` : undefined}
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        {retake ? <><RotateCcw /> Retake</> : <><Camera /> Take photo</>}
      </Button>
    </>
  );
}

export function PhotoPickers({ disabled, onFilesSelected, adding }: PickerProps & { adding?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <input
        ref={input}
        type="file"
        accept={IMAGE_INPUT_ACCEPT}
        multiple
        hidden
        disabled={disabled}
        onChange={(event) => pick(event, onFilesSelected)}
      />
      <CameraButton disabled={disabled} onFilesSelected={onFilesSelected} />
      <Button
        type="button"
        variant="outline"
        className="h-11 rounded-full bg-background"
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        <Images /> {adding ? "Add more" : "Upload photos"}
      </Button>
    </div>
  );
}
