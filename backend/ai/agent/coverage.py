"""Coverage of the rows supplied to a single agent turn."""

import re
from datetime import date, datetime

from ai.agent.conversation import requests_chat
from ai.agent.intent import (
    EXPENSE_TITLE_RE,
    prompt_requests_expense_creation,
    prompt_requests_settlement_finalization,
    prompt_requests_timeline_activity_creation,
)
from ai.agent.itinerary_priority import requested_dates
from expenses.models import EXPENSE_TITLE_MAX_LENGTH


COVERAGE_GUIDANCE = (
    "Read coverage before answering. included/total counts refer to rows shown "
    "versus all rows. timeline.incomplete_sections maps only truncated section "
    "IDs to activity counts: zero included means omitted, not empty. Other "
    "sections are complete, so an empty list there means no activities. "
    "Use expenses.summary and balances for authoritative trip totals, never "
    "sum partial rows. recent_chat.requested=false means unread, never empty. "
    "Never claim there are no messages or describe discussion without reading it. "
    "Use the tool result when present. "
    "Only summarize visible text. Empty content is withheld, has_older means "
    "earlier messages are missing. Never infer deleted content. "
    "For questions depending on missing rows, briefly explain what you can see "
    "and ask for a narrower day, name or message. Never claim an omitted item "
    "is absent, a list is exhaustive, or a time is free. Never guess a draft "
    "target or substitute another item; use respond_to_user to clarify. "
    "Skip caveats for complete answers and do not repeat action cards.\n\n"
)


def timeline_coverage(timeline: dict, section_totals: dict[str, int]) -> dict:
    included = 0
    incomplete = {}
    for section in timeline["sections"]:
        count = len(section["activities"])
        included += count
        total = section_totals[section["id"]]
        if count < total:
            incomplete[section["id"]] = {"included": count, "total": total}
    return {
        "included": included,
        "total": sum(section_totals.values()),
        "incomplete_sections": incomplete,
    }


def _english(prompt: str, *, expense_title: bool = False) -> bool:
    if re.search(
        r"\b(ngày|có|mình|tôi|hãy|chi phí|khoản|hoạt động|tin nhắn|lịch|xóa|sửa|thêm)\b",
        prompt, re.I,
    ):
        return False
    if expense_title and re.search(
        r"\b(create|review|rename|title|name|set|call|please|use|cost)\b", prompt, re.I,
    ):
        return True
    return bool(re.search(
        r"\b(day|what|when|is|are|recap|summari[sz]e|show|list|any|all|schedule|itinerary|activities|"
        r"activity|expenses?|messages?|remove|delete|edit|update|change|move|add)\b",
        prompt, re.I,
    ))


def expense_title_reply(prompt: str) -> str:
    limit = EXPENSE_TITLE_MAX_LENGTH
    request = EXPENSE_TITLE_RE.sub(" ", prompt)
    if _english(request, expense_title=True):
        return f"Please enter an expense name of 1 to {limit} characters before confirming."
    return f"Bạn nhập tên khoản chi từ 1 đến {limit} ký tự trước khi xác nhận nhé."


def unavailable_target_reply(prompt: str) -> str:
    if _english(prompt):
        return "I can’t verify that item in the details I can see. Which day and item do you mean?"
    return "Mình chưa xác định được mục này trong dữ liệu hiện có. Bạn cho mình biết ngày và tên mục nhé."


def draft_update_reply(prompt: str, labels: list[str] | None = None, *, read_only: bool = False) -> str:
    """Name only server-defined field labels. Never echo values or reveal other drafts."""
    if read_only:
        if _english(prompt):
            return "This trip is now read-only, so its drafts can no longer be updated."
        return "Chuyến đi này đã chuyển sang chế độ chỉ đọc nên không thể cập nhật bản nháp nữa."
    if labels is None:
        if _english(prompt):
            return (
                "That draft can no longer be updated. It may have expired, been handled, or be "
                "outside what you can edit. Send the full request again and I'll prepare a new draft."
            )
        return (
            "Bản nháp này không còn cập nhật được nữa (có thể đã hết hạn, đã được xử lý hoặc bạn "
            "không có quyền sửa). Bạn gửi lại yêu cầu đầy đủ để mình chuẩn bị bản nháp mới nhé."
        )
    if _english(prompt):
        return f"I couldn't update that draft. Please send a valid {', '.join(labels) or 'value'}."
    return f"Mình chưa cập nhật được bản nháp. Bạn gửi lại {', '.join(labels) or 'thông tin'} hợp lệ giúp mình nhé."


