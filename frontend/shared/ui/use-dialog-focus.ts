import { useRef } from "react"

// Controlled dialogs opened without a Radix Trigger have no trigger ref to restore.
export function useDialogFocus() {
  const opener = useRef<HTMLElement | null>(null)

  return {
    onOpenAutoFocus() {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    },
    onCloseAutoFocus() {
      if (document.activeElement === document.body && opener.current?.isConnected) {
        opener.current.focus()
      }
    },
  }
}
