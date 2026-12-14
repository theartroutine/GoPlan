import { CheckCircle2 } from "lucide-react";
import { type ReactNode } from "react";

export function FormSuccessBanner({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg bg-muted px-4 py-3 text-sm leading-relaxed text-foreground">
      <CheckCircle2 aria-hidden className="mt-0.5 size-5 shrink-0" />
      <span>{children}</span>
    </div>
  );
}
