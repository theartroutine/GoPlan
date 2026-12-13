"use client";

import { Plus, Settings } from "lucide-react";

import { TripChecklist } from "@/features/checklists/presentation/trip-checklist";
import { TripDocuments } from "@/features/documents/trip-documents";
import { Button } from "@/shared/ui/button";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { OfflineItinerary } from "@/features/trips/presentation/offline-itinerary";
import { TimelineDay } from "@/features/trips/presentation/timeline-day";
import { TimelineDialogs } from "@/features/trips/presentation/timeline-dialogs";
import { useTimelineNow } from "@/features/trips/presentation/timeline-now";
import { TimelineOverview } from "@/features/trips/presentation/timeline-overview";
import { useTripContext } from "@/features/trips/presentation/trip-context";
import { TripTabRefreshError, useTimelineData } from "@/features/trips/presentation/trip-tab-data";
import { useTimelineActions } from "@/features/trips/presentation/use-timeline-actions";
import { useTimelineNavigation } from "@/features/trips/presentation/use-timeline-navigation";

function TimelineSkeleton() {
  return (
    <div data-testid="timeline-skeleton" className="space-y-6">
      {Array.from({ length: 3 }).map((_, sectionIdx) => (
        <div key={sectionIdx} className="space-y-3">
          <div className="h-4 w-24 animate-pulse rounded bg-muted" />
          <div className="space-y-2">
            {Array.from({ length: 2 }).map((_, activityIdx) => (
              <div key={activityIdx} className="h-16 animate-pulse rounded-lg bg-muted/60" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function TimelineEmptyState({ canEdit }: { canEdit: boolean }) {
  if (canEdit) {
    return (
      <div className="rounded-lg border border-dashed border-border px-4 py-10 text-center">
        <h3 className="text-sm font-semibold">Start building your timeline</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Add the first day to turn this trip into an actionable plan.
        </p>
      </div>
    );
  }
  return (
    <div className="rounded-lg border border-dashed border-border px-4 py-10 text-center">
      <h3 className="text-sm font-semibold">Timeline is not ready yet</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        The captain has not added any timeline days yet.
      </p>
    </div>
  );
}

export function TimelineTab() {
  const { tripId, data: detail } = useTripContext();
  const terminal = detail?.trip.status === "COMPLETED" || detail?.trip.status === "CANCELLED";
  const timeline = useTimelineData();
  const { data, loading, preview, error, reload } = timeline;
  const now = useTimelineNow(data?.trip_timezone ?? "UTC");
  const { selectedSection, targetActivityId, links, openChecklist, myTasks } = useTimelineNavigation(tripId, timeline, now.date);
  const { editor, updateStatus, actionError, dialogs, hasDraft, discardDraft } = useTimelineActions(tripId, timeline);

  if (loading && !data) return <TimelineSkeleton />;
  // The checklist has its own authorized read. Keep it in the same position
  // across a transient timeline failure so an open task draft survives retry.
  const checklist = data && (
    <TripChecklist tripId={tripId} terminal={terminal} blocked={preview} initiallyOpen={openChecklist} myTasks={myTasks} />
  );
  const documents = data && <TripDocuments tripId={tripId} />;
  if (error && (!data || !hasDraft)) {
    return (
      <TooltipProvider delayDuration={0}>
        <div className="space-y-3">
          {checklist}
          {documents}
          <p role="alert" className="text-sm text-destructive">{error}</p>
          <Button variant="outline" disabled={loading} onClick={() => void reload()}>Try again</Button>
        </div>
      </TooltipProvider>
    );
  }
  if (!data) return null;

  const canCreateSections = editor && data.permissions.can_create_sections;
  const canManageCustomTypes = editor && data.permissions.can_manage_custom_types;

  return (
    <TooltipProvider delayDuration={0}>
      <div className="space-y-4">
        {checklist}
        {documents}
        {detail && !terminal && <OfflineItinerary tripId={tripId} blocked={preview || loading || !!error} />}
        {preview && (
          <p role="status" className="text-sm text-muted-foreground">Checking for timeline updates...</p>
        )}
        {!selectedSection && (canCreateSections || canManageCustomTypes) && (
          <div className="flex flex-wrap items-center gap-2">
            {canCreateSections && (
              <Button type="button" size="sm" onClick={() => editor.openSectionModal({ kind: "create" })}>
                <Plus className="size-4" />
                Add day
              </Button>
            )}
            {canManageCustomTypes && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => editor.setCustomTypesOpen(true)}
              >
                <Settings className="size-4" />
                Manage types
              </Button>
            )}
          </div>
        )}

        {actionError && <p className="text-sm text-destructive">{actionError}</p>}

        {data.sections.length === 0 ? (
          <TimelineEmptyState canEdit={!!editor} />
        ) : selectedSection ? (
          <TimelineDay
            data={data}
            section={selectedSection}
            now={now}
            links={links}
            targetActivityId={targetActivityId}
            editor={editor}
            onUpdateStatus={updateStatus}
          />
        ) : (
          <TimelineOverview data={data} now={now} links={links} editor={editor} />
        )}

        {error && (
          <TripTabRefreshError error={error} loading={loading} retry={reload} discard={discardDraft} />
        )}
        <TimelineDialogs data={data} dialogs={dialogs} />
      </div>
    </TooltipProvider>
  );
}
