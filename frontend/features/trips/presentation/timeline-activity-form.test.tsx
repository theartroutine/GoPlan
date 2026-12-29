import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TimelineActivityForm } from "@/features/trips/presentation/timeline-activity-form";
import { bffCreateTimelineCustomType } from "@/features/trips/infrastructure/trips-api";
import { TimelineActivityModal } from "./timeline-activity-modal";
import { buildTimelineActivity } from "./timeline-test-helpers";
import {
  bffLookupLocation,
  bffSuggestLocations,
} from "@/features/trips/infrastructure/location-search-api";
import type {
  TimelineCustomTypeMeta,
  TimelineSystemTypeMeta,
  TripMemberItem,
} from "@/features/trips/domain/types";

vi.mock("@/features/trips/infrastructure/location-search-api", () => ({
  bffLookupLocation: vi.fn(),
  bffSuggestLocations: vi.fn(),
}));
vi.mock("@/features/trips/infrastructure/trips-api", () => ({
  bffCreateTimelineCustomType: vi.fn(),
}));

const SYSTEM_TYPES: TimelineSystemTypeMeta[] = [
  { code: "TRANSPORTATION", label: "Transportation", color_token: "sky", icon_key: "bus" },
  { code: "OTHER", label: "Other", color_token: "slate", icon_key: "tag" },
];

const CUSTOM_TYPES: TimelineCustomTypeMeta[] = [];

const MEMBERS: TripMemberItem[] = [
  {
    membership_id: "m1",
    user: {
      id: "user-1",
      display_name: "Linh",
      identify_tag: "linh#ABC123",
      avatar_url: null,
    },
    role: "MEMBER",
    joined_at: "2026-04-01",
  },
];

