import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { HideMessagesOutcome } from "@/features/chat/application/chat-message-mutations";
import type { ChatMessage } from "@/features/chat/domain/types";
import * as aiContent from "@/features/chat/presentation/ai-message-content";
import { MessageList } from "@/features/chat/presentation/message-list";

const CURRENT_USER_ID = "user-self";

function makeMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: "m-1",
    trip_id: "trip-1",
    sender: {
      id: CURRENT_USER_ID,
      display_name: "Me",
      identify_tag: null,
      avatar_url: null,
    },
    sender_kind: "USER",
    ai_status: null,
    content: "hello",
    client_message_id: null,
    created_at: "2026-05-08T10:00:00Z",
    updated_at: "2026-05-08T10:00:00Z",
    change_sequence: 1,
    is_deleted_for_everyone: false,
    deleted_for_everyone_at: null,
    deleted_for_everyone_by_id: null,
    delete_for_everyone_until: "2099-05-08T10:05:00Z",
    can_delete_for_everyone: true,
    reactions: [],
    action_drafts: [],
    ...overrides,
  };
}

function makeSelectableListProps() {
  return {
    currentUserId: CURRENT_USER_ID,
    pendingClientIds: new Set<string>(),
    failedClientIds: new Set<string>(),
    hasMoreOlder: false,
    isLoadingOlder: false,
    onLoadOlder: vi.fn(),
    onRetry: vi.fn(),
    onHideMessagesForMe: vi.fn<(ids: string[]) => Promise<HideMessagesOutcome>>(),
    onToggleReaction: vi.fn(),
  };
}

function getInteractionForMessage(content: string): HTMLElement {
  const bubbleEl = getBubbleForMessage(content);
  const interactionEl = bubbleEl.parentElement;
  if (!(interactionEl instanceof HTMLElement)) {
    throw new Error(`Could not find interaction wrapper for "${content}".`);
  }
  return interactionEl;
}

function getBubbleForMessage(content: string): HTMLElement {
  const textEl = screen.getByText((_, element) => {
    return element?.tagName.toLowerCase() === "p" && element.textContent === content;
  });
  const bubbleEl = textEl.parentElement;
  if (!(bubbleEl instanceof HTMLElement)) {
    throw new Error(`Could not find bubble for "${content}".`);
  }
  return bubbleEl;
}

function queryReactionTriggerForMessage(
  content: string,
): HTMLButtonElement | null {
  return getInteractionForMessage(content).querySelector<HTMLButtonElement>(
    'button[aria-label="Add reaction"]',
  );
}

function getReactionTriggerForMessage(content: string): HTMLButtonElement {
  const button = queryReactionTriggerForMessage(content);
  if (button === null) {
    throw new Error(`Could not find reaction trigger for "${content}".`);
  }
  return button;
}

function queryRemoveButtonForMessage(content: string): HTMLButtonElement | null {
  return getInteractionForMessage(content).querySelector<HTMLButtonElement>(
    'button[aria-label="Remove message"]',
  );
}

function getMessageListForMessage(content: string): HTMLElement {
  const rowEl = getInteractionForMessage(content).closest(
    '[data-testid="chat-message"]',
  );
  const listEl = rowEl?.parentElement;
  if (!(listEl instanceof HTMLElement)) {
    throw new Error(`Could not find message list for "${content}".`);
  }
  return listEl;
}

