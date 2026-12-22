"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";

import { useRetryKey } from "@/features/trips/application/retry-key";
import {
  budgetInputToPayload,
  DEFAULT_TRIP_CURRENCY,
  normalizeBudgetInputForCurrencyChange,
} from "@/features/trips/domain/money";
import {
  isTripDescriptionTooLong,
  TRIP_DESCRIPTION_MAX_LENGTH,
} from "@/features/trips/domain/trip-description";
import { detectBrowserTimezone } from "@/features/trips/domain/timezones";
import type { CreateTripPayload } from "@/features/trips/domain/types";
import { bffCreateTrip } from "@/features/trips/infrastructure/trips-api";
import { BudgetEstimateInput } from "@/features/trips/presentation/budget-estimate-input";
import { CoverImagePicker } from "@/features/trips/presentation/cover-image-picker";
import { CurrencySelect } from "@/features/trips/presentation/currency-select";
import type { DestinationPickerValue } from "@/features/trips/presentation/destination-picker";
import { DestinationPicker } from "@/features/trips/presentation/destination-picker";
import { TripDescriptionField } from "@/features/trips/presentation/trip-description-field";
import { TimezonePicker } from "@/features/trips/presentation/timezone-picker";
import { Button } from "@/shared/ui/button";
import { DatePicker } from "@/shared/ui/date-picker";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";

