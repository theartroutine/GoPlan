from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db.models import Q
from django.utils import timezone

from ai.action_types import AI_CONFIRMATION_CAPTAIN, CAPTAIN_MANAGED_ACTIONS, SUPPORTED_AI_ACTIONS
from ai.agent.context_reads import read_context_dashboard, read_context_timeline
from ai.agent.coverage import timeline_coverage
from ai.agent.drafts import editable_action_draft_ids, required_confirmation_for_action_type
from ai.agent.expense_split import active_expense_members, expense_participants
from ai.models import AIActionDraft, AIActionDraftStatus
from chat.models import ChatMessage, ChatMessageSenderKind
from expenses.serializers import serialize_dashboard_response
from trips.models import TripRole, TripStatus
from trips.serializers import build_timeline_response


@dataclass(frozen=True)
class AgentContextBundle:
    context: dict
    target_versions: dict


def _member_payload(membership) -> dict:
    return {
        "id": str(membership.user_id),
        "display_name": membership.user.display_name,
        "identify_tag": membership.user.identify_tag,
        "role": membership.role,
    }


def _timeline_activity_target_versions(*, sections) -> dict:
    versions = {}
    for section in sections:
        for activity in section.activities.all():
            activity_id = str(activity.id)
            versions[activity_id] = {
                "type": "timeline_activity",
                "id": activity_id,
                "updated_at": activity.updated_at.isoformat(),
                "title": activity.title,
                "status": activity.status,
            }
    return versions


def _expense_target_versions(*, expense_rows: list[dict]) -> dict:
    versions = {}
    for row in expense_rows:
        expense = row["expense"]
        expense_id = str(expense.id)
        versions[expense_id] = {
            "type": "expense",
            "id": expense_id,
            "updated_at": expense.updated_at.isoformat(),
            "title": expense.title,
            "total_amount": str(expense.total_amount),
        }
    return versions


def _sections_payload(*, trip_sections) -> list[dict]:
    ordered = sorted(
        trip_sections,
        key=lambda s: (s.section_date, s.position, s.created_at),
    )
    return [
        {
            "section_id": str(section.id),
            "section_index": idx + 1,           # 1-based
            "section_date": section.section_date.isoformat(),
            "label": section.label,
        }
        for idx, section in enumerate(ordered)
    ]


def _active_drafts_payload(*, trip, actor, is_captain: bool) -> list[dict]:
    """Visible open drafts this actor may fill under the current edit rules."""
    drafts = (
        AIActionDraft.objects
        .filter(
            trip=trip,
            status=AIActionDraftStatus.NEEDS_INFO,
            action_type__in=SUPPORTED_AI_ACTIONS,
            expires_at__gt=timezone.now(),
            interaction__prompt_message__deleted_for_everyone_at__isnull=True,
            response_message__deleted_for_everyone_at__isnull=True,
        )
        .exclude(interaction__prompt_message__hidden_for_users__user=actor)
        .exclude(response_message__hidden_for_users__user=actor)
    )
    captain_managed = Q(required_confirmation=AI_CONFIRMATION_CAPTAIN) | Q(
        required_confirmation="", action_type__in=CAPTAIN_MANAGED_ACTIONS,
    )
    if not is_captain:
        # Other travelers' captain-managed drafts cannot be edited by members.
        drafts = drafts.exclude(captain_managed & ~Q(requested_by=actor))

    page = list(drafts.order_by("-created_at")[:20])
    editable_ids = set()
    needs_check = []
    for draft in page:
        if draft.requested_by_id == actor.id:
            editable_ids.add(draft.pk)
        elif (draft.required_confirmation or required_confirmation_for_action_type(
            draft.action_type,
        )) == AI_CONFIRMATION_CAPTAIN:
            if is_captain:
                editable_ids.add(draft.pk)
        else:
            needs_check.append(draft)
    editable_ids.update(editable_action_draft_ids(needs_check, viewer=actor))

    return [
        {
            "draft_id": str(d.id),
            "action_type": d.action_type,
            "status": d.status,
            "summary": d.summary,
            "missing_field_names": [f.get("name") for f in (d.missing_fields or []) if isinstance(f, dict)],
            "missing_field_labels": [f.get("label") for f in (d.missing_fields or []) if isinstance(f, dict) and f.get("label")],
            "created_at": d.created_at.isoformat(),
        }
        for d in page
        if d.pk in editable_ids
    ]


