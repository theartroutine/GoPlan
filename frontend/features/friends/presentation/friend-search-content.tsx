"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, Search } from "lucide-react";
import Link from "next/link";

import {
  FRIEND_TAG_FORMAT_HINT,
  normalizeFriendTag,
} from "@/features/friends/domain/friend-tag";
import type { FriendUser } from "@/features/friends/domain/types";
import {
  bffSearchUser,
  bffSendRequest,
} from "@/features/friends/infrastructure/friends-api";
import { FriendCard } from "@/features/friends/presentation/friend-card";
import { getApiErrorCode } from "@/shared/http/api-errors";
import { readFailure } from "@/shared/http/read-failure";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Spinner } from "@/shared/ui/spinner";

type SearchState =
  | "idle"
  | "invalid"
  | "loading"
  | "found"
  | "not-found"
  | "sent"
  | "error";

// States that already answer the current tag, so submitting again is a no-op.
const SETTLED_STATES: ReadonlySet<SearchState> = new Set(["loading", "found", "not-found", "sent"]);

export function FriendSearchContent() {
  const [query, setQuery] = useState("");
  const [state, setState] = useState<SearchState>("idle");
  const [foundUser, setFoundUser] = useState<FriendUser | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const requestRef = useRef<{ tag: string; controller: AbortController } | null>(null);
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Canonical name#CODE, or null while the input cannot pass the API validator.
  const tag = normalizeFriendTag(query);

  const runSearch = useCallback(async (nextTag: string) => {
    clearTimeout(debounce.current);
    if (requestRef.current?.tag === nextTag) return;
    requestRef.current?.controller.abort();

    const controller = new AbortController();
    requestRef.current = { tag: nextTag, controller };

    setState("loading");
    setError(null);
    setFoundUser(null);

    try {
      const data = await bffSearchUser(nextTag, controller.signal);
      if (controller.signal.aborted) return;
      if (data.user) {
        setFoundUser(data.user);
        setState("found");
      } else {
        setState("not-found");
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      if (getApiErrorCode(err) === "INVALID_SEARCH_QUERY") {
        setError(FRIEND_TAG_FORMAT_HINT);
      } else {
        setError(readFailure(err) === "throttled"
          ? "Too many searches. Please wait before retrying."
          : "Search failed. Please try again.");
      }
      setState("error");
    } finally {
      if (requestRef.current?.controller === controller) requestRef.current = null;
    }
  }, []);

  // Only a tag the API accepts is searched; whitespace or case edits keep the same tag.
  useEffect(() => {
    if (!tag) return;
    debounce.current = setTimeout(() => void runSearch(tag), 300);
    return () => {
      clearTimeout(debounce.current);
      requestRef.current?.controller.abort();
      requestRef.current = null;
    };
  }, [tag, runSearch]);

  const handleSubmit = () => {
    if (sending || !query.trim() || SETTLED_STATES.has(state)) return;
    if (!tag) {
      setError(FRIEND_TAG_FORMAT_HINT);
      setState("invalid");
      return;
    }
    void runSearch(tag);
  };

  const handleSend = async () => {
    if (!foundUser || !tag || sending) return;
    setSending(true);
    setError(null);

    try {
      await bffSendRequest(tag);
      setState("sent");
    } catch {
      setError("Failed to send friend request.");
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") handleSubmit();
  };

  return (
    <div className="space-y-5">
      <Button asChild variant="link" className="min-h-11 px-0">
        <Link href="/friends">
          <ArrowLeft className="size-4" />
          Back to Friends
        </Link>
      </Button>

      <div className="space-y-2">
        <label htmlFor="friend-tag" className="block text-sm font-medium">Friend tag</label>
        <div className="flex flex-wrap gap-2">
          <Input
            id="friend-tag"
            aria-describedby={error ? "search-error" : undefined}
            aria-invalid={state === "invalid" || undefined}
            placeholder="e.g. minh#ABC123"
            value={query}
            readOnly={sending}
            onChange={(e) => {
              const nextQuery = e.target.value;
              const nextTag = normalizeFriendTag(nextQuery);
              setQuery(nextQuery);
              if (state !== "idle" && (nextTag === null || nextTag !== tag)) {
                setState("idle");
                setError(null);
                setFoundUser(null);
              }
            }}
            onKeyDown={handleKeyDown}
            className="h-11 min-w-40 flex-1"
          />
          <Button
            aria-label="Search"
            variant="outline"
            onClick={handleSubmit}
            disabled={sending || !query.trim() || SETTLED_STATES.has(state)}
          >
            {state === "loading" ? (
              <Spinner className="h-4 w-4" />
            ) : (
              <>
                <Search className="size-4" />
                Search
              </>
            )}
          </Button>
        </div>
      </div>

      {error && (
        <p id="search-error" role="alert" className="text-sm text-destructive">{error}</p>
      )}

      {state === "not-found" && (
        <p role="status" className="py-8 text-center text-sm text-muted-foreground">
          No user found with that friend tag.
        </p>
      )}

      {(state === "found" || state === "sent") && foundUser && (
        <FriendCard
          user={foundUser}
          actions={state === "sent" ? (
            <p role="status" className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
              <Check aria-hidden className="size-4" /> Request sent
            </p>
          ) : (
            <Button size="sm" disabled={sending} onClick={handleSend}>
              {sending ? "Sending…" : "Send request"}
            </Button>
          )}
        />
      )}
    </div>
  );
}
