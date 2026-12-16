from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Type

from pydantic import BaseModel

from ai.agent import schemas


@dataclass(frozen=True)
class ToolSpec:
    name: str
    description: str
    schema: Type[BaseModel]
    handler: Callable

    def openai_param(self) -> dict:
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.schema.model_json_schema(),
            },
        }


def _h(name: str) -> Callable:
    from ai.agent import handlers
    return getattr(handlers, name)


# A context read interrupts planning. It must never reach the action dispatcher.
READ_RECENT_CHAT = {
    "type": "function",
    "function": {
        "name": "read_recent_chat",
        "description": (
            "Read recent visible group messages before this question. Call alone, once, "
            "when any part of the user request depends on what people said, discussed, "
            "decided or left unresolved in chat. Never for unrelated requests or actions."
        ),
        "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
    },
}


TOOLS: list[ToolSpec] = [
    ToolSpec(
        "create_timeline_activity",
        (
            "Draft a new activity on a timeline day. Use section_id for an "
            "existing day, or section_date when the requested trip day has no "
            "section yet."
        ),
        schemas.CreateTimelineActivityArgs,
        _h("create_timeline_activity"),
    ),
    ToolSpec("update_timeline_activity",
             "Draft updates to an existing activity.",
             schemas.UpdateTimelineActivityArgs, _h("update_timeline_activity")),
    ToolSpec("delete_timeline_activity",
             "Draft deletion of an existing activity.",
             schemas.DeleteTimelineActivityArgs, _h("delete_timeline_activity")),
    ToolSpec("update_timeline_activity_status",
             "Draft a status change for an existing activity.",
             schemas.UpdateTimelineActivityStatusArgs, _h("update_timeline_activity_status")),
    ToolSpec("create_expense",
             "Draft an equal split among all active members. For custom splits, direct the user to Expenses.",
             schemas.CreateExpenseArgs, _h("create_expense")),
    ToolSpec("update_expense",
             "Preserve the expense split. Totals can change for EQUAL or PERCENTAGE. "
             "For AMOUNT total changes or new shares, direct the user to Expenses.",
             schemas.UpdateExpenseArgs, _h("update_expense")),
    ToolSpec("delete_expense",
             "Draft deletion of an existing expense.",
             schemas.DeleteExpenseArgs, _h("delete_expense")),
    ToolSpec("set_expense_contribution",
             "Draft expense contributions. When the user says everyone/all participants already paid enough, use scope='all_participants_paid' instead of manually splitting amounts.",
             schemas.SetExpenseContributionArgs, _h("set_expense_contribution")),
    ToolSpec(
        "finalize_settlement",
        (
            "Draft creating and finalizing the trip settlement from the "
            "current expenses."
        ),
        schemas.FinalizeSettlementArgs,
        _h("finalize_settlement"),
    ),
    ToolSpec("reopen_settlement",
             "Draft reopening a finalized settlement.",
             schemas.ReopenSettlementArgs, _h("reopen_settlement")),
    ToolSpec("mark_transfer_sent",
             "Draft marking a transfer as sent.",
             schemas.MarkTransferSentArgs, _h("mark_transfer_sent")),
    ToolSpec("confirm_transfer_received",
             "Draft confirming a transfer was received.",
             schemas.ConfirmTransferReceivedArgs, _h("confirm_transfer_received")),
    ToolSpec("update_action_draft",
             "Update a pending NEEDS_INFO draft with new information the user just provided.",
             schemas.UpdateActionDraftArgs, _h("update_action_draft")),
    ToolSpec("respond_to_user",
             "Reply to the user with a plain text message (no action).",
             schemas.RespondToUserArgs, _h("respond_to_user")),
]


_BY_NAME = {t.name: t for t in TOOLS}


def openai_tool_params(*, read_only: bool = False) -> list[dict]:
    if read_only:
        return [_BY_NAME["respond_to_user"].openai_param()]
    return [t.openai_param() for t in TOOLS]


def resolve_tool(name: str) -> ToolSpec:
    if name not in _BY_NAME:
        raise KeyError(name)
    return _BY_NAME[name]
