"use client";

import { memo, useCallback, useState } from "react";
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

const FriendRow = memo(function FriendRow({ friend, removing, onRemove }: {
  friend: Friend;
  removing: boolean;
  onRemove: (friend: Friend) => void;
}) {
  return (
    <FriendCard
      user={friend.user}
      actions={
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground hover:text-destructive"
          disabled={removing}
          aria-label={`Remove ${friend.user.display_name}`}
          onClick={() => onRemove(friend)}
        >
          {removing ? (
            <Spinner className="h-4 w-4" />
          ) : (
            "Remove"
          )}
        </Button>
      }
    />
  );
});

export function FriendsPageContent() {
  const list = useCursorList(bffFriendList, (friend) => friend.friendship_id);
  const friends = list.items;
  const [removeError, setRemoveError] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<Friend | null>(null);

  const confirmRemove = useCallback((friend: Friend) => {
    setRemoveError(false);
    setConfirmTarget(friend);
  }, []);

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
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild className="min-h-11">
          <Link href="/friends/add">
            <UserPlus className="size-4" />
            Add friend
          </Link>
        </Button>
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/friends/requests">
            <Users className="size-4" />
            Requests
          </Link>
        </Button>
      </div>

      {list.loading && (
        <div className="flex justify-center py-12">
          <Spinner />
        </div>
      )}

      {list.empty && (
        <div className="border-t py-12 text-center">
          <p role="status" className="text-sm text-muted-foreground">
            No friends yet. Find a friend using their friend tag.
          </p>
        </div>
      )}

      {friends.length > 0 && (
        <div className="divide-y border-t">
          <p className="py-3 text-sm font-medium text-muted-foreground">
            {friends.length}{list.hasMore ? "+" : ""} friend{friends.length !== 1 ? "s" : ""}
          </p>
          {friends.map((friend) => (
            <FriendRow
              key={friend.friendship_id}
              friend={friend}
              removing={removingId === friend.friendship_id}
              onRemove={confirmRemove}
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

      <AlertDialog open={!!confirmTarget} onOpenChange={(open) => { if (!open && !removingId) setConfirmTarget(null); }}>
        <AlertDialogContent className="wrap-anywhere [&_button]:min-h-11">
          <AlertDialogHeader>
            <AlertDialogTitle>Remove friend</AlertDialogTitle>
            <AlertDialogDescription>
              Remove {confirmTarget?.user.display_name} from your friends? You can send a new request later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {removeError && <p role="alert" className="text-sm text-destructive">Could not remove this friend. Try again.</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={!!removingId}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={!!removingId}
              variant="destructive"
              className="dark:bg-destructive! dark:text-background!"
              onClick={(event) => {
                event.preventDefault();
                if (confirmTarget) void handleRemove(confirmTarget.friendship_id);
              }}
            >
              {removingId ? "Removing…" : "Remove"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
