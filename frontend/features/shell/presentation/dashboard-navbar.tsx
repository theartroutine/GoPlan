"use client";

import { useEffect, useRef } from "react";
import { Search } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";

import {
  dashboardHref,
  getDashboardFilterStatus,
} from "@/features/trips/presentation/dashboard-trip-filters";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";

export function DashboardNavbar() {
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const searchParams = useSearchParams();
  const status = getDashboardFilterStatus(searchParams.get("status"));
  const query = searchParams.get("q")?.trim() ?? "";

  // Keep the input mounted when submitting, resetting or navigating back.
  useEffect(() => {
    if (input.current) input.current.value = query;
  }, [query, status]);

  return (
    <form
      role="search"
      className="flex w-full max-w-lg items-center gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        router.push(dashboardHref(status, String(data.get("q") ?? "")));
      }}
    >
      <Input
        ref={input}
        name="q"
        type="search"
        enterKeyHint="search"
        aria-label="Search trips by name or destination"
        placeholder="Search"
        className="h-11 sm:h-9"
        defaultValue={query}
        maxLength={200}
      />
      <Button type="submit" variant="outline" size="icon" className="size-11 sm:size-9" aria-label="Search trips">
        <Search />
      </Button>
    </form>
  );
}
