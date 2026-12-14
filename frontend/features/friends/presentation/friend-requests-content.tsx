"use client";

import { useState } from "react";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";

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

export function FriendRequestsContent() {
  const [tab, setTab] = useState<Tab>("incoming");
  const incoming = useCursorList(bffIncomingRequests, (request) => request.id);
  const outgoing = useCursorList(bffOutgoingRequests, (request) => request.id);
  const list = tab === "incoming" ? incoming : outgoing;
  const [pending, setPending] = useState<{ id: string; action: Action } | null>(null);
  const [result, setResult] = useState<{ tab: Tab; message: string } | null>(null);
  const [actionError, setActionError] = useState<Tab | null>(null);

  const handleAction = async (
    id: string,
    action: Action,
  ) => {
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
      list.setItems((prev) => prev.filter((r) => r.id !== id));
    } catch {
      setActionError(tab);
    } finally {
      setPending(null);
    }
  };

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
          {tab === "incoming" &&
            incoming.items.map((req) => (
              <FriendCard
                key={req.id}
                user={req.sender}
                actions={
                  <>
                    <Button
                      size="sm"
                      disabled={pending !== null}
                      onClick={() => handleAction(req.id, "accept")}
                    >
                      {pending?.id === req.id && pending.action === "accept" ? "Accepting…" : "Accept"}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending !== null}
                      onClick={() => handleAction(req.id, "decline")}
                    >
                      {pending?.id === req.id && pending.action === "decline" ? "Declining…" : "Decline"}
                    </Button>
                  </>
                }
              />
            ))}
          {tab === "outgoing" &&
            outgoing.items.map((req) => (
              <FriendCard
                key={req.id}
                user={req.receiver}
                actions={
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending !== null}
                    onClick={() => handleAction(req.id, "cancel")}
                  >
                    {pending?.id === req.id ? "Cancelling…" : "Cancel request"}
                  </Button>
                }
              />
            ))}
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
