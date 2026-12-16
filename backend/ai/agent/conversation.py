"""Recognize bounded, read-only requests without replaying earlier turns."""

import re
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from django.utils import timezone

from ai.agent.itinerary_priority import requested_dates
from ai.models import AIInteraction, AIInteractionStatus
from chat.models import ChatMessageAIStatus, ChatMessageSenderKind


def _normalize(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split()).strip(" .!?")


# Require a complete request, not a chat keyword in a title or another question.
_CHAT_REQUEST = re.compile(
    r"(?:(?:please|can you|could you|hãy|bạn có thể) )?(?:"
    r"(?:summari[sz]e|show|list|read|recap|what (?:was|is|were|are)) "
    r"(?:(?:me|the|our|all|group|trip|recent|latest|last|earlier|previous|first|oldest|\d+) )*"
    r"(?:messages?|chat(?: messages?)?|conversation|discussion)|"
    r"(?:what(?: is|['’]s| was) (?:everyone|everybody|the group)|what (?:are|were) (?:we|people)) "
    r"(?:talking about|discussing|chatting about)(?: in (?:the )?(?:group )?chat)?|"
    r"what (?:did i miss|has everyone been (?:discussing|talking about)) in (?:the )?(?:group )?chat|"
    r"(?:mọi người|cả nhóm|nhóm(?: mình| ta)?|các bạn) (?:đang |vừa |đã )?"
    r"(?:bàn(?: luận| tán)?|nói(?: chuyện)?|thảo luận|chat|nhắn) (?:về )?"
    r"(?:chuyện |việc )?gì(?: trong nhóm| với nhau)?(?: vậy| thế)?|"
    r"(?:tóm tắt|liệt kê|xem|đọc|cho (?:tôi|mình) xem) (?:(?:giúp|cho) (?:mình|tôi) )?"
    r"(?:(?:các|những|toàn bộ|tất cả|\d+) )?"
    r"(?:tin nhắn|đoạn chat|cuộc trò chuyện|cuộc hội thoại|đoạn hội thoại)"
    r"(?: trong nhóm| nhóm)?(?: gần đây| gần nhất| mới nhất| trước đó)?|có tin gì mới)"
    r"(?:,? (?:please|nhé|với|được không|giúp mình|giúp tôi))?"
)


def requests_chat(prompt: str, *, standalone: bool = False) -> bool:
    # A direct recap saves a round trip. Other wording can use read_recent_chat.
    text = _normalize(prompt)
    if not standalone:
        text = re.split(r"\s*[.!?]+ ", text, maxsplit=1)[0]
    return bool(_CHAT_REQUEST.fullmatch(text))


_ACK = re.compile(r"yes|yeah|sure|ok(?:ay)?|please do|có|ừ|ừm|vâng|được|đồng ý|đúng rồi|có chứ")
_DETAIL = re.compile(
    r"tell me more|go on|continue|elaborate|explain(?: more)?|what else|why|"
    r"nói (?:rõ hơn|thêm|tiếp|chi tiết hơn)|chi tiết hơn|cụ thể hơn|giải thích thêm|"
    r"tiếp tục|còn gì nữa|tại sao|nói thêm về (?:việc|chuyện) đó"
)
_DETAIL_OFFER = re.compile(
    r"(?:(?:do you |would you )?(?:want|like) )?(?:more details?|more information|to hear more)|"
    r"(?:bạn )?(?:có )?muốn (?:mình )?(?:biết thêm chi tiết|xem chi tiết|nói rõ hơn|nói thêm) không"
)
_TOPICS = {
    "schedule": r"(?<!du )lịch(?: trình)?|hoạt động|schedule|itinerary|activities|timeline",
    "expenses": r"chi phí|khoản chi|ngân sách|expenses?|costs?|budget|spending",
}
_CHOICE = re.compile(r"\b(?:hay|hoặc|or)\b")


@dataclass(frozen=True)
class FollowUp:
    topic: str = ""
    detail: bool = False
    clarification: str = ""
    day: str = ""
    chat_before: datetime | None = None


