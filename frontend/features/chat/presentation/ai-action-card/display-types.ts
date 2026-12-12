import type { AIActionDisplay, AIActionDraft } from "@/features/chat/domain/ai-action-drafts";

export type CardProps = {
  tripId: string;
  draft: AIActionDraft;
  onDraftChanged: (draft: AIActionDraft) => void;
};

export type ChipIcon = NonNullable<
  NonNullable<AIActionDisplay["chips"]>[number]["icon"]
>;