def requested_sections(prompt: str, context: dict) -> list[dict] | None:
    """None for an unscoped question, an empty list for a day without a section."""
    sections = context["timeline"]["sections"]
    trip = context["trip"]
    targets = requested_dates(
        prompt=prompt,
        start=date.fromisoformat(trip["start_date"]),
        end=date.fromisoformat(trip["end_date"]),
        today=datetime.fromisoformat(context["now"]).date(),
        available={date.fromisoformat(section["section_date"]) for section in sections},
    )
    if not targets:
        return None
    return [s for s in sections if date.fromisoformat(s["section_date"]) in targets]


def coverage_reply(*, prompt: str, context: dict, has_action: bool) -> str | None:
    """Ground explicit schedule and full-list requests even on a text-only fallback."""
    coverage = context["coverage"]
    conditional = re.search(r"\b(if|unless|nếu)\b", prompt, re.I)
    needs_slot = re.search(
        r"\b(free (?:slot|time)|open slot|available|gap|empty|trống|rảnh)\b", prompt, re.I,
    )
    # Settlement already checks the full dashboard. Keep explicit creates and
    # action cards unless they depend on a gap or a missing record.
    expense_create = prompt_requests_expense_creation(prompt)
    if not expense_create and prompt_requests_settlement_finalization(prompt):
        return None
    if not (conditional or needs_slot) and (
        has_action or expense_create or prompt_requests_timeline_activity_creation(prompt)
    ):
        return None
    english = _english(prompt)
    listing = re.search(r"\b(list|enumerate|liệt kê|danh sách)\b", prompt, re.I)
    exhaustive = re.search(r"\b(all|every|full|entire|tất cả|toàn bộ|đầy đủ)\b", prompt, re.I)
    if re.search(r"\b(expenses?|costs?|chi phí|khoản chi)\b", prompt, re.I):
        rows = coverage["expenses"]
        summary = re.search(r"\b(total|sum|balance|tổng|số dư)\b", prompt, re.I)
        needs_rows = (conditional and expense_create) or ((listing or exhaustive) and not summary)
        if rows["included"] < rows["total"] and needs_rows:
            counts = f'{rows["included"]}/{rows["total"]}'
            if english:
                return f"I can see {counts} expenses. Open Expenses for the full list or tell me which item to check."
            return f"Mình xem được {counts} khoản chi. Bạn mở Chi phí để xem đầy đủ hoặc cho mình tên khoản cần kiểm tra nhé."
        return None
    chat = coverage["recent_chat"]
    # "First" and "all" can refer to another subject in a mixed question.
    # Leave those to the model with the actual per-source coverage.
    if chat.get("requested") and chat["has_older"] and requests_chat(prompt, standalone=True):
        if exhaustive or re.search(r"\b(first|oldest|earlier|đầu tiên|cũ nhất|trước đó)\b", prompt, re.I):
            if english:
                return f'I can only see the latest {chat["included"]} messages. Could you quote the earlier message?'
            return f'Mình chỉ xem được {chat["included"]} tin nhắn gần nhất. Bạn trích lại tin cần xem nhé.'
        return None
    schedule = re.search(
        r"\b(activities|activity|itinerary|scheduled?|timeline|plans?|planned|free|empty|"
        r"what(?:['’]s| is) on|what are we doing|what do we have|"
        r"hoạt động|lịch trình|lịch|trống|rảnh|có gì|làm gì)\b", prompt, re.I,
    )
    if not schedule:
        return None
    timeline = coverage["timeline"]
    if not timeline["incomplete_sections"]:
        return None
    days = requested_sections(prompt, context)
    if days is not None:
        incomplete = timeline["incomplete_sections"]
        included = sum(len(day["activities"]) for day in days)
        total = sum(
            incomplete[day["id"]]["total"] if day["id"] in incomplete else len(day["activities"])
            for day in days
        )
        if included == total:
            return None
    elif listing or exhaustive or conditional or needs_slot:
        included, total = timeline["included"], timeline["total"]
    else:
        return None
    if not included:
        if english:
            noun = "activity" if total == 1 else "activities"
            return f"I can confirm {total} {noun}, but I can’t see the details. Please check Timeline."
        return f"Mình xác nhận có {total} hoạt động nhưng chưa xem được chi tiết. Bạn kiểm tra trong Lịch trình nhé."
    if english:
        return f"I can see {included}/{total} activities. Which activity or time should I check?"
    return f"Mình xem được {included}/{total} hoạt động. Bạn muốn kiểm tra hoạt động hoặc khung giờ nào?"
