"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Search } from "lucide-react";
import Link from "next/link";

import type { FriendUser } from "@/features/friends/domain/types";
import {
  bffSearchUser,
  bffSendRequest,
} from "@/features/friends/infrastructure/friends-api";
import { FriendCard } from "@/features/friends/presentation/friend-card";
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
      setError(readFailure(err) === "throttled"
        ? "Too many searches. Please wait before retrying."
        : "Search failed. Please try again.");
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
    <div className="space-y-4 p-4 lg:p-6">
      <Button asChild variant="ghost" size="sm">
        <Link href="/friends">
          <ArrowLeft className="mr-1.5 h-4 w-4" />
          Back to Friends
        </Link>
      </Button>

      <div className="flex gap-2">
        <Input
          aria-label="Identify tag"
          placeholder="Enter identify tag (e.g. name#CODE)"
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
          className="flex-1"
        />
        <Button
          onClick={() => void handleSearch()}
          disabled={sending || state === "loading" || query.trim().length < 2}
        >
          {state === "loading" ? (
            <Spinner className="h-4 w-4" />
          ) : (
            <>
              <Search className="mr-1.5 h-4 w-4" />
              Search
            </>
          )}
        </Button>
      </div>

      {error && (
        <p role="alert" className="text-center text-sm text-destructive">{error}</p>
      )}

      {state === "not-found" && (
        <p role="status" className="py-8 text-center text-sm text-muted-foreground">
          No user found with that identify tag.
        </p>
      )}

      {state === "found" && foundUser && (
        <FriendCard
          user={foundUser}
          actions={
            <Button size="sm" disabled={sending} onClick={handleSend}>
              {sending ? (
                <Spinner className="h-4 w-4" />
              ) : (
                "Send Request"
              )}
            </Button>
          }
        />
      )}

      {state === "sent" && (
        <div className="rounded-xl border border-border bg-card p-6 text-center">
          <p className="text-sm font-medium text-emerald-600">
            Friend request sent!
          </p>
        </div>
      )}
    </div>
  );
}
