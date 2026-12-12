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

export function FriendRequestsContent() {
  const [tab, setTab] = useState<Tab>("incoming");
  const incoming = useCursorList(bffIncomingRequests, (request) => request.id);
  const outgoing = useCursorList(bffOutgoingRequests, (request) => request.id);
  const list = tab === "incoming" ? incoming : outgoing;
  const [actionId, setActionId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<Tab | null>(null);

  const handleAction = async (
    id: string,
    action: "accept" | "decline" | "cancel",
  ) => {
    if (actionId !== null) return;
    setActionId(id);
    setActionError(null);
    try {
      if (action === "accept") {
        await bffAcceptRequest(id);
      } else if (action === "decline") {
        await bffDeclineRequest(id);
      } else {
        await bffCancelRequest(id);
      }
      list.setItems((prev) => prev.filter((r) => r.id !== id));
    } catch {
      setActionError(tab);
    } finally {
      setActionId(null);
    }
  };

  return (
    <div className="space-y-4 p-4 lg:p-6">
      <Button asChild variant="ghost" size="sm">
        <Link href="/friends">
          <ArrowLeft className="mr-1.5 h-4 w-4" />
          Back to Friends
        </Link>
      </Button>

      <div className="flex gap-1 rounded-lg bg-muted p-1">
        <button
          type="button"
          className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            tab === "incoming"
              ? "bg-background shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          }`}
          aria-pressed={tab === "incoming"}
          onClick={() => setTab("incoming")}
        >
          Incoming{incoming.items.length > 0 ? ` (${incoming.items.length}${incoming.hasMore ? "+" : ""})` : ""}
        </button>
        <button
          type="button"
          className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            tab === "outgoing"
              ? "bg-background shadow-sm"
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
        <div className="space-y-2">
          {tab === "incoming" &&
            incoming.items.map((req) => (
              <FriendCard
                key={req.id}
                user={req.sender}
                actions={
                  <>
                    <Button
                      size="sm"
                      disabled={actionId === req.id}
                      onClick={() => handleAction(req.id, "accept")}
                    >
                      {actionId === req.id ? (
                        <Spinner className="h-4 w-4" />
                      ) : (
                        "Accept"
                      )}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={actionId === req.id}
                      onClick={() => handleAction(req.id, "decline")}
                    >
                      Decline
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
                    disabled={actionId === req.id}
                    onClick={() => handleAction(req.id, "cancel")}
                  >
                    {actionId === req.id ? (
                      <Spinner className="h-4 w-4" />
                    ) : (
                      "Cancel"
                    )}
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
