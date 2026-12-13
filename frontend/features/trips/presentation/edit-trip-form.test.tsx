import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const routerPush = vi.hoisted(() => vi.fn());
const tripsApiMock = vi.hoisted(() => ({
  bffUpdateTrip: vi.fn(),
  extractBffErrorDetail: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: routerPush,
  }),
}));

vi.mock("@/features/trips/infrastructure/trips-api", () => tripsApiMock);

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
      response: { status: 409, data: { error_code: "TRIP_CURRENCY_LOCKED" } },
    });
    tripsApiMock.extractBffErrorDetail.mockReturnValueOnce("Currency is locked.");
    const refresh = renderTrip();
    const name = screen.getByLabelText(/trip name/i);
    fireEvent.change(name, { target: { value: "New trip name" } });
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    expect(await screen.findByText("Currency is locked.")).toBeInTheDocument();
    expect(name).toHaveValue("New trip name");
    expect(refresh).not.toHaveBeenCalled();
    expect(routerPush).not.toHaveBeenCalled();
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
