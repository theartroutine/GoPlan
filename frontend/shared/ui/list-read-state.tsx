import { Loader2, RefreshCcw } from "lucide-react";

import type { ReadFailure } from "@/shared/http/read-failure";
import { Button } from "@/shared/ui/button";
import { FormErrorBanner } from "@/shared/ui/form-error-banner";

export function ListReadError({ failure, message, retry }: {
  failure: ReadFailure;
  message: string;
  retry: () => void;
}) {
  return (
    <FormErrorBanner>
      <div className="flex flex-wrap items-center justify-between gap-2 text-foreground">
        <p className="min-w-32 flex-1 font-medium">
          {failure === "unavailable" ? "This list is no longer available. Reload to check access." : message}
          {failure === "throttled" && " Please wait before retrying."}
        </p>
        {failure !== "unavailable" && (
          <Button type="button" variant="outline" size="sm" className="any-pointer-coarse:min-h-11" onClick={retry}>
            <RefreshCcw /> Retry
          </Button>
        )}
      </div>
    </FormErrorBanner>
  );
}

export function LoadMore({ loading, disabled, onClick, label = "Load more" }: {
  loading: boolean;
  disabled?: boolean;
  onClick: () => void;
  label?: string;
}) {
  return (
    <div className="flex justify-center pt-2">
      <Button type="button" variant="outline" className="any-pointer-coarse:min-h-11" onClick={onClick} disabled={loading || disabled} aria-busy={loading}>
        {loading && <Loader2 aria-hidden="true" className="animate-spin" />}
        {label}
      </Button>
      {loading && <span className="sr-only" role="status">Loading more...</span>}
    </div>
  );
}