def _previous_advice(interaction):
    # Select the predecessor before checking eligibility. Never skip a withdrawn,
    # failed, draft or different speaker's turn to resurrect an older offer.
    actor = interaction.requested_by
    latest = AIInteraction.objects.filter(
        trip=interaction.trip, created_at__lt=interaction.created_at,
    ).order_by("-created_at", "-id").values("pk")[:1]
    return (
        AIInteraction.objects.filter(
            pk=latest, requested_by=actor, status=AIInteractionStatus.SUCCEEDED,
            completed_at__gte=timezone.now() - timedelta(minutes=10),
            response_message__created_at__lt=interaction.prompt_message.created_at,
            prompt_message__trip=interaction.trip, prompt_message__sender=actor,
            response_message__trip=interaction.trip, response_message__sender_kind=ChatMessageSenderKind.AI,
            response_message__ai_status=ChatMessageAIStatus.SUCCESS,
            prompt_message__deleted_for_everyone_at__isnull=True,
            response_message__deleted_for_everyone_at__isnull=True,
            action_drafts__isnull=True,
        )
        .exclude(prompt_message__hidden_for_users__user=actor)
        .exclude(response_message__hidden_for_users__user=actor)
        .values_list(
            "prompt", "response_message__content", "prompt_message__created_at", "completed_at", "used_recent_chat",
        )
        .first()
    )


def advice_follow_up(interaction: AIInteraction) -> FollowUp | None:
    text = re.sub(r",? (?:please|nhé|nha|đi|ạ|với)$", "", _normalize(interaction.prompt))
    if text in {"no", "no thanks", "không", "thôi", "không cần"}:
        return FollowUp(clarification="Okay." if text.startswith("no") else "Được rồi nhé.")
    choice = re.sub(rf"^(?:{_ACK.pattern}),? ", "", text)
    selected = next((key for key, pattern in _TOPICS.items() if re.fullmatch(pattern, choice)), None)
    detail = bool(_DETAIL.fullmatch(choice))
    both = choice in {"cả hai", "cả 2", "both", "both of them"}
    if not (selected or both or detail or _ACK.fullmatch(text)):
        return None

    english = bool(re.search(r"\b(yes|yeah|sure|both|please|tell|go|continue|elaborate|explain|what|why)\b", text))
    unclear = FollowUp(clarification=(
        "What would you like me to explain?" if english else "Bạn muốn mình nói rõ hơn về phần nào?"
    ))
    previous = _previous_advice(interaction)
    if not previous:
        return None if selected and choice == text else unclear

    prompt, reply, sent_at, completed_at, used_chat = previous
    # Only the last question can offer a recap. Never derive permission to
    # share group messages from assistant text.
    question = re.split(r"[.!?]+ ", _normalize(reply))[-1] if reply.rstrip().endswith(("?", "？")) else ""
    generic_offer = bool(_DETAIL_OFFER.fullmatch(question))
    if used_chat is None:  # Older turns predate the read marker.
        used_chat = requests_chat(prompt, standalone=True)
    if detail and (not question or generic_offer) and used_chat:
        return FollowUp(topic="recent_chat", detail=True, chat_before=sent_at)

    detail = detail or generic_offer
    subject = _normalize(prompt) if generic_offer or (detail and not question) else question
    topics = [key for key, pattern in _TOPICS.items() if re.search(rf"\b(?:{pattern})\b", subject)]
    trip = interaction.trip
    # "Today (16/12)" may name the same date twice. Collapse it only if
    # there is one distinct trip date, and retain it through clarification.
    dated = re.sub(r"\b(hôm nay|ngày mai) \(?(?=\d{1,2}/\d{1,2}\b)", r"\1 ngày ", subject)
    dates = requested_dates(
        prompt=dated, start=trip.start_date, end=trip.end_date,
        today=completed_at.astimezone(ZoneInfo(trip.timezone or "UTC")).date(), available=set(),
    )
    day = next(iter(dates)).isoformat() if len(dates) == 1 else ""
    if not topics and day and detail and re.search(r"\b(what(?: is|['’]s) on|làm gì|có gì)\b", subject):
        topics = ["schedule"]
    if selected:
        if selected not in topics:
            return None if choice == text else unclear
        topic = selected
    elif both:
        if len(topics) != 2:
            return unclear
        topic = "schedule_and_expenses"
    elif len(topics) > 1:
        when = f" ({day})" if day else ""
        return FollowUp(clarification=(
            f"Would you like a schedule{when} or expenses recap?" if english
            else f"Bạn muốn mình tóm tắt lịch trình{when} hay chi phí?"
        ))
    elif not topics or _CHOICE.search(subject):
        return unclear
    else:
        topic = topics[0]
    return FollowUp(topic=topic, detail=detail, day="" if topic == "expenses" else day)
