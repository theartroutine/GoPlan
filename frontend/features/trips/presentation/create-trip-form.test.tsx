import * as React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const routerPush = vi.hoisted(() => vi.fn());
const tripsApiMock = vi.hoisted(() => ({
  bffCreateTrip: vi.fn(),
  bffUploadTripCover: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: routerPush,
  }),
}));

vi.mock("@/features/trips/infrastructure/trips-api", () => tripsApiMock);

vi.mock("@/features/trips/presentation/destination-picker", () => ({
  DestinationPicker({
    id,
    onRawInputChange,
    required,
  }: {
    id?: string;
    onRawInputChange?: (text: string) => void;
    required?: boolean;
  }) {
    return (
      <input
        id={id}
        role="combobox"
        aria-controls="destination-listbox"
        aria-expanded="false"
        required={required}
        onChange={(event: React.ChangeEvent<HTMLInputElement>) => {
          onRawInputChange?.(event.target.value);
        }}
      />
    );
  },
}));

vi.mock("@/shared/ui/date-picker", () => ({
  DatePicker({
    id,
    value,
    onChange,
  }: {
    id?: string;
    value?: string;
    onChange: (date: string | undefined) => void;
  }) {
    return (
      <input
        id={id}
        type="date"
        value={value ?? ""}
        onChange={(event: React.ChangeEvent<HTMLInputElement>) => {
          onChange(event.target.value || undefined);
        }}
      />
    );
  },
}));

import { CreateTripForm } from "@/features/trips/presentation/create-trip-form";

describe("CreateTripForm", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    tripsApiMock.bffCreateTrip.mockResolvedValue({ trip: { id: "trip-1" } });
  });

  it("shows a cancel link back to the trips dashboard", () => {
    render(<CreateTripForm />);

    const cancelLink = screen.getByRole("link", { name: /cancel/i });

    expect(cancelLink.getAttribute("href")).toBe("/");
  });

  it("formats VND budget input and sends the default VND currency when creating a trip", async () => {
    render(<CreateTripForm />);

    fireEvent.change(screen.getByLabelText(/trip name/i), {
      target: { value: "Summer Trip" },
    });
    fireEvent.change(screen.getByLabelText(/destination/i), {
      target: { value: "Da Nang" },
    });
    fireEvent.change(screen.getByLabelText(/start date/i), {
      target: { value: "2026-06-01" },
    });
    fireEvent.change(screen.getByLabelText(/end date/i), {
      target: { value: "2026-06-05" },
    });
    fireEvent.change(screen.getByLabelText(/budget estimate/i), {
      target: { value: "1000" },
    });

    expect((screen.getByLabelText(/budget estimate/i) as HTMLInputElement).value).toBe("1.000");

    fireEvent.click(screen.getByRole("button", { name: /create trip/i }));

    await waitFor(() => {
      expect(tripsApiMock.bffCreateTrip).toHaveBeenCalledWith(
        expect.objectContaining({
          currency_code: "VND",
          budget_estimate: "1000",
        }),
        expect.any(String),
      );
    });
  });

  it.each(["JPY", "KRW"])("suggests a whole-number budget for %s", (currency) => {
    render(<CreateTripForm />);
    fireEvent.change(screen.getByLabelText(/currency/i), { target: { value: currency } });
    const budget = screen.getByLabelText(/budget estimate/i);
    expect(budget).toHaveAttribute("placeholder", "e.g. 500");
    expect(budget).toHaveAttribute("inputmode", "numeric");
  });

  it("sends the selected currency when creating a trip", async () => {
    render(<CreateTripForm />);

    fireEvent.change(screen.getByLabelText(/trip name/i), {
      target: { value: "Summer Trip" },
    });
    fireEvent.change(screen.getByLabelText(/destination/i), {
      target: { value: "Da Nang" },
    });
    fireEvent.change(screen.getByLabelText(/start date/i), {
      target: { value: "2026-06-01" },
    });
    fireEvent.change(screen.getByLabelText(/end date/i), {
      target: { value: "2026-06-05" },
    });
    fireEvent.change(screen.getByLabelText(/currency/i), {
      target: { value: "USD" },
    });
    fireEvent.change(screen.getByLabelText(/budget estimate/i), {
      target: { value: "1000.50" },
    });

    expect((screen.getByLabelText(/budget estimate/i) as HTMLInputElement).value).toBe("1000.50");

    fireEvent.click(screen.getByRole("button", { name: /create trip/i }));

    await waitFor(() => {
      expect(tripsApiMock.bffCreateTrip).toHaveBeenCalledWith(
        expect.objectContaining({
          currency_code: "USD",
          budget_estimate: "1000.50",
        }),
        expect.any(String),
      );
    });
  });

  it("resubmits the same trip with the same retry key after a timeout", async () => {
    tripsApiMock.bffCreateTrip
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 504 } })
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 400 } });
    render(<CreateTripForm />);
    fireEvent.change(screen.getByLabelText(/trip name/i), { target: { value: "Summer Trip" } });
    fireEvent.change(screen.getByLabelText(/destination/i), { target: { value: "Da Nang" } });
    fireEvent.change(screen.getByLabelText(/start date/i), { target: { value: "2026-06-01" } });
    fireEvent.change(screen.getByLabelText(/end date/i), { target: { value: "2026-06-05" } });
    const submit = screen.getByRole("button", { name: /create trip/i });

    fireEvent.click(submit);
    await waitFor(() => expect(tripsApiMock.bffCreateTrip).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() => expect(tripsApiMock.bffCreateTrip).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() => expect(routerPush).toHaveBeenCalledWith("/trips/trip-1"));

    const keys = tripsApiMock.bffCreateTrip.mock.calls.map(([, key]) => key);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
    // A 400 is a final answer, so the next attempt is a new action.
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("recommends timezone options while creating a trip", () => {
    render(<CreateTripForm />);

    fireEvent.change(screen.getByLabelText(/trip timezone/i), {
      target: { value: "Tokyo" },
    });

    expect(screen.getByRole("option", { name: "Asia/Tokyo" })).toBeTruthy();
  });

  it("limits trip description to the overview-safe length", () => {
    render(<CreateTripForm />);

    const description = screen.getByLabelText(/description/i);

    expect(description).toHaveAttribute("maxLength", "180");
    expect(screen.getByText("0/180 characters")).toBeInTheDocument();
  });
});
