import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const routerPush = vi.hoisted(() => vi.fn());
const tripsApiMock = vi.hoisted(() => ({
  bffUpdateTrip: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: routerPush,
  }),
}));

vi.mock("@/features/trips/infrastructure/trips-api", () => tripsApiMock);

import type { TripDetail, UpdateTripPayload } from "@/features/trips/domain/types";
import { EditTripForm } from "@/features/trips/presentation/edit-trip-form";

describe("EditTripForm", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    tripsApiMock.bffUpdateTrip.mockRejectedValue(new Error("backend validation failed"));
  });

  function renderTrip() {
    const onRefresh = vi.fn();
    render(
      <EditTripForm
        onRefresh={onRefresh}
        trip={{
          id: "trip-1",
          name: "Summer Trip",
          destination: "Da Nang",
          destination_provider: "",
          destination_provider_id: "",
          destination_lat: null,
          destination_lng: null,
          destination_country_code: "",
          cover_image_url: "",
          start_date: "2026-06-01",
          end_date: "2026-06-05",
          description: "",
          status: "PLANNING",
          currency_code: "VND",
          timezone: "Asia/Ho_Chi_Minh",
          budget_estimate: null,
          cancelled_at: null,
          updated_at: "2026-04-20T00:00:00Z",
          created_at: "2026-04-20T00:00:00Z",
        }}
      />,
    );

    return onRefresh;
  }

  it("refreshes when the trip becomes terminal while editing", async () => {
    tripsApiMock.bffUpdateTrip.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 409, data: { error_code: "TRIP_TERMINAL" } },
    });
    const refresh = renderTrip();
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(refresh).toHaveBeenCalledWith();
    expect(routerPush).not.toHaveBeenCalled();
  });

  it("keeps unsaved edits when only the currency is locked", async () => {
    tripsApiMock.bffUpdateTrip.mockRejectedValueOnce({
      isAxiosError: true,
      response: {
        status: 409,
        data: { error_code: "TRIP_CURRENCY_LOCKED", detail: "Currency is locked." },
      },
    });
    const refresh = renderTrip();
    const name = screen.getByLabelText(/trip name/i);
    fireEvent.change(name, { target: { value: "New trip name" } });
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    expect(await screen.findByText("Currency is locked.")).toBeInTheDocument();
    expect(name).toHaveValue("New trip name");
    expect(refresh).not.toHaveBeenCalled();
    expect(routerPush).not.toHaveBeenCalled();
  });

  describe("when another session saves while the form is open", () => {
    const opened: TripDetail = {
      id: "trip-1", name: "Summer Trip", destination: "Hue",
      destination_provider: "here", destination_provider_id: "here:hue",
      destination_lat: null, destination_lng: null, destination_country_code: "VN", cover_image_url: "",
      start_date: "2026-06-01", end_date: "2026-06-05", description: "Old plans", status: "PLANNING",
      currency_code: "VND", timezone: "Asia/Ho_Chi_Minh", budget_estimate: "1000.00",
      cancelled_at: null, updated_at: "2026-04-20T00:00:00Z", created_at: "2026-04-20T00:00:00Z",
    };
    const newer: TripDetail = {
      ...opened, name: "Autumn Trip", destination: "Hoi An", destination_provider_id: "here:hoian",
      start_date: "2026-09-01", end_date: "2026-09-05", description: "New plans",
      currency_code: "USD", timezone: "Asia/Tokyo", budget_estimate: "9000.00",
    };
    const save = () => fireEvent.click(screen.getByRole("button", { name: /save changes/i }));

    it.each([
      ["name", /trip name/i, "My title", { name: "My title" }],
      ["description", /description/i, "My plans", { description: "My plans" }],
    ])("sends only the edited %s", async (_field, label, value, payload) => {
      tripsApiMock.bffUpdateTrip.mockResolvedValueOnce({ trip: { id: "trip-1" } });
      const { rerender } = render(<EditTripForm trip={opened} />);
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
      rerender(<EditTripForm trip={newer} />);
      save();
      await waitFor(() => expect(tripsApiMock.bffUpdateTrip).toHaveBeenCalledExactlyOnceWith("trip-1", payload));
    });

    describe("switching only the currency from USD to VND", () => {
      const usd = (budget: string | null): TripDetail => ({ ...opened, currency_code: "USD", budget_estimate: budget });
      const currency = (value: string) =>
        fireEvent.change(screen.getByLabelText(/currency/i), { target: { value } });
      const budget = (value: string) =>
        fireEvent.change(screen.getByLabelText(/budget estimate/i), { target: { value } });
      const saves = (payload: UpdateTripPayload) =>
        waitFor(() => expect(tripsApiMock.bffUpdateTrip).toHaveBeenCalledExactlyOnceWith("trip-1", payload));

      beforeEach(() => tripsApiMock.bffUpdateTrip.mockResolvedValue({ trip: { id: "trip-1" } }));

      it.each([
        ["100.00", { currency_code: "VND" }],
        // Django rejects a fractional budget in VND, so the shown amount must go too.
        ["12.50", { currency_code: "VND", budget_estimate: "12" }],
      ])("converts an unchanged budget of %s", async (amount, payload) => {
        render(<EditTripForm trip={usd(amount)} />);
        currency("VND");
        save();
        await saves(payload);
      });

      it("restores the original amount when the currency is switched back", () => {
        render(<EditTripForm trip={usd("12.50")} />);
        currency("VND");
        currency("USD");
        expect(screen.getByLabelText(/budget estimate/i)).toHaveValue("12.50");
      });

      // The last value is what the captain then enters after reviewing the newer budget.
      it.each([
        ["9000.00", "9000", "9000"],
        ["9000.00", "0", "0"],
        ["9000.00", "", null],
      ])("asks for a decision when another session saved %s, then sends %j", async (newerBudget, entered, sent) => {
        const { rerender } = render(<EditTripForm trip={usd("12.50")} />);
        currency("VND");
        rerender(<EditTripForm trip={usd(newerBudget)} />);
        save();
        expect(await screen.findByText(/changed the budget to 9,000 USD/i)).toBeInTheDocument();
        expect(tripsApiMock.bffUpdateTrip).not.toHaveBeenCalled();
        budget(entered);
        save();
        await saves({ currency_code: "VND", budget_estimate: sent });
      });

      it("leaves the budget alone when the other session already switched to VND", async () => {
        const { rerender } = render(<EditTripForm trip={usd("12.50")} />);
        currency("VND");
        rerender(<EditTripForm trip={{ ...usd("9000.00"), currency_code: "VND" }} />);
        save();
        await saves({ currency_code: "VND" });
      });
    });

    it("does not save an amount under a currency it was not entered in", async () => {
      tripsApiMock.bffUpdateTrip.mockResolvedValueOnce({ trip: { id: "trip-1" } });
      const { rerender } = render(<EditTripForm trip={opened} />);
      fireEvent.change(screen.getByLabelText(/budget estimate/i), { target: { value: "5000000" } });
      rerender(<EditTripForm trip={newer} />);
      save();
      expect(await screen.findByText(/this trip now uses USD/i)).toBeInTheDocument();
      expect(tripsApiMock.bffUpdateTrip).not.toHaveBeenCalled();

      fireEvent.change(screen.getByLabelText(/currency/i), { target: { value: "USD" } });
      fireEvent.change(screen.getByLabelText(/budget estimate/i), { target: { value: "200" } });
      save();
      await waitFor(() => expect(tripsApiMock.bffUpdateTrip).toHaveBeenCalledExactlyOnceWith("trip-1", {
        currency_code: "USD", budget_estimate: "200",
      }));
    });
  });

  it("blocks submission when destination is cleared", async () => {
    renderTrip();
    const destinationInput = screen.getByLabelText(/destination/i);

    fireEvent.change(destinationInput, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));

    expect(destinationInput.getAttribute("required")).toBe("");
    expect(tripsApiMock.bffUpdateTrip).not.toHaveBeenCalled();
    expect(routerPush).not.toHaveBeenCalled();
  });

  it("formats VND budget input and sends budget estimate when updating a trip", async () => {
    tripsApiMock.bffUpdateTrip.mockResolvedValueOnce({ trip: { id: "trip-1" } });
    const onRefresh = vi.fn().mockResolvedValue(undefined);

    render(
      <EditTripForm
        onRefresh={onRefresh}
        trip={{
          id: "trip-1",
          name: "Summer Trip",
          destination: "Da Nang",
          destination_provider: "",
          destination_provider_id: "",
          destination_lat: null,
          destination_lng: null,
          destination_country_code: "",
          cover_image_url: "",
          start_date: "2026-06-01",
          end_date: "2026-06-05",
          description: "",
          status: "PLANNING",
          currency_code: "VND",
          timezone: "Asia/Ho_Chi_Minh",
          budget_estimate: "3000000.00",
          cancelled_at: null,
          updated_at: "2026-04-20T00:00:00Z",
          created_at: "2026-04-20T00:00:00Z",
        }}
      />,
    );

    expect((screen.getByLabelText(/budget estimate/i) as HTMLInputElement).value).toBe("3.000.000");

    fireEvent.change(screen.getByLabelText(/budget estimate/i), {
      target: { value: "5000000" },
    });

    expect((screen.getByLabelText(/budget estimate/i) as HTMLInputElement).value).toBe("5.000.000");

    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));

    await waitFor(() => {
      expect(tripsApiMock.bffUpdateTrip).toHaveBeenCalledWith(
        "trip-1",
        expect.objectContaining({
          budget_estimate: "5000000",
        }),
      );
    });
    await waitFor(() => {
      expect(onRefresh).toHaveBeenCalledExactlyOnceWith({ background: true });
    });
    expect(routerPush).toHaveBeenCalledWith("/trips/trip-1/overview");
    expect(onRefresh.mock.invocationCallOrder[0]).toBeLessThan(routerPush.mock.invocationCallOrder[0]);
  });

  it("sends currency code when updating a trip currency", async () => {
    tripsApiMock.bffUpdateTrip.mockResolvedValueOnce({ trip: { id: "trip-1" } });

    render(
      <EditTripForm
        trip={{
          id: "trip-1",
          name: "Summer Trip",
          destination: "Da Nang",
          destination_provider: "",
          destination_provider_id: "",
          destination_lat: null,
          destination_lng: null,
          destination_country_code: "",
          cover_image_url: "",
          start_date: "2026-06-01",
          end_date: "2026-06-05",
          description: "",
          status: "PLANNING",
          currency_code: "VND",
          timezone: "Asia/Ho_Chi_Minh",
          budget_estimate: "3000000.00",
          cancelled_at: null,
          updated_at: "2026-04-20T00:00:00Z",
          created_at: "2026-04-20T00:00:00Z",
        }}
      />,
    );

    fireEvent.change(screen.getByLabelText(/currency/i), {
      target: { value: "USD" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));

    await waitFor(() => {
      expect(tripsApiMock.bffUpdateTrip).toHaveBeenCalledWith(
        "trip-1",
        expect.objectContaining({
          currency_code: "USD",
        }),
      );
    });
  });

  it("recommends timezone options while editing a trip", () => {
    render(
      <EditTripForm
        trip={{
          id: "trip-1",
          name: "Summer Trip",
          destination: "Da Nang",
          destination_provider: "",
          destination_provider_id: "",
          destination_lat: null,
          destination_lng: null,
          destination_country_code: "",
          cover_image_url: "",
          start_date: "2026-06-01",
          end_date: "2026-06-05",
          description: "",
          status: "PLANNING",
          currency_code: "VND",
          timezone: "Asia/Ho_Chi_Minh",
          budget_estimate: "3000000.00",
          cancelled_at: null,
          updated_at: "2026-04-20T00:00:00Z",
          created_at: "2026-04-20T00:00:00Z",
        }}
      />,
    );

    fireEvent.change(screen.getByLabelText(/trip timezone/i), {
      target: { value: "Tokyo" },
    });

    expect(screen.getByRole("option", { name: "Asia/Tokyo" })).toBeTruthy();
  });

  it("limits edited trip description to the overview-safe length", () => {
    render(
      <EditTripForm
        trip={{
          id: "trip-1",
          name: "Summer Trip",
          destination: "Da Nang",
          destination_provider: "",
          destination_provider_id: "",
          destination_lat: null,
          destination_lng: null,
          destination_country_code: "",
          cover_image_url: "",
          start_date: "2026-06-01",
          end_date: "2026-06-05",
          description: "Short note",
          status: "PLANNING",
          currency_code: "VND",
          timezone: "Asia/Ho_Chi_Minh",
          budget_estimate: "3000000.00",
          cancelled_at: null,
          updated_at: "2026-04-20T00:00:00Z",
          created_at: "2026-04-20T00:00:00Z",
        }}
      />,
    );

    const description = screen.getByLabelText(/description/i);

    expect(description).toHaveAttribute("maxLength", "180");
    expect(screen.getByText("10/180 characters")).toBeInTheDocument();
  });
});
