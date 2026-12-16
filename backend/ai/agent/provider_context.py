"""Allowlisted facts for a completion. Never serialize the UI or version snapshots directly."""

import re

from ai.action_types import SUPPORTED_AI_ACTIONS
from ai.agent.conversation import FollowUp
from ai.agent.draft_fields import MISSING_FIELD_DEFINITIONS
from ai.models import AIActionDraftStatus


# Defense in depth for obvious pasted links and contact details in permitted text.
_FREE_TEXT = {"name", "destination", "title", "display_name", "sender_display_name", "content"}
_LINK_OR_CONTACT = re.compile(r"://|www\.|@|(?:\d[ ().+-]*){8}", re.I)


def _fields(row: dict, *keys: str) -> dict:
    result = {}
    for key in keys:
        value = row[key]
        result[key] = "" if key in _FREE_TEXT and _LINK_OR_CONTACT.search(value) else value
    return result


def _activity(row):
    kind = row["activity_type"]
    return {
        **_fields(row, "id", "title", "time_mode", "start_time", "end_time", "status", "assignee_scope"),
        "activity_type": (
            _fields(kind, "kind", "code" if kind["kind"] == "SYSTEM" else "id") if kind else None
        ),
        "assignee": _fields(row["assignee"], "id") if row["assignee"] else None,
        "capabilities": _fields(row["capabilities"], "can_edit", "can_delete", "can_update_status"),
    }


def _timeline(timeline):
    return {
        "permissions": _fields(timeline["permissions"], "can_edit_timeline"),
        "custom_types": [
            _fields(kind, "id", "name", "is_active") for kind in timeline["custom_types"]
        ],
        "sections": [
            {
                **_fields(section, "id", "section_date", "is_in_trip_range"),
                "activities": [_activity(row) for row in section["activities"]],
            }
            for section in timeline["sections"]
        ],
    }


def _settlement(settlement):
    if not settlement:
        return None
    return {
        **_fields(settlement, "id", "status"),
        "transfers": [
            {
                **_fields(row, "id", "amount"),
                "payer": _fields(row["payer"], "id"),
                "recipient": _fields(row["recipient"], "id"),
                "sent": row["payer_marked_sent_at"] is not None,
                "received": row["recipient_confirmed_at"] is not None,
            }
            for row in settlement["transfers"]
        ],
    }


def _expenses(expenses):
    amounts = ("total_amount", "paid_amount", "missing_amount", "surplus_amount")
    return {
        "currency_code": expenses["currency_code"],
        "summary": _fields(expenses["summary"], *amounts),
        "permissions": _fields(expenses["permissions"], "can_manage_expenses"),
        "my_balance": _fields(expenses["my_balance"], "balance", "surplus_held"),
        "member_balances": {
            user_id: _fields(row, "balance") for user_id, row in expenses["member_balances"].items()
        },
        "settlement": _settlement(expenses["settlement"]),
        "expenses": [
            {
                **_fields(row, "id", "title", "split_mode", "status", "locked", *amounts),
                "collector": _fields(row["collector"], "id"),
            }
            for row in expenses["expenses"]
        ],
    }


def _draft(draft):
    names = [
        name for name in draft["missing_field_names"]
        if isinstance(name, str) and name in MISSING_FIELD_DEFINITIONS
    ]
    return {
        **_fields(draft, "draft_id", "action_type", "status"),
        "missing_field_names": names,
        "missing_field_labels": [MISSING_FIELD_DEFINITIONS[name]["label"] for name in names],
    }


def _chat_row(message):
    # Keep a placeholder in the bounded history so omissions do not shift the window.
    row = _fields(message, "sender_display_name", "content")
    if not row["content"] or re.search(
        r"\b(?:booking|reservation|contact|qr|mã đặt|liên hệ)\b", row["content"], re.I,
    ):
        return {"content": ""}
    return row


def provider_chat(rows: list[dict], has_older: bool) -> dict:
    return {
        "recent_chat": [_chat_row(row) for row in rows],
        "coverage": {"recent_chat": {"included": len(rows), "has_older": has_older, "requested": True}},
    }


def provider_context(context: dict, *, include_chat: bool, follow_up: FollowUp | None = None) -> dict:
    coverage = context["coverage"]
    timeline = coverage["timeline"]
    chat = provider_chat(context["recent_chat"], coverage["recent_chat"]["has_older"]) if include_chat else {
        "coverage": {"recent_chat": {"requested": False}},
    }
    return {
        "coverage": {
            "timeline": {
                **_fields(timeline, "included", "total"),
                "incomplete_sections": {
                    key: _fields(counts, "included", "total")
                    for key, counts in timeline["incomplete_sections"].items()
                },
            },
            "expenses": _fields(coverage["expenses"], "included", "total", "summary_scope"),
            **chat["coverage"],
        },
        "trip": _fields(context["trip"], "name", "destination", "start_date", "end_date",
                        "currency_code", "timezone", "status"),
        "actor": _fields(context["actor"], "id"),
        "members": [_fields(member, "id", "display_name", "role") for member in context["members"]],
        "timeline": _timeline(context["timeline"]),
        "expenses": _expenses(context["expenses"]),
        "sections": [_fields(day, "section_id", "section_date") for day in context["sections"]],
        "active_drafts": [] if include_chat or follow_up else [
            _draft(row) for row in context["active_drafts"]
            if row["status"] == AIActionDraftStatus.NEEDS_INFO and row["action_type"] in SUPPORTED_AI_ACTIONS
        ],
        **({"follow_up": {
            "topic": follow_up.topic,
            "request": "elaborate" if follow_up.detail else "recap",
            "day": follow_up.day,
        }} if follow_up else {}),
        "now": context["now"],
        **({"recent_chat": chat["recent_chat"]} if include_chat else {}),
    }
