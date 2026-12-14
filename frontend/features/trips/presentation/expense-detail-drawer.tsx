"use client";

import { X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useEffect, useRef, type ComponentProps } from "react";

import { ExpenseDetailPanel } from "@/features/trips/presentation/expense-detail-panel";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { useDialogFocus } from "@/shared/ui/use-dialog-focus";

type PanelProps = Omit<ComponentProps<typeof ExpenseDetailPanel>, "className" | "action">;

type ExpenseDetailDrawerProps = PanelProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/** Wide screens dock the panel beside the page; there is room to keep browsing the ledger. */
export const DOCKED_DETAIL_QUERY = "(min-width: 1280px)";

const TITLE = "[data-expense-detail-title]";

function CloseButton({ onClick }: { onClick?: () => void }) {
  return (
    <Button aria-label="Close expense details" size="icon-sm" type="button" variant="ghost" onClick={onClick}>
      <X className="size-4" />
    </Button>
  );
}

/** Narrow screens: a sheet over the page with a scrim. The page waits until it closes. */
export function ExpenseDetailDrawer({ open, onOpenChange, ...panel }: ExpenseDetailDrawerProps) {
  const focus = useDialogFocus();
  const content = useRef<HTMLDivElement>(null);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          className={cn(
            "fixed inset-0 z-50 bg-black/30",
            "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0",
            "duration-200 motion-reduce:animate-none",
          )}
        />
        <DialogPrimitive.Content
          ref={content}
          onOpenAutoFocus={(event) => {
            focus.onOpenAutoFocus();
            // Start at the title, not the close button, so nothing looks pre-selected.
            event.preventDefault();
            content.current?.querySelector<HTMLElement>(TITLE)?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={focus.onCloseAutoFocus}
          className={cn(
            "app-window fixed top-0 right-0 bottom-0 z-50 flex h-dvh w-[min(30rem,100vw)] flex-col overflow-hidden border-l border-border bg-background shadow-2xl outline-none",
            "data-[state=open]:animate-in data-[state=open]:slide-in-from-right data-[state=open]:duration-200 data-[state=open]:ease-out",
            "data-[state=closed]:animate-out data-[state=closed]:slide-out-to-right data-[state=closed]:duration-150 data-[state=closed]:ease-in",
            "motion-reduce:animate-none",
          )}
        >
          <DialogPrimitive.Title className="sr-only">
            {panel.expense ? `Details for ${panel.expense.title}` : "Expense details"}
          </DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            Amounts and contributions for the selected expense.
          </DialogPrimitive.Description>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <ExpenseDetailPanel
              {...panel}
              className="min-h-full rounded-none border-0"
              action={
                <DialogPrimitive.Close asChild>
                  <CloseButton />
                </DialogPrimitive.Close>
              }
            />
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/**
 * Wide screens: the panel sits beside the page and pushes it narrower, so the captain can
 * click from expense to expense without closing. Escape and the close button dismiss it.
 */
export function ExpenseDetailDock({ open, onOpenChange, ...panel }: ExpenseDetailDrawerProps) {
  const dock = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const expenseId = panel.expense?.id;

  // Each opened expense starts at its title, not wherever the last one was scrolled.
  useEffect(() => {
    if (open && scroller.current) scroller.current.scrollTop = 0;
  }, [open, expenseId]);

  useEffect(() => {
    const node = dock.current;
    if (!open || !node) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    node.querySelector<HTMLElement>(TITLE)?.focus({ preventScroll: true });
    return () => {
      const active = document.activeElement;
      if ((active === document.body || node.contains(active)) && opener?.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      // Open dialogs and popovers handle their own Escape first and mark it handled.
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable='true']")) return;
      onOpenChange(false);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onOpenChange]);

  return (
    <div
      ref={dock}
      inert={!open}
      aria-hidden={!open}
      className={cn(
        "sticky top-6 shrink-0 self-start overflow-hidden transition-[width,margin-left] duration-200 ease-out motion-reduce:transition-none",
        open ? "ml-5 w-[30rem]" : "ml-0 w-0",
      )}
    >
      <div
        role="region"
        aria-label={panel.expense ? `Details for ${panel.expense.title}` : "Expense details"}
        className="flex max-h-[calc(100dvh-8.5rem)] w-[30rem] flex-col overflow-hidden rounded-xl border border-border bg-card"
      >
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <ExpenseDetailPanel
            {...panel}
            className="rounded-none border-0"
            action={<CloseButton onClick={() => onOpenChange(false)} />}
          />
        </div>
      </div>
    </div>
  );
}
