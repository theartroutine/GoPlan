"use client";

import { Search } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";

import {
  dashboardHref,
  getDashboardFilterStatus,
} from "@/features/trips/presentation/dashboard-trip-filters";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";

export function DashboardNavbar() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const status = getDashboardFilterStatus(searchParams.get("status"));
  const query = searchParams.get("q")?.trim() ?? "";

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
        key={dashboardHref(status, query)}
        name="q"
        type="search"
        enterKeyHint="search"
        aria-label="Search trips by name or destination"
        placeholder="Name or destination"
        className="h-11 sm:h-9"
        defaultValue={query}
        maxLength={200}
      />
      <Button type="submit" size="icon" className="size-11 sm:size-9" aria-label="Search trips">
        <Search />
      </Button>
    </form>
  );
}
