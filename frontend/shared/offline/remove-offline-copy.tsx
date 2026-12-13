import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/shared/ui/alert-dialog";
import { Button } from "@/shared/ui/button";

export function RemoveOfflineCopy({ kind, disabled, remove }: {
  kind: "itinerary" | "document";
  disabled: boolean;
  remove: () => Promise<void>;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button className="min-h-11 rounded-lg text-destructive" variant="ghost" type="button" disabled={disabled}>
          Remove offline copy
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent className="rounded-[14px]">
        <AlertDialogHeader>
          <AlertDialogTitle>Remove this offline {kind}?</AlertDialogTitle>
          <AlertDialogDescription>
            Only the copy on this device will be removed. {kind === "document"
              ? "The original and downloaded files are unaffected."
              : "The trip and saved documents are unaffected."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="min-h-11">Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" className="min-h-11" onClick={() => void remove()}>
            Remove copy
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
