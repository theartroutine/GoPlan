"use client";

import { Eye, EyeOff } from "lucide-react";
import { useState, type InputHTMLAttributes, type ReactNode } from "react";

import { cn } from "@/shared/lib/utils";

type FormFieldProps = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  error?: string;
  hint?: ReactNode;
};

export function FormField({ label, error, id, type, className, hint, ...props }: FormFieldProps) {
  const [visible, setVisible] = useState(false);
  const password = type === "password";

  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-foreground">
        {label}
      </label>
      <div className="relative mt-2">
        <input
          id={id}
          type={password && visible ? "text" : type}
          className={cn(
            "block min-h-11 w-full rounded-lg border bg-card px-3 py-2 text-base placeholder:text-muted-foreground",
            password && "pr-12",
            error ? "border-destructive" : "border-foreground/50",
            className,
          )}
          aria-invalid={error ? "true" : undefined}
          aria-describedby={[error && `${id}-error`, hint && `${id}-hint`].filter(Boolean).join(" ") || undefined}
          {...props}
          spellCheck={password ? false : props.spellCheck}
          autoCapitalize={password ? "none" : props.autoCapitalize}
          autoCorrect={password ? "off" : props.autoCorrect}
        />
        {password && (
          <button
            type="button"
            aria-label={`Show ${label.toLowerCase()}`}
            aria-pressed={visible}
            aria-controls={id}
            className="absolute top-1/2 right-0 grid size-11 -translate-y-1/2 place-items-center rounded-lg text-muted-foreground hover:text-foreground"
            onClick={() => setVisible(!visible)}
          >
            {visible ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
          </button>
        )}
      </div>
      {hint && <p id={`${id}-hint`} className="mt-2 text-[0.8125rem] text-muted-foreground">{hint}</p>}
      {error && (
        <p id={`${id}-error`} className="mt-2 text-sm text-destructive" role="alert" aria-live="polite">
          {error}
        </p>
      )}
    </div>
  );
}
