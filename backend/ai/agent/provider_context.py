"""Allowlisted facts for a completion. Never serialize the UI or version snapshots directly."""

import re

from ai.action_types import SUPPORTED_AI_ACTIONS
from ai.agent.draft_fields import MISSING_FIELD_DEFINITIONS
from ai.models import AIActionDraftStatus


# A chat keyword in an expense or activity title is not a request for history.
_CHAT_REQUEST = re.compile(
    r"^(?:please |can you |could you |hãy )?(?:"
    r"(?:summari[sz]e|show|list|read|recap|what (?:was|is|were|are)) "
    r"(?:(?:me|the|our|all|group|trip|recent|latest|last|earlier|previous|first|oldest|\d+) )*"
    r"(?:messages?|chat(?: messages?)?|conversation)|"
    r"(?:tóm tắt|liệt kê|xem|đọc|cho (?:tôi|mình) xem) (?:các |những |toàn bộ )?"
    r"(?:tin nhắn|đoạn chat|cuộc trò chuyện)(?: gần đây| mới nhất)?|có tin gì mới)"
    r"(?=$|[.!?](?:\s|$))",
    re.I,
)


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


def provider_context(context: dict, *, prompt: str) -> dict:
    coverage = context["coverage"]
    timeline = coverage["timeline"]
    include_chat = bool(_CHAT_REQUEST.match(prompt.strip()))
    chat = [_chat_row(row) for row in context["recent_chat"]] if include_chat else []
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
            "recent_chat": {
                "included": len(chat), "has_older": include_chat and coverage["recent_chat"]["has_older"],
                "requested": include_chat,
            },
        },
        "trip": _fields(context["trip"], "name", "destination", "start_date", "end_date",
                        "currency_code", "timezone", "status"),
        "actor": _fields(context["actor"], "id"),
        "members": [_fields(member, "id", "display_name", "role") for member in context["members"]],
        "timeline": _timeline(context["timeline"]),
        "expenses": _expenses(context["expenses"]),
        "sections": [_fields(day, "section_id", "section_date") for day in context["sections"]],
        "active_drafts": [
            _draft(row) for row in context["active_drafts"]
            if row["status"] == AIActionDraftStatus.NEEDS_INFO and row["action_type"] in SUPPORTED_AI_ACTIONS
        ],
        "now": context["now"],
        "recent_chat": chat,
    }
