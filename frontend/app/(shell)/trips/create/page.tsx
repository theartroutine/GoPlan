import { CreateTripForm } from "@/features/trips/presentation/create-trip-form";

export default function CreateTripPage() {
  return (
    <div className="global-workspace px-4 py-6 sm:px-8 sm:py-10">
      <div className="mx-auto max-w-2xl">
        <h1 className="mb-6 text-2xl leading-snug font-semibold tracking-tight sm:text-[2rem]">Create a new trip</h1>
        <CreateTripForm />
      </div>
    </div>
  );
}
