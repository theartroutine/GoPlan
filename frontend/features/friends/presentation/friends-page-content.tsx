"use client";

import { useState } from "react";
import { UserPlus, Users } from "lucide-react";
import Link from "next/link";

import type { Friend } from "@/features/friends/domain/types";
import { bffFriendList, bffRemoveFriend } from "@/features/friends/infrastructure/friends-api";
import { FriendCard } from "@/features/friends/presentation/friend-card";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
import { useCursorList } from "@/shared/hooks/use-cursor-list";
import { ListReadError, LoadMore } from "@/shared/ui/list-read-state";
import { Button } from "@/shared/ui/button";
import { Spinner } from "@/shared/ui/spinner";

export function FriendsPageContent() {
  const list = useCursorList(bffFriendList, (friend) => friend.friendship_id);
  const friends = list.items;
  const [removeError, setRemoveError] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<Friend | null>(null);

  const handleRemove = async (friendshipId: string) => {
    setRemovingId(friendshipId);
    setRemoveError(false);
    try {
      await bffRemoveFriend(friendshipId);
      list.setItems((prev) => prev.filter((f) => f.friendship_id !== friendshipId));
      setConfirmTarget(null);
    } catch {
      setRemoveError(true);
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div className="space-y-4 p-4 lg:p-6">
      <div className="flex items-center gap-2">
        <Button asChild variant="outline" size="sm">
          <Link href="/friends/add">
            <UserPlus className="mr-1.5 h-4 w-4" />
            Add Friend
          </Link>
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link href="/friends/requests">
            <Users className="mr-1.5 h-4 w-4" />
            Requests
          </Link>
        </Button>
      </div>

      {list.loading && (
        <div className="flex justify-center py-12">
          <Spinner />
        </div>
      )}

      {removeError && (
        <p role="alert" className="text-center text-sm text-destructive">Failed to remove friend.</p>
      )}

      {list.empty && (
        <div className="rounded-xl border border-border bg-card p-8 text-center">
          <p role="status" className="text-sm text-muted-foreground">
            No friends yet. Add friends to start planning trips together!
          </p>
        </div>
      )}

      {friends.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {friends.length} friend{friends.length !== 1 ? "s" : ""}
          </p>
          {friends.map((friend) => (
            <FriendCard
              key={friend.friendship_id}
              user={friend.user}
              actions={
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:text-destructive"
                  disabled={removingId === friend.friendship_id}
                  onClick={() => setConfirmTarget(friend)}
                >
                  {removingId === friend.friendship_id ? (
                    <Spinner className="h-4 w-4" />
                  ) : (
                    "Remove"
                  )}
                </Button>
              }
            />
          ))}
        </div>
      )}

      {list.failure ? (
        <ListReadError
          failure={list.failure}
          message={list.hasMore ? "Could not load more friends." : "Could not load friends."}
          retry={list.loadPage}
        />
      ) : list.hasMore && (
        <LoadMore loading={list.loadingMore} onClick={list.loadPage} />
      )}

      <AlertDialog open={!!confirmTarget} onOpenChange={(open) => !open && setConfirmTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove friend</AlertDialogTitle>
            <AlertDialogDescription>
              Remove {confirmTarget?.user.display_name} from your friends? This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => confirmTarget && handleRemove(confirmTarget.friendship_id)}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