describe("TimelineActivityForm", () => {
  beforeEach(() => {
    vi.mocked(bffLookupLocation).mockReset();
    vi.mocked(bffSuggestLocations).mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("blocks submission when title is blank", () => {
    const onSubmit = vi.fn();
    render(
      <TimelineActivityForm
        members={MEMBERS}
        systemTypes={SYSTEM_TYPES}
        customTypes={CUSTOM_TYPES}
        onCancel={() => {}}
        onSubmit={onSubmit}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /add activity/i }));
    expect(screen.getByRole("alert")).toHaveTextContent("Title is required.");
    expect(screen.getByLabelText(/Title/)).toHaveFocus();
    expect(screen.getByLabelText(/Title/)).toHaveAccessibleDescription("Title is required.");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("submits a valid AT_TIME activity payload", () => {
    const onSubmit = vi.fn();
    render(
      <TimelineActivityForm
        members={MEMBERS}
        systemTypes={SYSTEM_TYPES}
        customTypes={CUSTOM_TYPES}
        onCancel={() => {}}
        onSubmit={onSubmit}
      />,
    );
    fireEvent.change(screen.getByLabelText(/title/i), { target: { value: "Bus to Da Lat" } });
    fireEvent.change(screen.getByLabelText(/start time/i), { target: { value: "06:30" } });
    fireEvent.click(screen.getByRole("button", { name: /add activity/i }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const payload = onSubmit.mock.calls[0][0];
    expect(payload.title).toBe("Bus to Da Lat");
    expect(payload.time_mode).toBe("AT_TIME");
    expect(payload.start_time).toBe("06:30:00");
    expect(payload.end_time).toBeNull();
    expect(payload.system_type).toBe("OTHER");
    expect(payload.place).toBeNull();
    expect(payload.location_mode).toBe("MANUAL");
  });

  it("submits Everyone as the activity assignee", () => {
    const onSubmit = vi.fn();
    render(
      <TimelineActivityForm
        members={MEMBERS}
        systemTypes={SYSTEM_TYPES}
        customTypes={CUSTOM_TYPES}
        onCancel={() => {}}
        onSubmit={onSubmit}
      />,
    );

    fireEvent.change(screen.getByLabelText(/title/i), { target: { value: "Meet at the beach" } });
    fireEvent.change(screen.getByLabelText(/start time/i), { target: { value: "08:30" } });
    fireEvent.keyDown(screen.getByRole("button", { name: "Assignee" }), { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Everyone" }));
    fireEvent.click(screen.getByRole("button", { name: /add activity/i }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      assignee_scope: "EVERYONE",
      assignee_user_id: null,
    });
  });

  it("tracks the checked assignee by user ID across duplicate names and member updates", async () => {
    const onSubmit = vi.fn();
    const second = {
      ...MEMBERS[0],
      membership_id: "m2",
      user: { ...MEMBERS[0].user, id: "user-2", identify_tag: "linh#DEF456" },
    };
    const props = { systemTypes: SYSTEM_TYPES, customTypes: CUSTOM_TYPES, onCancel: vi.fn(), onSubmit };
    const { rerender } = render(<TimelineActivityForm {...props} members={[...MEMBERS, second]} />);
    const assignee = screen.getByRole("button", { name: "Assignee" });
    fireEvent.keyDown(assignee, { key: "Enter" });
    expect(screen.getByRole("menuitemradio", { checked: true })).toHaveTextContent("Unassigned");
    fireEvent.keyDown(screen.getAllByRole("menuitemradio", { name: "Linh" })[1], { key: "Enter" });
    await waitFor(() => expect(assignee).toHaveFocus());

    fireEvent.keyDown(assignee, { key: "Enter" });
    const renamed = { ...second, user: { ...second.user, display_name: "Linh Nguyễn" } };
    rerender(<TimelineActivityForm {...props} members={[renamed, ...MEMBERS]} />);
    expect(screen.getByRole("menuitemradio", { checked: true })).toHaveTextContent("Linh Nguyễn");
    expect(screen.getByRole("menuitemradio", { name: "Linh" })).toHaveAttribute("aria-checked", "false");
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(assignee).toHaveFocus());

    fireEvent.change(screen.getByLabelText("Title *"), { target: { value: "Market" } });
    fireEvent.change(screen.getByLabelText("Start time *"), { target: { value: "08:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Add activity" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      assignee_scope: "USER", assignee_user_id: "user-2",
    }));
  });

  it("rejects TIME_RANGE when end is not after start", () => {
    const onSubmit = vi.fn();
    render(
      <TimelineActivityForm
        members={MEMBERS}
        systemTypes={SYSTEM_TYPES}
        customTypes={CUSTOM_TYPES}
        onCancel={() => {}}
        onSubmit={onSubmit}
      />,
    );
    fireEvent.change(screen.getByLabelText(/title/i), { target: { value: "Hike" } });
    fireEvent.click(screen.getByRole("radio", { name: "Time range" }));
    fireEvent.change(screen.getByLabelText(/start time/i), { target: { value: "10:00" } });
    fireEvent.change(screen.getByLabelText(/end time/i), { target: { value: "09:00" } });
    fireEvent.click(screen.getByRole("button", { name: /add activity/i }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText(/end time must be after start time/i)).toBeTruthy();
    expect(screen.getByLabelText("End time *")).toHaveFocus();
    expect(screen.getByLabelText("End time *")).toHaveAccessibleDescription("End time must be after start time.");
  });

  it("submits FLEXIBLE without times or reminders", () => {
    const onSubmit = vi.fn();
    render(
      <TimelineActivityForm
        members={MEMBERS}
        systemTypes={SYSTEM_TYPES}
        customTypes={CUSTOM_TYPES}
        onCancel={() => {}}
        onSubmit={onSubmit}
      />,
    );

    fireEvent.change(screen.getByLabelText(/title/i), { target: { value: "Free coffee stop" } });
    fireEvent.click(screen.getByRole("radio", { name: "Flexible" }));
    fireEvent.click(screen.getByRole("button", { name: /add activity/i }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      time_mode: "FLEXIBLE",
      start_time: null,
      end_time: null,
      reminder_offsets_minutes: [],
    });
  });

  it("clears reminders when switching from AT_TIME to ALL_DAY", () => {
    const onSubmit = vi.fn();
    render(
      <TimelineActivityForm
        members={MEMBERS}
        systemTypes={SYSTEM_TYPES}
        customTypes={CUSTOM_TYPES}
        onCancel={() => {}}
        onSubmit={onSubmit}
      />,
    );

    fireEvent.change(screen.getByLabelText(/title/i), { target: { value: "Museum day" } });
    fireEvent.change(screen.getByLabelText(/start time/i), { target: { value: "09:00" } });
    fireEvent.click(screen.getByText("More Details"));
    fireEvent.click(screen.getByRole("button", { name: "30m" }));
    fireEvent.click(screen.getByRole("radio", { name: "All day" }));
    fireEvent.click(screen.getByRole("button", { name: /add activity/i }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      time_mode: "ALL_DAY",
      start_time: null,
      end_time: null,
      reminder_offsets_minutes: [],
    });
  });

  it("uses location search lookup for structured location payloads", async () => {
    vi.mocked(bffSuggestLocations).mockResolvedValue([
      {
        provider: "here",
        provider_id: "here:place:1",
        title: "Ho Xuan Huong",
        subtitle: "Da Lat, Lam Dong",
      },
    ]);
    vi.mocked(bffLookupLocation).mockResolvedValue({
      destination: "Ho Xuan Huong, Da Lat, Lam Dong",
      destination_provider: "here",
      destination_provider_id: "here:place:1",
      destination_lat: 11.940298,
      destination_lng: 108.458397,
      destination_country_code: "VN",
    });
    const onSubmit = vi.fn();
    render(
      <TimelineActivityForm
        members={MEMBERS}
        systemTypes={SYSTEM_TYPES}
        customTypes={CUSTOM_TYPES}
        onCancel={() => {}}
        onSubmit={onSubmit}
      />,
    );

    fireEvent.change(screen.getByLabelText(/title/i), { target: { value: "Coffee stop" } });
    fireEvent.change(screen.getByLabelText(/start time/i), { target: { value: "08:00" } });

    fireEvent.change(screen.getByLabelText("Location"), {
      target: { value: "Ho Xuan" },
    });
    await waitFor(() => {
      expect(bffSuggestLocations).toHaveBeenCalledWith("Ho Xuan", expect.any(AbortSignal));
    });

    fireEvent.mouseDown(await screen.findByText("Ho Xuan Huong"));
    await waitFor(() => expect(bffLookupLocation).toHaveBeenCalledWith("here:place:1", expect.any(AbortSignal)));

    fireEvent.click(screen.getByRole("button", { name: /add activity/i }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const payload = onSubmit.mock.calls[0][0];
    expect(payload.location_mode).toBe("STRUCTURED");
    expect(payload.location_label).toBe("Ho Xuan Huong");
    expect(payload.place).toEqual({
      provider: "here",
      provider_id: "here:place:1",
      title: "Ho Xuan Huong",
      address: "Ho Xuan Huong, Da Lat, Lam Dong",
      lat: 11.940298,
      lng: 108.458397,
    });
  });

  it("dismisses location suggestions before the dirty draft and keeps edits when requested", async () => {
    vi.mocked(bffSuggestLocations).mockResolvedValue([
      { provider: "here", provider_id: "place-1", title: "Hội An", subtitle: "Việt Nam" },
    ]);
    const onOpenChange = vi.fn();
    const onSubmit = vi.fn();
    render(<TimelineActivityModal open mode="create" members={MEMBERS} systemTypes={SYSTEM_TYPES}
      customTypes={CUSTOM_TYPES} onOpenChange={onOpenChange} onSubmit={onSubmit} />);
    const location = screen.getByLabelText("Location");
    location.focus();
    fireEvent.change(location, { target: { value: "Hội" } });
    await screen.findByRole("listbox");
    fireEvent.keyDown(location, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(location).toHaveFocus();
    fireEvent.keyDown(location, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Keep Editing" }));
    expect(location).toHaveValue("Hội");
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("retains assigned people, reminders and optional information when saving a collapsed edit", () => {
    const onSubmit = vi.fn();
    const initial = buildTimelineActivity({
      assignee_scope: "USER", assignee: MEMBERS[0].user, meeting_point: "Gate B",
      booking_reference: "Reservation", contact_name: "Host", contact_phone: "12345",
      note: "Bring water", external_link: "https://example.test", reminder_offsets_minutes: [30],
    });
    render(<TimelineActivityForm initial={initial} members={MEMBERS} systemTypes={SYSTEM_TYPES}
      customTypes={CUSTOM_TYPES} onCancel={vi.fn()} onSubmit={onSubmit} />);
    expect(screen.getByRole("button", { name: "Assignee" })).toHaveTextContent("Linh");
    fireEvent.click(screen.getByText("More Details"));
    expect(screen.getByRole("button", { name: "30m" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(screen.getByLabelText("Location note"), { target: { value: "Behind the market" } });
    fireEvent.click(screen.getByText("More Details"));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      assignee_scope: "USER", assignee_user_id: "user-1", meeting_point: "Gate B", location_note: "Behind the market",
      booking_reference: "Reservation", contact_name: "Host", contact_phone: "12345",
      note: "Bring water", external_link: "https://example.test", reminder_offsets_minutes: [30],
    }));
  });

  it("accepts digit-only entry on a phone and validates both 24-hour clock values", () => {
    const onSubmit = vi.fn();
    render(<TimelineActivityForm members={MEMBERS} systemTypes={SYSTEM_TYPES}
      customTypes={CUSTOM_TYPES} onCancel={vi.fn()} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText("Title *"), { target: { value: "Market" } });
    fireEvent.click(screen.getByRole("radio", { name: "Time range" }));
    const start = screen.getByLabelText("Start time *");
    const end = screen.getByLabelText("End time *");
    const save = screen.getByRole("button", { name: "Add activity" });
    fireEvent.change(start, { target: { value: "24:00" } });
    fireEvent.click(save);
    expect(start).toHaveFocus();
    expect(start).toHaveAccessibleDescription("Enter a time from 00:00 to 23:59.");
    fireEvent.change(start, { target: { value: "945" } });
    fireEvent.blur(start);
    expect(start).toHaveValue("09:45");
    fireEvent.change(end, { target: { value: "1060" } });
    fireEvent.click(save);
    expect(end).toHaveFocus();
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.change(end, { target: { value: "1015" } });
    fireEvent.click(save);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      start_time: "09:45:00", end_time: "10:15:00", time_mode: "TIME_RANGE",
    }));
  });

  it("keeps the dirty activity open when dismissing a nested picker with Escape", async () => {
    const onOpenChange = vi.fn();
    render(<TimelineActivityModal open mode="create" members={MEMBERS} systemTypes={SYSTEM_TYPES}
      customTypes={CUSTOM_TYPES} onOpenChange={onOpenChange} onSubmit={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Title *"), { target: { value: "Market" } });
    const assignee = screen.getByRole("button", { name: "Assignee" });
    fireEvent.keyDown(assignee, { key: "Enter" });
    fireEvent.keyDown(screen.getByRole("menuitemradio", { name: "Linh" }), { key: "Escape" });
    await waitFor(() => expect(assignee).toHaveFocus());
    const type = screen.getByRole("button", { name: "Type *" });
    fireEvent.click(type);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search types" }), { key: "Escape" });
    await waitFor(() => expect(type).toHaveFocus());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Title *")).toHaveValue("Market");
  });

  it("waits for inline type creation without closing or submitting the activity", async () => {
    const saved = Promise.withResolvers<{ custom_type: TimelineCustomTypeMeta }>();
    vi.mocked(bffCreateTimelineCustomType).mockReturnValueOnce(saved.promise);
    const onTypesChanged = vi.fn();
    const onSubmit = vi.fn();
    const onOpenChange = vi.fn();
    render(<TimelineActivityModal open mode="create" members={MEMBERS} systemTypes={SYSTEM_TYPES}
      tripId="one" canManageTypes customTypes={CUSTOM_TYPES} onTypesChanged={onTypesChanged}
      onOpenChange={onOpenChange} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText("Title *"), { target: { value: "Market" } });
    fireEvent.change(screen.getByLabelText("Start time *"), { target: { value: "11:00" } });
    const save = screen.getByRole("button", { name: "Add activity" });
    const cancel = screen.getByRole("button", { name: "Cancel" });
    fireEvent.click(screen.getByRole("button", { name: "Type *" }));
    const query = screen.getByRole("textbox", { name: "Search types" });
    fireEvent.change(query, { target: { value: "Exploring" } });
    fireEvent.click(screen.getByRole("button", { name: /Create .*Exploring/ }));
    expect(bffCreateTimelineCustomType).toHaveBeenCalledWith("one", { name: "Exploring" });
    expect(save).toBeDisabled();
    expect(cancel).toBeDisabled();
    fireEvent.submit(save.closest("form")!);
    fireEvent.keyDown(query, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Activity types" })).toBeVisible();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
    await act(async () => saved.resolve({
      custom_type: { id: "new", name: "Exploring", normalized_name: "exploring", color_token: "sky", icon_key: "tag", is_active: true },
    }));
    expect(onTypesChanged).toHaveBeenCalledOnce();
    expect(save).toBeEnabled();
    fireEvent.click(save);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ title: "Market", custom_type_id: "new" }));
  });
});
