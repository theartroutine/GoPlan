import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { AIActionDraft } from "@/features/chat/domain/ai-action-drafts";
import type { ChatMessage } from "@/features/chat/domain/types";
import { cancelAIActionDraft } from "@/features/chat/infrastructure/ai-action-drafts-api";
import { MessageBubble } from "@/features/chat/presentation/message-bubble";

vi.mock("@/features/chat/infrastructure/ai-action-drafts-api", () => ({
  cancelAIActionDraft: vi.fn(),
}));

vi.mock("highlight.js", () => ({
  default: {
    highlight: vi.fn((code: string) => ({ value: code })),
  },
}));

vi.mock("@/features/trips/presentation/trip-context", () => ({
  useTripContext: () => ({
    data: { trip: { timezone: "UTC", currency_code: "VND" } },
  }),
}));

function makeMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: "m-1",
    trip_id: "trip-1",
    sender: { id: "user-1", display_name: "Alice", identify_tag: null, avatar_url: null },
    sender_kind: "USER",
    ai_status: null,
    content: "hello",
    client_message_id: null,
    created_at: "2026-01-01T10:00:00Z",
    updated_at: "2026-01-01T10:00:00Z",
    change_sequence: 1,
    is_deleted_for_everyone: false,
    deleted_for_everyone_at: null,
    deleted_for_everyone_by_id: null,
    delete_for_everyone_until: null,
    can_delete_for_everyone: false,
    reactions: [],
    action_drafts: [],
    ...overrides,
  };
}

function makeDraft(overrides: Partial<AIActionDraft> = {}): AIActionDraft {
  return {
    id: "draft-1",
    action_type: "expense.create",
    status: "READY",
    required_confirmation: "CAPTAIN",
    can_confirm: true,
    can_cancel: true,
    can_edit: false,
    display: {
      icon: "expense",
      kicker: "Chi phí",
      title: "Dinner",
      tone: "create",
      hero: { kind: "amount", value: "1,200,000", currency: "VND" },
    },
    summary: "[READY] expense.create: Dinner",
    preview: {},
    missing_fields: [],
    result: {},
    error_code: "",
    error_detail: "",
    expires_at: "2026-06-01T00:00:00Z",
    created_at: "2026-05-13T00:00:00Z",
    updated_at: "2026-05-13T00:00:00Z",
    ...overrides,
  };
}

const baseProps = {
  isOwn: false,
  isPending: false,
  isFailed: false,
  isCaptainSender: false,
  showSenderName: true,
  showAvatar: true,
  showMeta: true,
  isGroupContinuation: false,
  currentUserId: "user-self",
  isHovered: false,
  isReactionPickerOpen: false,
  onHoverStart: () => {},
  onHoverEnd: () => {},
  onReactionPickerOpenChange: () => {},
};

describe("MessageBubble timestamps", () => {
  it("applies the trip zone to each instant across daylight saving and trip changes", () => {
    const before = makeMessage({ created_at: "2026-03-08T06:59:00Z" });
    const after = makeMessage({ created_at: "2026-03-08T07:00:00Z" });
    const { rerender } = render(
      <MessageBubble {...baseProps} message={before} timeZone="America/New_York" />,
    );
    expect(screen.getByText("01:59")).toBeVisible();

    rerender(<MessageBubble {...baseProps} message={after} timeZone="America/New_York" />);
    expect(screen.getByText("03:00")).toBeVisible();

    rerender(
      <MessageBubble
        {...baseProps}
        currentUserId="user-2"
        message={{ ...after, trip_id: "trip-2" }}
        timeZone="Asia/Ho_Chi_Minh"
      />,
    );
    expect(screen.getByText("14:00")).toBeVisible();
    expect(screen.getByRole("group", { name: "Message from Alice at 14:00" })).toBeVisible();
  });

  it("uses the device time when a trip zone is no longer supplied", () => {
    const message = makeMessage();
    const { rerender } = render(
      <MessageBubble {...baseProps} message={message} timeZone="Asia/Tokyo" />,
    );
    rerender(<MessageBubble {...baseProps} message={message} />);
    const localTime = new Date(message.created_at).toLocaleTimeString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
    });
    expect(screen.getByText(localTime)).toBeVisible();
  });

  it("keeps the invalid date label and leaves invalid zone times blank", () => {
    const message = makeMessage();
    const { rerender } = render(
      <MessageBubble {...baseProps} message={message} timeZone="UTC" />,
    );
    expect(screen.getByText("10:00")).toBeVisible();

    rerender(<MessageBubble {...baseProps} message={message} timeZone="Invalid/Zone" />);
    expect(screen.getByRole("group")).toHaveAttribute("aria-label", "Message from Alice at ");

    const invalid = makeMessage({ created_at: "bad date" });
    rerender(<MessageBubble {...baseProps} message={invalid} timeZone="Invalid/Zone" />);
    expect(screen.getByText("Invalid Date")).toBeVisible();

    rerender(<MessageBubble {...baseProps} message={invalid} timeZone="UTC" />);
    expect(screen.getByText("Invalid Date")).toBeVisible();
  });
});