def _now_in_trip_tz(trip) -> datetime:
    tz_name = trip.timezone or "UTC"
    try:
        tz = ZoneInfo(tz_name)
    except Exception:
        tz = ZoneInfo("UTC")
    return datetime.now(tz=tz)


def recent_chat_payload(*, trip, actor, before: datetime | None) -> tuple[list[dict], bool]:
    limit = max(0, min(20, settings.GOPLAN_AI_CONTEXT_RECENT_CHAT_LIMIT))
    visible = (
        ChatMessage.objects
        .filter(trip=trip, sender_kind=ChatMessageSenderKind.USER, ai_prompt_interaction__isnull=True)
        .exclude(hidden_for_users__user=actor)
    )
    if before is not None:
        visible = visible.filter(created_at__lt=before)
    messages = list(visible.order_by("-created_at", "-id")[:limit + 1])
    return [
        {
            "id": str(message.id),
            "sender_kind": message.sender_kind,
            "sender_display_name": message.sender_display_name_snapshot,
            "content": (
                "" if message.deleted_for_everyone_at is not None else message.content
            ),
            "created_at": message.created_at.isoformat(),
        }
        for message in reversed(messages[:limit])
    ], len(messages) > limit


def build_agent_context_bundle(
    *, trip, actor, prompt: str = "", chat_before: datetime | None = None, include_chat: bool = True,
) -> AgentContextBundle:
    memberships = list(active_expense_members(trip).select_related("user"))
    now = _now_in_trip_tz(trip)
    sections, custom_types = read_context_timeline(
        trip=trip, limit=settings.GOPLAN_AI_CONTEXT_TIMELINE_ACTIVITY_LIMIT,
        prompt=prompt, today=now.date(),
    )
    is_captain = any(
        membership.user_id == actor.id and membership.role == TripRole.CAPTAIN
        for membership in memberships
    )
    timeline = build_timeline_response(
        trip=trip,
        sections=sections,
        custom_types=custom_types,
        is_captain=is_captain,
        is_terminal=trip.status in {TripStatus.COMPLETED, TripStatus.CANCELLED},
        viewer_user_id=actor.id,
    )
    section_totals = {str(section.id): section.activity_count for section in sections}
    dashboard = read_context_dashboard(
        trip_id=trip.id, actor=actor, limit=settings.GOPLAN_AI_CONTEXT_EXPENSE_LIMIT,
    )
    expenses = serialize_dashboard_response(dashboard, request_user=actor)
    expenses.pop("budget_estimate")
    recent_chat, has_older = ([], False)
    if include_chat:
        recent_chat, has_older = recent_chat_payload(trip=trip, actor=actor, before=chat_before)

    context = {
        "coverage": {
            "timeline": timeline_coverage(timeline, section_totals),
            "expenses": {
                "included": len(expenses["expenses"]),
                "total": dashboard["expense_count"],
                "summary_scope": "trip",
            },
            "recent_chat": {"included": len(recent_chat), "has_older": has_older},
        },
        "trip": {
            "id": str(trip.id),
            "name": trip.name,
            "destination": trip.destination,
            "start_date": trip.start_date.isoformat(),
            "end_date": trip.end_date.isoformat(),
            "currency_code": trip.currency_code,
            "timezone": trip.timezone,
            "status": trip.status,
        },
        "actor": {
            "id": str(actor.id),
            "display_name": actor.display_name,
        },
        "members": [_member_payload(membership) for membership in memberships],
        "timeline": timeline,
        "expenses": expenses,
        "sections": _sections_payload(trip_sections=sections),
        "active_drafts": _active_drafts_payload(trip=trip, actor=actor, is_captain=is_captain),
        "now": now.isoformat(),
        "recent_chat": recent_chat,
    }
    return AgentContextBundle(
        context=context,
        target_versions={
            "expense_participants": expense_participants(memberships),
            "expense": _expense_target_versions(expense_rows=dashboard["expenses"]),
            "timeline_activity": _timeline_activity_target_versions(sections=sections),
        },
    )


def build_agent_context(*, trip, actor) -> dict:
    return build_agent_context_bundle(trip=trip, actor=actor).context
