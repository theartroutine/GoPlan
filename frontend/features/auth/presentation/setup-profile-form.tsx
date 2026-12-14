"use client";

import { useCallback, useState, type ChangeEvent, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import axios from "axios";

import { useAuth } from "@/features/auth/application/auth-context";
import { bffMe, bffProfileSetup } from "@/features/auth/infrastructure/auth-api";
import { ProfilePreviewCard } from "@/features/auth/presentation/profile-preview-card";
import { Button } from "@/shared/ui/button";
import { FormErrorBanner } from "@/shared/ui/form-error-banner";
import { FormField } from "@/shared/ui/form-field";
import { Spinner } from "@/shared/ui/spinner";

const IDENTIFY_NAME_REGEX = /^[a-z]{3,24}$/;

type ErrorCodeFieldMap = Record<string, string>;

const ERROR_CODE_TO_FIELD: ErrorCodeFieldMap = {
  INVALID_FIRST_NAME: "first_name",
  INVALID_LAST_NAME: "last_name",
  INVALID_IDENTIFY_NAME: "identify_name",
};

function getIdentifyNameHint(value: string): string | undefined {
  if (value.length === 0) return undefined;
  if (value.length < 3) return "Must be at least 3 characters.";
  if (value.length > 24) return "Must be at most 24 characters.";
  if (!IDENTIFY_NAME_REGEX.test(value)) return "Only lowercase letters (a-z) are allowed.";
  return undefined;
}

function getNameHint(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.includes(" ")) return "Must be a single word (no spaces).";
  return undefined;
}

export function SetupProfileForm({ stayOnPage }: { stayOnPage?: boolean }) {
  const { loginSuccess, profileUpdateSuccess } = useAuth();
  const router = useRouter();

  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [identifyName, setIdentifyName] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const identifyNameHint = getIdentifyNameHint(identifyName);
  const firstNameHint = getNameHint(firstName);
  const lastNameHint = getNameHint(lastName);

  const handleIdentifyNameChange = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value.toLowerCase().replace(/[^a-z]/g, "");
    setIdentifyName(raw.slice(0, 24));
    setFieldErrors((prev) => {
      if (!prev.identify_name) return prev;
      const next = { ...prev };
      delete next.identify_name;
      return next;
    });
  }, []);

  const handleSubmit = useCallback(
    async (e: FormEvent<HTMLFormElement>) => {
      const form = e.currentTarget;
      e.preventDefault();
      setFieldErrors({});
      setGeneralError(null);
      setLoading(true);

      try {
        const data = await bffProfileSetup({
          first_name: firstName.trim(),
          last_name: lastName.trim(),
          identify_name: identifyName,
        });
        profileUpdateSuccess(data.user);
        if (!stayOnPage) router.replace("/");
      } catch (err) {
        if (!axios.isAxiosError(err) || !err.response) {
          setGeneralError("Unexpected network error.");
          return;
        }

        const status = err.response.status;
        const errData = err.response.data as Record<string, unknown> | undefined;
        const errorCode = typeof errData?.error_code === "string" ? errData.error_code : null;
        const detail = typeof errData?.detail === "string" ? errData.detail : null;

        if (errorCode === "PROFILE_ALREADY_COMPLETED") {
          if (stayOnPage) {
            // The first save may have succeeded even if its response was lost.
            try {
              const session = await bffMe();
              loginSuccess(session.user, session.access_token);
            } catch {
              setGeneralError("Could not verify your profile. Please try again.");
            }
            return;
          }
          router.replace("/");
          return;
        }

        if (errorCode === "PROFILE_SETUP_NOT_REQUIRED") {
          setGeneralError(detail ?? "Profile setup is not required.");
          router.replace("/");
          return;
        }

        if (errorCode === "IDENTIFY_CODE_GENERATION_FAILED") {
          setGeneralError("Unable to generate identify code. Please try again.");
          return;
        }

        // Map validation error codes to field errors
        if (errorCode && errorCode in ERROR_CODE_TO_FIELD) {
          const field = ERROR_CODE_TO_FIELD[errorCode];
          const message = errorCode === "INVALID_IDENTIFY_NAME"
            ? "Username must contain 3 to 24 lowercase letters (a-z)."
            : detail ?? "Invalid value.";
          setFieldErrors({ [field]: message });
          form.querySelector<HTMLInputElement>(`#setup-${field.replace("_", "-")}`)?.focus();
          return;
        }

        // Fallback for 401, 429, and other errors
        if (status === 401) {
          setGeneralError("Session expired. Please log in again.");
        } else if (status === 429) {
          setGeneralError("Too many requests. Please wait a moment and try again.");
        } else {
          setGeneralError(detail ?? "Profile setup failed. Please try again.");
        }
      } finally {
        setLoading(false);
      }
    },
    [firstName, lastName, identifyName, loginSuccess, profileUpdateSuccess, router, stayOnPage],
  );

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {generalError && <FormErrorBanner>{generalError}</FormErrorBanner>}

      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          id="setup-first-name"
          label="First name"
          type="text"
          autoComplete="given-name"
          required
          placeholder="Minh"
          value={firstName}
          onChange={(e) => {
            setFirstName(e.target.value);
            setFieldErrors((prev) => {
              if (!prev.first_name) return prev;
              const next = { ...prev };
              delete next.first_name;
              return next;
            });
          }}
          error={fieldErrors.first_name ?? firstNameHint}
        />

        <FormField
          id="setup-last-name"
          label="Last name"
          type="text"
          autoComplete="family-name"
          required
          placeholder="Dương"
          value={lastName}
          onChange={(e) => {
            setLastName(e.target.value);
            setFieldErrors((prev) => {
              if (!prev.last_name) return prev;
              const next = { ...prev };
              delete next.last_name;
              return next;
            });
          }}
          error={fieldErrors.last_name ?? lastNameHint}
        />
      </div>

      <FormField
        id="setup-identify-name"
        label="Username"
        type="text"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        required
        placeholder="minhduong"
        value={identifyName}
        onChange={handleIdentifyNameChange}
        hint={
          <>
            Use 3 to 24 lowercase letters (a-z).
            <strong className="mt-1 block font-medium text-foreground">You can’t change your username after setup.</strong>
          </>
        }
        error={fieldErrors.identify_name ?? identifyNameHint}
      />

      <ProfilePreviewCard firstName={firstName} lastName={lastName} identifyName={identifyName} />

      <Button type="submit" disabled={loading} className="w-full">
        {loading && <Spinner className="h-4 w-4" />}
        Complete setup
      </Button>
    </form>
  );
}