describe("MessageBubble — sender_kind routing", () => {
  it("renders AI message with markdown — **text** becomes <strong>", () => {
    const msg = makeMessage({ sender_kind: "AI", content: "**bold**" });
    render(<MessageBubble {...baseProps} message={msg} />);
    expect(document.querySelector("strong")).toBeTruthy();
    expect(screen.getByText("Advice")).toBeVisible();
    expect(document.body.textContent).not.toContain("**bold**");
  });

  it("suppresses headings in AI messages — no <h2> rendered", () => {
    const msg = makeMessage({ sender_kind: "AI", content: "## Title" });
    render(<MessageBubble {...baseProps} message={msg} />);
    expect(document.querySelector("h2")).toBeNull();
  });

  it("renders user message as plain text — markdown syntax not processed", () => {
    const msg = makeMessage({ sender_kind: "USER", content: "**not bold**" });
    render(<MessageBubble {...baseProps} message={msg} />);
    expect(document.querySelector("strong")).toBeNull();
    expect(screen.queryByText("Advice")).toBeNull();
    expect(screen.getByText("**not bold**")).toBeInTheDocument();
  });

  it("keeps the original AI request folded once all decisions are finished", () => {
    const msg = makeMessage({
      sender_kind: "AI",
      content: "Please enter a title",
      action_drafts: [makeDraft({ status: "CANCELLED" })],
    });
    render(<MessageBubble {...baseProps} message={msg} />);
    expect(screen.getByText("Original reply")).toBeVisible();
    expect(screen.getByText("Please enter a title")).not.toBeVisible();
    expect(screen.getByText("Draft cancelled. No changes applied.")).toBeVisible();
  });

  it("folds a cancelled draft on HTTP success before the socket echo", async () => {
    const draft = makeDraft();
    vi.mocked(cancelAIActionDraft).mockResolvedValueOnce({
      draft: { ...draft, status: "CANCELLED", updated_at: "2026-05-13T00:00:01Z" },
    });
    const message = makeMessage({ sender_kind: "AI", action_drafts: [draft] });
    render(<MessageBubble {...baseProps} message={message} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Draft cancelled. No changes applied.")).toBeVisible();
    expect(screen.getByText("Original reply")).toBeVisible();
  });

  it("uses a wide layout for AI action cards", () => {
    const msg = makeMessage({
      sender_kind: "AI",
      content: "Mình đã chuẩn bị draft.",
      action_drafts: [makeDraft()],
    });
    render(<MessageBubble {...baseProps} message={msg} />);

    const actionLayout = document.querySelector("[data-ai-action-layout='wide']");
    expect(actionLayout).toBeTruthy();
    expect(screen.getByText("Draft ready")).toBeVisible();
    expect(screen.queryByText("Advice")).toBeNull();
    expect(actionLayout?.className).toContain("sm:max-w-[42rem]");
  });
});
