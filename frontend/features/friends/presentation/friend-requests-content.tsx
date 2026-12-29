"use client";

import { createContext, memo, useCallback, useContext, useMemo, useState } from "react";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";

import type { FriendRequest } from "@/features/friends/domain/types";
import {
  bffAcceptRequest,
  bffCancelRequest,
  bffDeclineRequest,
  bffIncomingRequests,
  bffOutgoingRequests,
} from "@/features/friends/infrastructure/friends-api";
import { FriendCard } from "@/features/friends/presentation/friend-card";
import { useCursorList } from "@/shared/hooks/use-cursor-list";
import { ListReadError, LoadMore } from "@/shared/ui/list-read-state";
import { Button } from "@/shared/ui/button";
import { Spinner } from "@/shared/ui/spinner";

type Tab = "incoming" | "outgoing";
type Action = "accept" | "decline" | "cancel";

type Pending = { id: string; action: Action } | null;

// All buttons must disable together, but the user cards do not change.
const RequestActions = createContext<{
  pending: Pending;
  handleAction: (id: string, action: Action) => Promise<void>;
} | null>(null);

function RequestButtons({ id, tab }: { id: string; tab: Tab }) {
  const actions = useContext(RequestActions);
  if (!actions) throw new Error("Missing request actions");
  const { pending, handleAction } = actions;
  const active = pending?.id === id ? pending.action : null;

  if (tab === "outgoing") {
    return (
      <Button
        variant="outline"
        size="sm"
        disabled={pending !== null}
        onClick={() => handleAction(id, "cancel")}
      >
        {pending?.id === id ? "Cancelling…" : "Cancel request"}
      </Button>
    );
  }

  return (
    <>
      <Button
        size="sm"
        disabled={pending !== null}
        onClick={() => handleAction(id, "accept")}
      >
        {active === "accept" ? "Accepting…" : "Accept"}
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={pending !== null}
        onClick={() => handleAction(id, "decline")}
      >
        {active === "decline" ? "Declining…" : "Decline"}
      </Button>
    </>
  );
}

const RequestRow = memo(function RequestRow({ request, tab }: { request: FriendRequest; tab: Tab }) {
  return (
    <FriendCard
      user={tab === "incoming" ? request.sender : request.receiver}
      actions={<RequestButtons id={request.id} tab={tab} />}
    />
  );
});

export function FriendRequestsContent() {
  const [tab, setTab] = useState<Tab>("incoming");
  const incoming = useCursorList(bffIncomingRequests, (request) => request.id);
  const outgoing = useCursorList(bffOutgoingRequests, (request) => request.id);
  const list = tab === "incoming" ? incoming : outgoing;
  const [pending, setPending] = useState<Pending>(null);
  const [result, setResult] = useState<{ tab: Tab; message: string } | null>(null);
  const [actionError, setActionError] = useState<Tab | null>(null);

  const { setItems } = list;
  const handleAction = useCallback(async (id: string, action: Action) => {
    if (pending !== null) return;
    setResult(null);
    setPending({ id, action });
    setActionError(null);
    try {
      if (action === "accept") {
        await bffAcceptRequest(id);
      } else if (action === "decline") {
        await bffDeclineRequest(id);
      } else {
        await bffCancelRequest(id);
      }
      const message = {
        accept: "Friend request accepted.",
        decline: "Friend request declined.",
        cancel: "Request cancelled.",
      }[action];
      setResult({ tab, message });
      setItems((prev) => prev.filter((r) => r.id !== id));
    } catch {
      setActionError(tab);
    } finally {
      setPending(null);
    }
  }, [pending, setItems, tab]);
  const actions = useMemo(() => ({ pending, handleAction }), [pending, handleAction]);

  return (
    <div className="space-y-5">
      <Button asChild variant="link" className="min-h-11 px-0">
        <Link href="/friends">
          <ArrowLeft className="size-4" />
          Back to Friends
        </Link>
      </Button>

      <div className="flex flex-wrap gap-1">
        <button
          type="button"
          className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
            tab === "incoming"
              ? "bg-muted underline underline-offset-4"
              : "text-muted-foreground hover:text-foreground"
          }`}
          aria-pressed={tab === "incoming"}
          onClick={() => setTab("incoming")}
        >
          Incoming{incoming.items.length > 0 ? ` (${incoming.items.length}${incoming.hasMore ? "+" : ""})` : ""}
        </button>
        <button
          type="button"
          className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
            tab === "outgoing"
              ? "bg-muted underline underline-offset-4"
              : "text-muted-foreground hover:text-foreground"
          }`}
          aria-pressed={tab === "outgoing"}
          onClick={() => setTab("outgoing")}
        >
          Outgoing{outgoing.items.length > 0 ? ` (${outgoing.items.length}${outgoing.hasMore ? "+" : ""})` : ""}
        </button>
      </div>

      {list.loading && (
        <div className="flex justify-center py-12">
          <Spinner />
        </div>
      )}

      {result?.tab === tab && <p role="status" className="text-sm font-medium">{result.message}</p>}
      {actionError === tab && (
        <p role="alert" className="text-center text-sm text-destructive">Action failed. Please try again.</p>
      )}

      {list.empty && (
        <p role="status" className="py-8 text-center text-sm text-muted-foreground">
          {tab === "incoming"
            ? "No incoming friend requests."
            : "No outgoing friend requests."}
        </p>
      )}

      {!list.loading && (
        <div className="divide-y">
          <RequestActions value={actions}>
            {list.items.map((request) => (
              <RequestRow key={request.id} request={request} tab={tab} />
            ))}
          </RequestActions>
          {list.failure ? (
            <ListReadError
              failure={list.failure}
              message={list.hasMore ? "Could not load more requests." : "Could not load friend requests."}
              retry={list.loadPage}
            />
          ) : list.hasMore && (
            <LoadMore loading={list.loadingMore} onClick={list.loadPage} />
          )}
        </div>
      )}
    </div>
  );
}
