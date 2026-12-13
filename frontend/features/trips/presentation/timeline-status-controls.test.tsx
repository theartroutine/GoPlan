import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { TimelineActivityNode } from "@/features/trips/presentation/timeline-activity-node";
import { buildTimelineActivity } from "@/features/trips/presentation/timeline-test-helpers";

describe("TimelineActivityNode operational controls", () => {
  it("renders in-progress status as a pill menu", () => {
    const onStatusChange = vi.fn();
    render(
      <TimelineActivityNode
        activity={buildTimelineActivity({
          status: "IN_PROGRESS",
          capabilities: { can_edit: false, can_delete: false, can_update_status: true },
        })}
        onStatusChange={onStatusChange}
      />,
    );

    fireEvent.keyDown(screen.getByRole("button", { name: /change status/i }), {
      key: "Enter",
      code: "Enter",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: /mark done/i }));

    expect(onStatusChange).toHaveBeenCalledWith("DONE");
  });

  it("does not render status controls when status updates are not allowed", () => {
    render(
      <TimelineActivityNode
        activity={buildTimelineActivity({
          capabilities: { can_edit: false, can_delete: false, can_update_status: false },
        })}
        onStatusChange={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "Start activity" })).toBeNull();
  });

  it("mutes done activities", () => {
    render(<TimelineActivityNode activity={buildTimelineActivity({ status: "DONE" })} />);
    expect(screen.getByText("Sample activity").closest("[data-status='DONE']")).toBeTruthy();
  });

  it("renders flexible activities with a schedule label", () => {
    render(
      <TimelineActivityNode
        activity={buildTimelineActivity({
          time_mode: "FLEXIBLE",
          start_time: null,
          end_time: null,
        })}
      />,
    );

    expect(screen.getByText("Flexible")).not.toBeNull();
  });

  it("renders Everyone as an activity assignee detail", () => {
    render(
      <TimelineActivityNode
        activity={buildTimelineActivity({
          assignee_scope: "EVERYONE",
          assignee: null,
        })}
      />,
    );

    expect(screen.getByText("Assigned to")).not.toBeNull();
    expect(screen.getByText("Everyone")).not.toBeNull();
  });

  it("keeps supplied actions inside the activity card", () => {
    render(
      <TimelineActivityNode
        activity={buildTimelineActivity()}
        actions={<button type="button">Edit Sample activity</button>}
      />,
    );

    const card = screen.getByText("Sample activity").closest("[data-status='UPCOMING']");
    const action = screen.getByRole("button", { name: "Edit Sample activity" });

    expect(card?.contains(action)).toBe(true);
  });

  it("distinguishes the destination from the meeting point even when a note repeats one", () => {
    const coffee = buildTimelineActivity({
      title: "Cà phê sáng", meeting_point: "Nhà Minh", note: "Nhà Minh",
      location: { location_mode: "MANUAL", location_label: "Faifo Coffee", location_note: "Upstairs", place: null, open_url: null },
    });
    const view = render(<TimelineActivityNode activity={coffee} />);
    expect(screen.getByText("Destination").parentElement).toHaveTextContent("Faifo Coffee");
    expect(screen.getByText("Meet at").parentElement).toHaveTextContent("Nhà Minh");
    expect(screen.getByText("Faifo Coffee").compareDocumentPosition(screen.getByText("Meet at"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByText("Upstairs")).toBeVisible();
    view.rerender(<TimelineActivityNode activity={{ ...coffee, meeting_point: " FAIFO   Coffee " }} />);
    expect(screen.queryByText("Meet at")).toBeNull();
    expect(screen.getByText("Faifo Coffee")).toBeVisible();
    view.rerender(<TimelineActivityNode activity={{ ...coffee, location: { ...coffee.location, location_label: "" } }} />);
    expect(screen.queryByText("Destination")).toBeNull();
    expect(screen.getByText("Meet at").parentElement).toHaveTextContent("Nhà Minh");
  });

  it("shows a phone without a contact name and never dials an ambiguous value", () => {
    const phone = (contact_phone: string) => (
      <TimelineActivityNode activity={buildTimelineActivity({ contact_phone })} />
    );
    const view = render(phone("+84 90 123 4567"));
    expect(screen.getByRole("link", { name: /Call/ })).toHaveAttribute("href", "tel:+84901234567");
    expect(screen.getByText("+84 90 123 4567")).toBeVisible();
    view.rerender(phone("123 / 456"));
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("123 / 456")).toBeVisible();
    view.rerender(phone(""));
    expect(screen.queryByText("Contact")).toBeNull();
  });

  it("shows contact details immediately and reveals the booking reference on request", async () => {
    render(
      <TimelineActivityNode
        activity={buildTimelineActivity({
          note: "Bring ID card",
          meeting_point: "Main gate",
          contact_name: "Homestay host",
          contact_phone: "0900000000",
          booking_reference: "HS-204",
          external_link: "https://example.com/booking/HS-204",
          location: {
            location_mode: "STRUCTURED",
            location_label: "Gate B Bus Station",
            location_note: "Across from Gate B",
            open_url: "https://share.here.com/l/11.941,108.44,gate-b-bus-station",
            place: {
              provider: "here",
              provider_id: "here:place:gate-b",
              title: "Gate B Bus Station",
              address: "Da Lat",
              lat: 11.941,
              lng: 108.44,
            },
          },
        })}
      />,
    );

    expect(screen.getByText("Bring ID card")).not.toBeNull();
    expect(screen.getByText("Main gate")).not.toBeNull();
    expect(screen.queryByText("HS-204")).toBeNull();
    expect(screen.getByText("Homestay host")).toBeVisible();
    expect(screen.getByText("0900000000")).toBeVisible();
    expect(screen.getByRole("link", { name: /Call Homestay host/ })).toHaveAttribute("href", "tel:0900000000");
    fireEvent.click(screen.getByRole("button", { name: "Booking details" }));
    expect(await screen.findByRole("dialog", { name: "Booking details" })).toBeVisible();
    expect(screen.getByText("HS-204")).not.toBeNull();
    expect(screen.getByRole("link", { name: "Open link" }).getAttribute("href")).toBe(
      "https://example.com/booking/HS-204",
    );
    expect(screen.getByRole("link", { name: "Open directions to Gate B Bus Station" }).getAttribute("href")).toBe(
      "https://share.here.com/l/11.941,108.44,gate-b-bus-station",
    );
  });
});
