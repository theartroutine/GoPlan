"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { Check, Lock } from "lucide-react";
import { useState } from "react";

import { useAuth } from "@/features/auth/application/auth-context";
import { useUpdateProfile } from "@/features/account/application/use-update-profile";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";

const NAME_MAX_LENGTH = 15;
const HUMAN_NAME_PATTERN = /^[\p{L}\p{M}'-]+$/u;
const ADJACENT_SEPARATOR_PATTERN = /[-']{2,}/;

function humanNameSchema(label: string) {
  return z
    .string()
    .trim()
    .min(1, "Required")
    .max(NAME_MAX_LENGTH, `${label} must be at most ${NAME_MAX_LENGTH} characters.`)
    .refine((value) => !/\s/.test(value), `${label} must be a single word.`)
    .refine(
      (value) => !value.startsWith("-") && !value.startsWith("'") &&
        !value.endsWith("-") && !value.endsWith("'"),
      `${label} cannot start or end with a separator.`,
    )
    .refine(
      (value) => !ADJACENT_SEPARATOR_PATTERN.test(value),
      `${label} cannot contain adjacent separators.`,
    )
    .refine(
      (value) => HUMAN_NAME_PATTERN.test(value),
      `${label} contains invalid characters.`,
    );
}

const schema = z.object({
  first_name: humanNameSchema("First name"),
  last_name: humanNameSchema("Last name"),
});
type FormValues = z.infer<typeof schema>;

export function PersonalInfoSection() {
  const { user } = useAuth();
  const { submit, loading, error } = useUpdateProfile();
  const [result, setResult] = useState<"saved" | "failed" | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isDirty },
    reset,
    control,
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      first_name: user?.first_name ?? "",
      last_name: user?.last_name ?? "",
    },
  });

  const firstName = useWatch({ control, name: "first_name" });
  const lastName = useWatch({ control, name: "last_name" });

  if (!user) return null;

  const previewName =
    [firstName?.trim(), lastName?.trim()]
      .filter(Boolean)
      .join(" ") || "—";

  async function onSubmit(values: FormValues) {
    const ok = await submit(values);
    setResult(ok ? "saved" : "failed");
    if (ok) {
      reset(values);
    }
  }

  return (
    <section className="border-t pt-6">
      <h2 className="mb-4 text-[1.375rem] leading-snug font-semibold">Personal details</h2>
      <form onSubmit={handleSubmit(onSubmit)} onChange={() => setResult(null)} className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          {(["first_name", "last_name"] as const).map((field) => (
            <div key={field}>
              <Label htmlFor={field}>{field === "first_name" ? "First name" : "Last name"}</Label>
              <Input
                id={field}
                autoComplete={field === "first_name" ? "given-name" : "family-name"}
                aria-invalid={!!errors[field]}
                aria-describedby={errors[field] ? `${field}-error` : undefined}
                readOnly={loading}
                {...register(field)}
              />
              {errors[field] && (
                <p id={`${field}-error`} role="alert" className="mt-1 text-sm text-destructive">{errors[field].message}</p>
              )}
            </div>
          ))}
        </div>
        {isDirty && !errors.first_name && !errors.last_name && (
          <p className="wrap-anywhere text-sm text-muted-foreground">
            Display name: <span className="font-medium text-foreground">{previewName}</span>
          </p>
        )}
        <div className="text-sm">
          <p className="flex items-center gap-1 font-medium">
            Email <Lock aria-hidden className="size-3.5" />
          </p>
          <p className="mt-1 select-all wrap-anywhere text-muted-foreground">{user.email}</p>
        </div>
        {result === "saved" && (
          <p role="status" className="flex items-center gap-2 text-sm font-medium">
            <Check aria-hidden className="size-4" /> Profile updated.
          </p>
        )}
        {isDirty && (
          <>
            {result === "failed" && error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <div className="flex flex-wrap gap-3 sm:justify-end">
              <Button type="button" variant="outline" onClick={() => reset()} disabled={loading}>
                Cancel
              </Button>
              <Button type="submit" disabled={loading}>
                {loading ? "Saving…" : "Save changes"}
              </Button>
            </div>
          </>
        )}
      </form>
    </section>
  );
}