export function CreateTripForm() {
  const router = useRouter();
  const retryKey = useRetryKey();
  const [startDate, setStartDate] = useState<string | undefined>();
  const [endDate, setEndDate] = useState<string | undefined>();
  const [timezone, setTimezone] = useState<string>(() => detectBrowserTimezone());
  const [currencyCode, setCurrencyCode] = useState(DEFAULT_TRIP_CURRENCY);
  const [budgetEstimate, setBudgetEstimate] = useState("");
  const [missing, setMissing] = useState<"dates" | "destination" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // A chosen cover or destination that is still loading. Submitting now would drop
  // it, and its late result would turn a retry of this trip into a new request.
  const [coverPending, setCoverPending] = useState(false);
  const [destinationPending, setDestinationPending] = useState(false);
  const choicePending = coverPending || destinationPending;

  // -------- Destination State --------
  const [pickerValue, setPickerValue] = useState<DestinationPickerValue | null>(null);
  const [rawDestination, setRawDestination] = useState("");

  // -------- Cover Image State --------
  const [newCoverUrl, setNewCoverUrl] = useState("");

  /**
   * Called when the user commits a selection from the dropdown.
   * Called with null when the user edits the input after a committed selection.
   */
  const handlePickerChange = useCallback((value: DestinationPickerValue | null) => {
    setPickerValue(value);
  }, []);

  function handleCurrencyChange(nextCurrencyCode: string) {
    setCurrencyCode(nextCurrencyCode);
    setBudgetEstimate((currentBudgetEstimate) =>
      normalizeBudgetInputForCurrencyChange(currentBudgetEstimate, nextCurrencyCode),
    );
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading || choicePending) return;
    setError(null);
    setMissing(null);

    if (!startDate || !endDate) {
      setMissing("dates");
      document.getElementById(!startDate ? "start_date" : "end_date")?.focus();
      return;
    }

    const destination = pickerValue?.destination ?? rawDestination;
    if (!destination.trim()) {
      setMissing("destination");
      document.getElementById("destination")?.focus();
      return;
    }

    const form = new FormData(e.currentTarget);
    const description = (form.get("description") as string | null) ?? "";
    if (isTripDescriptionTooLong(description)) {
      setError(`Description must be ${TRIP_DESCRIPTION_MAX_LENGTH} characters or fewer.`);
      return;
    }

    setLoading(true);

    const submittedBudgetEstimate = budgetInputToPayload(budgetEstimate, currencyCode);
    const payload: CreateTripPayload = {
      name:        (form.get("name") as string | null) ?? "",
      destination,
      start_date:  startDate,
      end_date:    endDate,
      description: description || undefined,
      currency_code: currencyCode,
      ...(submittedBudgetEstimate && { budget_estimate: submittedBudgetEstimate }),
      ...(pickerValue && {
        destination_provider:     pickerValue.destination_provider,
        destination_provider_id:  pickerValue.destination_provider_id,
        destination_lat:          pickerValue.destination_lat,
        destination_lng:          pickerValue.destination_lng,
        destination_country_code: pickerValue.destination_country_code,
      }),
      cover_image_url: newCoverUrl,
      timezone,
    };

    try {
      // Resubmitting the same details after a lost response returns the first trip.
      const res = await bffCreateTrip(payload, retryKey.take(JSON.stringify(payload)));
      retryKey.settle();
      router.push(`/trips/${res.trip.id}`);
    } catch (err) {
      retryKey.settle(err);
      setError("Failed to create trip. Please check your inputs and try again.");
    } finally {
      setLoading(false);
    }
  }

  const endMinDate = startDate ? new Date(startDate + "T00:00:00") : undefined;
  const missingDates = missing === "dates" && (!startDate || !endDate);
  const missingDestination = missing === "destination" && !(pickerValue?.destination ?? rawDestination).trim();

  return (
    <form onSubmit={handleSubmit} className="space-y-5 [&_button]:min-h-11 [&_button[aria-invalid=true]]:border-destructive [&_input]:min-h-11 [&_select]:min-h-11 [&_textarea]:min-h-24">
      <div className="space-y-1.5">
        <Label htmlFor="name">Trip name *</Label>
        <Input id="name" name="name" placeholder="Summer Trip 2026" required />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="destination">Destination *</Label>
        <DestinationPicker
          id="destination"
          errorId={missingDestination ? "destination-error" : undefined}
          onChange={handlePickerChange}
          onRawInputChange={setRawDestination}
          onSelectionPendingChange={setDestinationPending}
        />
        {missingDestination && (
          <p id="destination-error" role="alert" className="text-sm text-destructive">Please enter a destination.</p>
        )}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="start_date">Start date *</Label>
          <DatePicker
            id="start_date"
            errorId={missingDates && !startDate ? "date-error" : undefined}
            value={startDate}
            onChange={setStartDate}
            placeholder="Pick start date"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="end_date">End date *</Label>
          <DatePicker
            id="end_date"
            errorId={missingDates && !endDate ? "date-error" : undefined}
            value={endDate}
            onChange={setEndDate}
            placeholder="Pick end date"
            minDate={endMinDate}
          />
        </div>
      </div>
      {missingDates && (
        <p id="date-error" role="alert" className="text-sm text-destructive">Please select both start and end dates.</p>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="timezone">Trip timezone *</Label>
        <TimezonePicker
          id="timezone"
          value={timezone}
          onChange={setTimezone}
          required
        />
      </div>
      <div className="grid gap-4 border-t pt-5 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
        <div className="space-y-1.5">
          <Label htmlFor="currency_code">Currency</Label>
          <CurrencySelect
            id="currency_code"
            value={currencyCode}
            onChange={handleCurrencyChange}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="budget_estimate">Budget estimate</Label>
          <BudgetEstimateInput
            id="budget_estimate"
            value={budgetEstimate}
            currencyCode={currencyCode}
            onChange={setBudgetEstimate}
          />
        </div>
      </div>
      <CoverImagePicker coverUrl={newCoverUrl} onChange={setNewCoverUrl} onPendingChange={setCoverPending} />
      <TripDescriptionField />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-3 border-t pt-5 sm:justify-end">
        <Button asChild variant="outline" className="min-h-11 flex-1 sm:flex-none">
          <Link href="/">Cancel</Link>
        </Button>
        <Button type="submit" className="min-h-11 flex-1 sm:flex-none" disabled={loading || choicePending}>
          {loading ? "Creating…"
            : coverPending ? "Waiting for cover…"
            : destinationPending ? "Checking destination…"
            : "Create trip"}
        </Button>
      </div>
    </form>
  );
}