describe("MessageList", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("offers a manual older-message load when older pages exist", () => {
    const onLoadOlder = vi.fn();

    render(
      <MessageList
        messages={[makeMessage()]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder
        isLoadingOlder={false}
        onLoadOlder={onLoadOlder}
        onRetry={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Load earlier" }));

    expect(onLoadOlder).toHaveBeenCalledTimes(1);
  });

  it("opens remove dialog with both modes when the backend allows everyone-delete", async () => {
    const onDeleteMessage = vi.fn().mockResolvedValue(undefined);

    render(
      <MessageList
        messages={[
          makeMessage({
            created_at: "2000-01-01T00:00:00Z",
            can_delete_for_everyone: true,
          }),
        ]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onDeleteMessage={onDeleteMessage}
      />,
    );

    fireEvent.mouseEnter(getBubbleForMessage("hello"));
    fireEvent.click(screen.getByRole("button", { name: "Remove message" }));
    const dialog = screen.getByRole("dialog", { name: "Remove message?" });
    expect(within(dialog).getByRole("radio", { name: /Hide for me/ })).toBeChecked();
    expect(within(dialog).getByRole("button", { name: "Hide for me" })).toBeVisible();

    fireEvent.click(within(dialog).getByLabelText(/Delete for everyone/));
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete for everyone" }));

    expect(onDeleteMessage).toHaveBeenCalledWith("m-1", "for_everyone");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("hides everyone-delete when the backend says the window is closed", () => {
    render(
      <MessageList
        messages={[makeMessage({ can_delete_for_everyone: false })]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onDeleteMessage={vi.fn()}
      />,
    );

    fireEvent.mouseEnter(getBubbleForMessage("hello"));
    fireEvent.click(screen.getByRole("button", { name: "Hide message for me" }));

    const dialog = screen.getByRole("dialog", { name: "Hide message for me?" });
    expect(within(dialog).getByText(/Other trip members can still see it/)).toBeVisible();
    expect(within(dialog).queryByLabelText(/Delete for everyone/)).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Delete for everyone" })).toBeNull();
  });

  it("uses neutral tombstone copy for globally deleted messages", () => {
    render(
      <MessageList
        messages={[
          makeMessage({
            content: "",
            sender: {
              id: "user-other",
              display_name: "Other",
              identify_tag: null,
              avatar_url: null,
            },
            is_deleted_for_everyone: true,
            deleted_for_everyone_at: "2026-05-08T10:01:00Z",
            deleted_for_everyone_by_id: "user-other",
            delete_for_everyone_until: null,
            can_delete_for_everyone: false,
          }),
        ]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText("This message was deleted")).not.toBeNull();
    expect(screen.queryByText("Tin nhắn đã được xóa")).toBeNull();
  });

  it("highlights the trip captain sender name in red", () => {
    render(
      <MessageList
        messages={[
          makeMessage({
            sender: {
              id: "user-captain",
              display_name: "Captain",
              identify_tag: null,
              avatar_url: null,
            },
          }),
        ]}
        currentUserId={CURRENT_USER_ID}
        captainUserId="user-captain"
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText("Captain").classList.contains("text-destructive"))
      .toBe(true);
  });

  it("updates a reaction without rendering an unchanged AI reply again", ({ onTestFinished }) => {
    const renderReply = vi.spyOn(aiContent, "AiMessageContent");
    onTestFinished(() => renderReply.mockRestore());
    const reply = makeMessage({
      id: "ai",
      sender_kind: "AI",
      sender: { id: null, display_name: "GoPlanAI", avatar_url: null, identify_tag: null },
      ai_status: "SUCCESS",
      can_delete_for_everyone: false,
      content: "**Itinerary**",
    });
    const message = makeMessage();
    const props = makeSelectableListProps();
    const { rerender } = render(<MessageList {...props} messages={[reply, message]} />);
    expect(renderReply).toHaveBeenCalled();
    renderReply.mockClear();

    const updated: ChatMessage = {
      ...message,
      reactions: [{ emoji: "👍", count: 1, reacted_by_ids: ["other"] }],
    };
    rerender(<MessageList {...props} messages={[reply, updated]} />);

    expect(screen.getByRole("button", { name: "👍 1" })).toBeVisible();
    expect(renderReply).not.toHaveBeenCalled();
  });

  it("uses current delivery states when toggling selection and hiding messages", async () => {
    const props = {
      ...makeSelectableListProps(),
      messages: [
        makeMessage({ id: "first", content: "one", client_message_id: "a" }),
        makeMessage({ id: "second", content: "two", client_message_id: "b" }),
        makeMessage({ id: "third", content: "three" }),
      ],
    };
    props.onHideMessagesForMe.mockResolvedValue({
      status: "ok", hiddenIds: ["third", "second"], failedIds: [],
    });
    const { rerender } = render(<MessageList {...props} pendingClientIds={new Set(["b"])} />);
    fireEvent.mouseEnter(getBubbleForMessage("one"));
    fireEvent.click(screen.getByRole("button", { name: "Select message" }));
    fireEvent.click(screen.getByRole("button", { name: "Select message", pressed: false }));

    rerender(<MessageList {...props} failedClientIds={new Set(["a"])} />);
    expect(screen.getByText("1 selected")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Select message", pressed: false }));
    // Once the first message recovers it must not rejoin the selection.
    rerender(<MessageList {...props} />);
    expect(screen.getByText("2 selected")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Hide for me" }));
    fireEvent.click(screen.getByRole("button", { name: "Hide 2 messages" }));
    expect(props.onHideMessagesForMe).toHaveBeenCalledWith(["third", "second"]);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("bulk selection confirms count and personal scope before hiding for current user", async () => {
    const onHideMessagesForMe = vi.fn<
      (ids: string[]) => Promise<HideMessagesOutcome>
    >().mockResolvedValue({
      status: "ok",
      hiddenIds: ["m-1", "m-2"],
      failedIds: [],
    });

    render(
      <MessageList
        messages={[
          makeMessage({ id: "m-1", content: "one" }),
          makeMessage({ id: "m-2", content: "two" }),
        ]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onHideMessagesForMe={onHideMessagesForMe}
      />,
    );

    fireEvent.mouseEnter(getBubbleForMessage("one"));
    fireEvent.click(screen.getByRole("button", { name: "Select message" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Select message" })[1]);

    expect(screen.getByText("2 selected")).not.toBeNull();
    expect(screen.queryByText("Delete for everyone")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Hide for me" }));
    expect(onHideMessagesForMe).not.toHaveBeenCalled();

    const dialog = screen.getByRole("alertdialog", { name: "Hide 2 messages for me?" });
    expect(
      within(dialog).getByText(
        "This removes 2 selected messages from your chat history only. Other trip members will still see them.",
      ),
    ).toBeVisible();

    fireEvent.click(within(dialog).getByRole("button", { name: "Hide 2 messages" }));

    expect(onHideMessagesForMe).toHaveBeenCalledWith(["m-1", "m-2"]);
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(screen.queryByText("2 selected")).toBeNull();
    });
  });

  it("cancelling bulk hide confirmation preserves selection and restores focus", async () => {
    const onHideMessagesForMe = vi.fn<(ids: string[]) => Promise<HideMessagesOutcome>>();

    render(
      <MessageList
        messages={[
          makeMessage({ id: "m-1", content: "one" }),
          makeMessage({ id: "m-2", content: "two" }),
        ]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onHideMessagesForMe={onHideMessagesForMe}
      />,
    );

    fireEvent.mouseEnter(getBubbleForMessage("one"));
    fireEvent.click(screen.getByRole("button", { name: "Select message" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Select message" })[1]);

    const trigger = screen.getByRole("button", { name: "Hide for me" });
    fireEvent.click(trigger);

    const dialog = screen.getByRole("alertdialog", { name: "Hide 2 messages for me?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(onHideMessagesForMe).not.toHaveBeenCalled();
    expect(screen.getByText("2 selected")).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Select message", pressed: true })).toHaveLength(2);
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    const reopened = screen.getByRole("alertdialog", { name: "Hide 2 messages for me?" });
    fireEvent.keyDown(reopened, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(screen.getByText("2 selected")).toBeVisible();
    expect(trigger).toHaveFocus();
  });

  it("prevents bulk hide double-submit while a request is in flight", async () => {
    let resolveHide!: (outcome: HideMessagesOutcome) => void;
    const onHideMessagesForMe = vi.fn<(ids: string[]) => Promise<HideMessagesOutcome>>(
      () => new Promise((resolve) => {
        resolveHide = resolve;
      }),
    );

    render(
      <MessageList
        messages={[
          makeMessage({ id: "m-1", content: "one" }),
          makeMessage({ id: "m-2", content: "two" }),
        ]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onHideMessagesForMe={onHideMessagesForMe}
      />,
    );

    fireEvent.mouseEnter(getBubbleForMessage("one"));
    fireEvent.click(screen.getByRole("button", { name: "Select message" }));
    fireEvent.click(screen.getByRole("button", { name: "Hide for me" }));

    const dialog = screen.getByRole("alertdialog", { name: "Hide 1 message for me?" });
    const confirmButton = within(dialog).getByRole("button", { name: "Hide 1 message" });
    fireEvent.click(confirmButton);
    fireEvent.click(confirmButton);

    expect(onHideMessagesForMe).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByRole("button", { name: "Hiding…" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.getByRole("alertdialog")).toBeVisible();

    await act(async () => {
      resolveHide({ status: "ok", hiddenIds: ["m-1"], failedIds: [] });
    });

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(screen.queryByText("1 selected")).toBeNull();
    });
  });

  it("preserves failed selections on full and partial bulk hide errors and clears hidden IDs for retry", async () => {
    const onHideMessagesForMe = vi
      .fn<(ids: string[]) => Promise<HideMessagesOutcome>>()
      .mockResolvedValueOnce({
        status: "error",
        hiddenIds: [],
        failedIds: ["m-1", "m-2"],
        errorCode: "DELETE_FAILED",
      })
      .mockResolvedValueOnce({
        status: "partial",
        hiddenIds: ["m-1"],
        failedIds: ["m-2"],
        errorCode: "DELETE_FAILED",
      })
      .mockResolvedValueOnce({
        status: "ok",
        hiddenIds: ["m-2"],
        failedIds: [],
      });

    render(
      <MessageList
        messages={[
          makeMessage({ id: "m-1", content: "one" }),
          makeMessage({ id: "m-2", content: "two" }),
        ]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onHideMessagesForMe={onHideMessagesForMe}
      />,
    );

    fireEvent.mouseEnter(getBubbleForMessage("one"));
    fireEvent.click(screen.getByRole("button", { name: "Select message" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Select message" })[1]);
    fireEvent.click(screen.getByRole("button", { name: "Hide for me" }));

    const dialog = screen.getByRole("alertdialog", { name: "Hide 2 messages for me?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Hide 2 messages" }));

    await waitFor(() => {
      expect(within(dialog).getByRole("alert")).toHaveTextContent(
        "Could not hide the selected messages. Your selection is kept so you can try again.",
      );
    });
    expect(screen.getByText("2 selected")).toBeVisible();

    // Retry: partial success clears m-1 and keeps m-2 selected.
    fireEvent.click(within(dialog).getByRole("button", { name: "Hide 2 messages" }));

    await waitFor(() => {
      expect(within(dialog).getByRole("alert")).toHaveTextContent(
        "1 message was hidden for you, but 1 could not be hidden. Your remaining selection is kept so you can retry.",
      );
    });
    expect(screen.getByRole("alertdialog", { name: "Hide 1 message for me?" })).toBeVisible();
    expect(screen.getByText("1 selected")).toBeVisible();

    // Retry remaining failed ID only.
    fireEvent.click(within(dialog).getByRole("button", { name: "Hide 1 message" }));

    expect(onHideMessagesForMe).toHaveBeenNthCalledWith(3, ["m-2"]);
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(screen.queryByText("1 selected")).toBeNull();
    });
  });

  it("does not allow a trip captain to delete another member's message for everyone", () => {
    const onDeleteMessage = vi.fn().mockResolvedValue(undefined);

    render(
      <MessageList
        messages={[
          makeMessage({
            id: "other-1",
            content: "member message",
            sender: {
              id: "user-other",
              display_name: "Member",
              identify_tag: null,
              avatar_url: null,
            },
            can_delete_for_everyone: true,
          }),
        ]}
        currentUserId={CURRENT_USER_ID}
        captainUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onDeleteMessage={onDeleteMessage}
      />,
    );

    fireEvent.mouseEnter(getBubbleForMessage("member message"));
    expect(screen.queryByRole("button", { name: "Remove message" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Hide message for me" }));

    const dialog = screen.getByRole("dialog", { name: "Hide message for me?" });
    expect(within(dialog).queryByLabelText(/Delete for everyone/)).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Hide for me" }));

    expect(onDeleteMessage).toHaveBeenCalledWith("other-1", "for_me");
  });

  it("supports touch message action trigger to enter selection and confirm bulk hide", async () => {
    const onHideMessagesForMe = vi
      .fn<(ids: string[]) => Promise<HideMessagesOutcome>>()
      .mockResolvedValue({ status: "ok", hiddenIds: ["m-2"], failedIds: [] });

    render(
      <MessageList
        messages={[
          makeMessage({ id: "m-1", content: "first touch message" }),
          makeMessage({ id: "m-2", content: "second touch message" }),
        ]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onHideMessagesForMe={onHideMessagesForMe}
      />,
    );

    const triggers = screen.getAllByRole("button", { name: "Message actions" });
    fireEvent.click(triggers[0]);
    // Switching to a second message on touch fires compatibility mousemove/mouseleave
    // around layout shift; neither must collapse touch-opened actions.
    fireEvent.mouseMove(triggers[1]);
    expect(screen.getByRole("button", { name: "Select message" })).toBeVisible();
    fireEvent.click(triggers[1]);
    fireEvent.mouseLeave(getInteractionForMessage("second touch message"));
    fireEvent.mouseLeave(getMessageListForMessage("second touch message"));
    expect(screen.getByRole("button", { name: "Select message" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Select message" }));
    fireEvent.click(screen.getByRole("button", { name: "Hide for me" }));

    const dialog = screen.getByRole("alertdialog", { name: "Hide 1 message for me?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Hide 1 message" }));

    expect(onHideMessagesForMe).toHaveBeenCalledWith(["m-2"]);
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
  });

  it("prevents double-submit on single message removal", async () => {
    let resolveDelete!: () => void;
    const onDeleteMessage = vi.fn(
      () => new Promise<void>((resolve) => {
        resolveDelete = resolve;
      }),
    );

    render(
      <MessageList
        messages={[makeMessage({ id: "m-1", content: "one", can_delete_for_everyone: true })]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onDeleteMessage={onDeleteMessage}
      />,
    );

    fireEvent.mouseEnter(getBubbleForMessage("one"));
    fireEvent.click(screen.getByRole("button", { name: "Remove message" }));
    const dialog = screen.getByRole("dialog", { name: "Remove message?" });
    const confirmButton = within(dialog).getByRole("button", { name: "Hide for me" });
    fireEvent.click(confirmButton);
    fireEvent.click(confirmButton);

    expect(onDeleteMessage).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByRole("button", { name: "Hiding…" })).toBeDisabled();

    await act(async () => {
      resolveDelete();
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("blocks accidental Hide for me when realtime deletion revokes Delete for everyone mid-dialog", () => {
    const onDeleteMessage = vi.fn().mockResolvedValue(undefined);
    const initialMessage = makeMessage({
      id: "m-1",
      content: "hello",
      can_delete_for_everyone: true,
    });
    const baseProps = {
      currentUserId: CURRENT_USER_ID,
      pendingClientIds: new Set<string>(),
      failedClientIds: new Set<string>(),
      hasMoreOlder: false,
      isLoadingOlder: false,
      onLoadOlder: vi.fn(),
      onRetry: vi.fn(),
      onDeleteMessage,
    };

    const { rerender } = render(
      <MessageList {...baseProps} messages={[initialMessage]} />,
    );

    fireEvent.mouseEnter(getBubbleForMessage("hello"));
    fireEvent.click(screen.getByRole("button", { name: "Remove message" }));
    const dialog = screen.getByRole("dialog", { name: "Remove message?" });
    fireEvent.click(within(dialog).getByLabelText(/Delete for everyone/));
    expect(
      within(dialog).getByRole("button", { name: "Delete for everyone" }),
    ).toBeEnabled();

    rerender(
      <MessageList
        {...baseProps}
        messages={[
          {
            ...initialMessage,
            content: "",
            is_deleted_for_everyone: true,
            can_delete_for_everyone: false,
            delete_for_everyone_until: null,
          },
        ]}
      />,
    );

    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      /already been deleted for everyone/i,
    );
    const confirmBtn = within(dialog).getByRole("button", {
      name: "Delete for everyone",
    });
    expect(confirmBtn).toBeDisabled();
    fireEvent.click(confirmBtn);
    expect(onDeleteMessage).not.toHaveBeenCalled();

    // User must explicitly opt in to Hide for me before confirming.
    fireEvent.click(within(dialog).getByLabelText(/Hide for me/));
    fireEvent.click(within(dialog).getByRole("button", { name: "Hide for me" }));
    expect(onDeleteMessage).toHaveBeenCalledWith("m-1", "for_me");
  });

  it("enforces delete_for_everyone_until expiry before and during an open remove dialog", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T10:00:00Z"));
    const onDeleteMessage = vi.fn().mockResolvedValue(undefined);

    render(
      <MessageList
        messages={[
          makeMessage({
            id: "m-expired",
            content: "already expired",
            can_delete_for_everyone: true,
            delete_for_everyone_until: "2026-12-18T09:59:59Z",
          }),
          makeMessage({
            id: "m-expiring",
            content: "expiring soon",
            can_delete_for_everyone: true,
            delete_for_everyone_until: "2026-12-18T10:00:05Z",
          }),
        ]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onDeleteMessage={onDeleteMessage}
      />,
    );

    fireEvent.mouseEnter(getBubbleForMessage("already expired"));
    expect(
      getInteractionForMessage("already expired").querySelector(
        'button[aria-label="Hide message for me"]',
      ),
    ).not.toBeNull();
    expect(
      getInteractionForMessage("already expired").querySelector(
        'button[aria-label="Remove message"]',
      ),
    ).toBeNull();

    fireEvent.mouseEnter(getBubbleForMessage("expiring soon"));
    fireEvent.click(screen.getByRole("button", { name: "Remove message" }));
    const dialog = screen.getByRole("dialog", { name: "Remove message?" });
    fireEvent.click(within(dialog).getByLabelText(/Delete for everyone/));
    expect(
      within(dialog).getByRole("button", { name: "Delete for everyone" }),
    ).toBeEnabled();

    act(() => {
      vi.advanceTimersByTime(6_000);
    });

    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      /window to delete this message for everyone has ended/i,
    );
    expect(
      within(dialog).getByRole("button", { name: "Delete for everyone" }),
    ).toBeDisabled();
    expect(onDeleteMessage).not.toHaveBeenCalled();
  });

  it("blocks Delete for everyone at submit time even if the expiry timer has not fired yet", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T10:00:00Z"));
    const onDeleteMessage = vi.fn().mockResolvedValue(undefined);

    render(
      <MessageList
        messages={[
          makeMessage({
            id: "m-lagged",
            content: "timer lagged",
            can_delete_for_everyone: true,
            delete_for_everyone_until: "2026-12-18T10:00:05Z",
          }),
        ]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onDeleteMessage={onDeleteMessage}
      />,
    );

    fireEvent.mouseEnter(getBubbleForMessage("timer lagged"));
    fireEvent.click(screen.getByRole("button", { name: "Remove message" }));
    const dialog = screen.getByRole("dialog", { name: "Remove message?" });
    fireEvent.click(within(dialog).getByLabelText(/Delete for everyone/));

    // Move wall clock past the deadline without firing the pending setTimeout.
    vi.setSystemTime(new Date("2026-12-18T10:00:06Z"));
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete for everyone" }),
    );

    expect(onDeleteMessage).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      /window to delete this message for everyone has ended/i,
    );
    expect(
      within(dialog).getByRole("button", { name: "Delete for everyone" }),
    ).toBeDisabled();
  });

  it("restores focus to chat history when the room turns read-only while a dialog is open", () => {
    const message = makeMessage({ id: "m-1", content: "closing room" });
    const baseProps = {
      messages: [message],
      currentUserId: CURRENT_USER_ID,
      pendingClientIds: new Set<string>(),
      failedClientIds: new Set<string>(),
      hasMoreOlder: false,
      isLoadingOlder: false,
      onLoadOlder: vi.fn(),
      onRetry: vi.fn(),
    };

    const { rerender } = render(
      <MessageList
        {...baseProps}
        onToggleReaction={vi.fn()}
        onDeleteMessage={vi.fn()}
        onHideMessagesForMe={vi.fn()}
      />,
    );

    fireEvent.mouseEnter(getBubbleForMessage("closing room"));
    fireEvent.click(screen.getByRole("button", { name: "Remove message" }));
    expect(screen.getByRole("dialog", { name: "Remove message?" })).toBeVisible();

    rerender(
      <MessageList
        {...baseProps}
        onToggleReaction={undefined}
        onDeleteMessage={undefined}
        onHideMessagesForMe={undefined}
      />,
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("region", { name: "Chat history" })).toHaveFocus();
  });

  it("moves focus to a neighboring message or chat history when hiding a single message", async () => {
    function Harness() {
      const [items, setItems] = useState([
        makeMessage({ id: "m-1", content: "first message" }),
        makeMessage({ id: "m-2", content: "second message" }),
      ]);
      return (
        <MessageList
          messages={items}
          currentUserId={CURRENT_USER_ID}
          pendingClientIds={new Set()}
          failedClientIds={new Set()}
          hasMoreOlder={false}
          isLoadingOlder={false}
          onLoadOlder={vi.fn()}
          onRetry={vi.fn()}
          onDeleteMessage={async (messageId, mode) => {
            if (mode === "for_me") {
              setItems((prev) => prev.filter((item) => item.id !== messageId));
            }
          }}
        />
      );
    }

    render(<Harness />);

    fireEvent.mouseEnter(getBubbleForMessage("first message"));
    fireEvent.click(screen.getByRole("button", { name: "Remove message" }));
    const firstDialog = screen.getByRole("dialog", { name: "Remove message?" });
    fireEvent.click(within(firstDialog).getByRole("button", { name: "Hide for me" }));

    await waitFor(() => {
      expect(screen.queryByText("first message")).toBeNull();
    });
    expect(getInteractionForMessage("second message")).toHaveFocus();

    fireEvent.mouseEnter(getBubbleForMessage("second message"));
    fireEvent.click(screen.getByRole("button", { name: "Remove message" }));
    const secondDialog = screen.getByRole("dialog", { name: "Remove message?" });
    fireEvent.click(within(secondDialog).getByRole("button", { name: "Hide for me" }));

    await waitFor(() => {
      expect(screen.queryByText("second message")).toBeNull();
    });
    expect(screen.getByRole("region", { name: "Chat history" })).toHaveFocus();
  });

  it("drops stale selected IDs when messages leave the list externally", () => {
    const onHideMessagesForMe = vi.fn<(ids: string[]) => Promise<HideMessagesOutcome>>();
    const first = makeMessage({ id: "m-1", content: "one" });
    const second = makeMessage({ id: "m-2", content: "two" });
    const baseProps = {
      currentUserId: CURRENT_USER_ID,
      pendingClientIds: new Set<string>(),
      failedClientIds: new Set<string>(),
      hasMoreOlder: false,
      isLoadingOlder: false,
      onLoadOlder: vi.fn(),
      onRetry: vi.fn(),
      onHideMessagesForMe,
    };

    const { rerender } = render(
      <MessageList {...baseProps} messages={[first, second]} />,
    );

    fireEvent.mouseEnter(getBubbleForMessage("one"));
    fireEvent.click(screen.getByRole("button", { name: "Select message" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Select message" })[1]);
    expect(screen.getByText("2 selected")).toBeVisible();

    rerender(<MessageList {...baseProps} messages={[second]} />);
    expect(screen.getByText("1 selected")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Hide for me" }));
    expect(
      screen.getByRole("alertdialog", { name: "Hide 1 message for me?" }),
    ).toBeVisible();

    rerender(<MessageList {...baseProps} messages={[]} />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByText(/selected/)).toBeNull();
  });

  it("blocks Delete for everyone on AI messages even when payload flags are inconsistent", () => {
    render(
      <MessageList
        messages={[
          makeMessage({
            id: "ai-inconsistent",
            sender_kind: "AI",
            ai_status: "SUCCESS",
            sender: {
              id: CURRENT_USER_ID,
              display_name: "GoPlanAI",
              identify_tag: null,
              avatar_url: null,
            },
            content: "AI inconsistent reply",
            can_delete_for_everyone: true,
            delete_for_everyone_until: "2099-05-08T10:05:00Z",
          }),
        ]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onDeleteMessage={vi.fn()}
      />,
    );

    fireEvent.mouseEnter(
      screen.getByText("AI inconsistent reply").parentElement as HTMLElement,
    );
    expect(screen.queryByRole("button", { name: "Remove message" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Hide message for me" }));
    expect(screen.queryByLabelText(/Delete for everyone/)).toBeNull();
  });

  it("keeps hover controls active for only the latest hovered message", () => {
    render(
      <MessageList
        messages={[
          makeMessage({ id: "m-1", content: "one" }),
          makeMessage({ id: "m-2", content: "two" }),
        ]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onToggleReaction={vi.fn()}
      />,
    );

    fireEvent.mouseEnter(getBubbleForMessage("one"));
    expect(queryReactionTriggerForMessage("one")).not.toBeNull();
    expect(queryReactionTriggerForMessage("two")).toBeNull();

    fireEvent.mouseEnter(getBubbleForMessage("two"));

    expect(queryReactionTriggerForMessage("one")).toBeNull();
    expect(queryReactionTriggerForMessage("two")).not.toBeNull();
  });

  it("hides hover controls when the pointer leaves the active message", () => {
    render(
      <MessageList
        messages={[makeMessage({ id: "m-1", content: "one" })]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onToggleReaction={vi.fn()}
      />,
    );

    const interactionEl = getInteractionForMessage("one");

    fireEvent.mouseEnter(getBubbleForMessage("one"));
    expect(queryReactionTriggerForMessage("one")).not.toBeNull();

    fireEvent.mouseLeave(interactionEl);

    expect(queryReactionTriggerForMessage("one")).toBeNull();
  });

  it("closes an open reaction picker when another message becomes active", () => {
    render(
      <MessageList
        messages={[
          makeMessage({ id: "m-1", content: "one" }),
          makeMessage({ id: "m-2", content: "two" }),
        ]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onToggleReaction={vi.fn()}
      />,
    );

    fireEvent.mouseEnter(getBubbleForMessage("one"));
    fireEvent.click(getReactionTriggerForMessage("one"));
    expect(screen.getByRole("dialog", { name: "Pick a reaction" })).not.toBeNull();

    fireEvent.mouseEnter(getBubbleForMessage("two"));

    expect(screen.queryByRole("dialog", { name: "Pick a reaction" })).toBeNull();
  });

  it("reveals message actions from the keyboard and dismisses reactions with Escape", () => {
    render(
      <MessageList
        messages={[makeMessage({ id: "m-1", content: "one" })]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onToggleReaction={vi.fn()}
        onDeleteMessage={vi.fn()}
        onHideMessagesForMe={vi.fn()}
      />,
    );

    const message = screen.getByRole("group", { name: /message from/i });
    expect(message).toHaveAttribute("tabindex", "0");
    act(() => message.focus());
    expect(getInteractionForMessage("one")).toContainElement(screen.getByRole("button", { name: "Remove message" }));
    const trigger = getReactionTriggerForMessage("one");
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Pick a reaction" }), { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => trigger.blur());
    expect(queryReactionTriggerForMessage("one")).toBeNull();
    act(() => message.focus());

    const select = screen.getByRole("button", { name: "Select message" });
    act(() => select.focus());
    fireEvent.click(select);
    const selected = screen.getByRole("button", { name: "Select message", pressed: true });
    expect(selected).toHaveFocus();
    fireEvent.click(selected);
    expect(message).toHaveFocus();
  });

  it("mounts hover controls only for the active message", () => {
    render(
      <MessageList
        messages={[
          makeMessage({ id: "m-1", content: "one" }),
          makeMessage({ id: "m-2", content: "two" }),
        ]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onToggleReaction={vi.fn()}
        onDeleteMessage={vi.fn()}
      />,
    );

    expect(queryReactionTriggerForMessage("one")).toBeNull();
    expect(queryRemoveButtonForMessage("one")).toBeNull();
    expect(queryReactionTriggerForMessage("two")).toBeNull();
    expect(queryRemoveButtonForMessage("two")).toBeNull();

    fireEvent.mouseEnter(getBubbleForMessage("one"));

    expect(queryReactionTriggerForMessage("one")).not.toBeNull();
    expect(queryRemoveButtonForMessage("one")).not.toBeNull();
    expect(queryReactionTriggerForMessage("two")).toBeNull();
    expect(queryRemoveButtonForMessage("two")).toBeNull();
  });

  it("does not reveal hover controls when the pointer enters the non-bubble hover shell", () => {
    render(
      <MessageList
        messages={[makeMessage({ id: "m-1", content: "one" })]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onToggleReaction={vi.fn()}
        onDeleteMessage={vi.fn()}
      />,
    );

    fireEvent.mouseEnter(getInteractionForMessage("one"));

    expect(queryReactionTriggerForMessage("one")).toBeNull();
    expect(queryRemoveButtonForMessage("one")).toBeNull();
  });

  it("clears the active message when the pointer crosses another message hidden action shell", () => {
    render(
      <MessageList
        messages={[
          makeMessage({ id: "m-1", content: "one" }),
          makeMessage({ id: "m-2", content: "two" }),
        ]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onToggleReaction={vi.fn()}
        onDeleteMessage={vi.fn()}
      />,
    );

    fireEvent.mouseEnter(getBubbleForMessage("one"));
    expect(queryReactionTriggerForMessage("one")).not.toBeNull();
    expect(queryRemoveButtonForMessage("one")).not.toBeNull();

    fireEvent.mouseMove(getInteractionForMessage("two"));

    expect(queryReactionTriggerForMessage("one")).toBeNull();
    expect(queryRemoveButtonForMessage("one")).toBeNull();
    expect(queryReactionTriggerForMessage("two")).toBeNull();
    expect(queryRemoveButtonForMessage("two")).toBeNull();
  });

  it("clears hover controls when the pointer moves over blank chat space", () => {
    render(
      <MessageList
        messages={[makeMessage({ id: "m-1", content: "one" })]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onToggleReaction={vi.fn()}
      />,
    );

    fireEvent.mouseEnter(getBubbleForMessage("one"));
    expect(queryReactionTriggerForMessage("one")).not.toBeNull();

    fireEvent.mouseMove(getMessageListForMessage("one"));

    expect(queryReactionTriggerForMessage("one")).toBeNull();
  });

  it("renders GoPlanAI mention as a token in user prompt messages", () => {
    render(
      <MessageList
        messages={[makeMessage({ content: "@GoPlanAI plan day 1" })]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText("@GoPlanAI").className).toContain(
      "text-primary-foreground",
    );
    expect(screen.getByText(/plan day 1/)).toBeDefined();
  });

  it("renders AI messages as GoPlanAI sender and hides everyone-delete", () => {
    render(
      <MessageList
        messages={[
          makeMessage({
            id: "ai-1",
            sender_kind: "AI",
            ai_status: "SUCCESS",
            sender: {
              id: null,
              display_name: "GoPlanAI",
              identify_tag: null,
              avatar_url: null,
            },
            content: "AI reply",
            can_delete_for_everyone: false,
          }),
        ]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onDeleteMessage={vi.fn()}
      />,
    );

    expect(screen.getByText("GoPlanAI")).toBeDefined();
    fireEvent.mouseEnter(screen.getByText("AI reply").parentElement as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "Hide message for me" }));
    expect(screen.queryByLabelText(/Delete for everyone/)).toBeNull();
  });

  it("renders the GoPlanAI typing indicator when AI is replying", () => {
    render(
      <MessageList
        messages={[]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        isAITyping
      />,
    );

    expect(screen.getByText("GoPlanAI is replying…")).toBeInTheDocument();
  });

  it("centers hover controls beside multiline message bubbles", () => {
    const ownContent = "one\ntwo\nthree";
    const otherContent = "alpha\nbeta\ngamma";

    render(
      <MessageList
        messages={[
          makeMessage({ id: "m-1", content: ownContent }),
          makeMessage({
            id: "m-2",
            sender: {
              id: "user-other",
              display_name: "Other",
              identify_tag: null,
              avatar_url: null,
            },
            content: otherContent,
          }),
        ]}
        currentUserId={CURRENT_USER_ID}
        pendingClientIds={new Set()}
        failedClientIds={new Set()}
        hasMoreOlder={false}
        isLoadingOlder={false}
        onLoadOlder={vi.fn()}
        onRetry={vi.fn()}
        onToggleReaction={vi.fn()}
      />,
    );

    expect(getInteractionForMessage(ownContent).classList.contains("items-center"))
      .toBe(true);
    expect(getInteractionForMessage(otherContent).classList.contains("items-center"))
      .toBe(true);
  });
});

it("breaks a sender group at midnight in the trip timezone", () => {
  render(
    <MessageList
      timeZone="Asia/Ho_Chi_Minh"
      messages={[
        makeMessage({ created_at: "2026-05-08T16:59:00Z" }),
        makeMessage({ id: "m-2", created_at: "2026-05-08T17:01:00Z" }),
      ]}
      currentUserId={CURRENT_USER_ID}
      pendingClientIds={new Set()}
      failedClientIds={new Set()}
      hasMoreOlder={false}
      isLoadingOlder={false}
      onLoadOlder={vi.fn()}
      onRetry={vi.fn()}
    />,
  );
  expect(screen.getByText("23:59")).toBeVisible();
  expect(screen.getByText("00:01")).toBeVisible();
  expect(screen.getAllByText(/May.*2026/)).toHaveLength(2);
});
