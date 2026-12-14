"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, Search } from "lucide-react";
import Link from "next/link";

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

type SearchState = "idle" | "loading" | "found" | "not-found" | "sent" | "error";

export function FriendSearchContent() {
  const [query, setQuery] = useState("");
  const [state, setState] = useState<SearchState>("idle");
  const [foundUser, setFoundUser] = useState<FriendUser | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const handleSearch = useCallback(async () => {
    const trimmed = query.trim();
    if (trimmed.length < 2 || abortRef.current) return;
    clearTimeout(debounce.current);

    const controller = new AbortController();
    abortRef.current = controller;

    setState("loading");
    setError(null);
    setFoundUser(null);

    try {
      const data = await bffSearchUser(trimmed, controller.signal);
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
        setError("Use 3 to 24 letters (a-z), then # and six letters or digits, like minh#ABC123.");
      } else {
        setError(readFailure(err) === "throttled"
          ? "Too many searches. Please wait before retrying."
          : "Search failed. Please try again.");
      }
      setState("error");
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [query]);

  useEffect(() => {
    if (query.trim().length < 2) return;
    debounce.current = setTimeout(() => void handleSearch(), 300);
    return () => {
      clearTimeout(debounce.current);
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [query, handleSearch]);

  const handleSend = async () => {
    if (!foundUser || sending) return;
    setSending(true);
    setError(null);

    try {
      await bffSendRequest(query.trim());
      setState("sent");
    } catch {
      setError("Failed to send friend request.");
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !sending) void handleSearch();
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
            aria-describedby={state === "error" ? "search-error" : undefined}
            placeholder="e.g. minh#ABC123"
            value={query}
            readOnly={sending}
            onChange={(e) => {
              const nextQuery = e.target.value;
              abortRef.current?.abort();
              setQuery(nextQuery);
              if (state !== "idle") {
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
            onClick={() => void handleSearch()}
            disabled={sending || state === "loading" || query.trim().length < 2}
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
