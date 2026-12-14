"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

import { canManageTrip } from "@/features/trips/domain/trip-permissions";
import { EditTripForm } from "@/features/trips/presentation/edit-trip-form";
import { useTripContext } from "@/features/trips/presentation/trip-context";

export default function EditTripPage() {
  const { data, refresh } = useTripContext();
  const router = useRouter();

  const canEdit = data && canManageTrip(data.my_membership.role, data.trip.status);

  useEffect(() => {
    if (data && !canEdit) {
      router.replace(`/trips/${data.trip.id}/overview`);
    }
  }, [canEdit, data, router]);

  if (!data || !canEdit) return null;

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="mb-6 text-2xl leading-snug font-semibold tracking-tight sm:text-[2rem]">Edit trip</h1>
      <EditTripForm trip={data.trip} onRefresh={refresh} />
    </div>
  );
}
