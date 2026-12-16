from __future__ import annotations

from dataclasses import dataclass

from django.conf import settings
from openai import APIConnectionError, APIStatusError, APITimeoutError, OpenAI

from ai.models import AIInteractionErrorCode


@dataclass(frozen=True)
class DeepSeekUsage:
    input_tokens: int | None
    output_tokens: int | None
    total_tokens: int | None


class DeepSeekProviderError(Exception):
    def __init__(self, error_code: str, *, usage: DeepSeekUsage | None = None):
        super().__init__(error_code)
        self.error_code = error_code
        self.usage = usage


def _map_status_error(exc: APIStatusError) -> str:
    if exc.status_code == 429:
        return AIInteractionErrorCode.RATE_LIMIT
    if exc.status_code == 402:
        return AIInteractionErrorCode.INSUFFICIENT_BALANCE
    if exc.status_code >= 500:
        return AIInteractionErrorCode.PROVIDER_UNAVAILABLE
    return AIInteractionErrorCode.PROVIDER_BAD_RESPONSE


@dataclass(frozen=True)
class ToolCallParsed:
    id: str
    name: str
    arguments_json: str


@dataclass(frozen=True)
class DeepSeekToolResult:
    text: str | None
    tool_calls: list[ToolCallParsed]
    usage: DeepSeekUsage
    finish_reason: str | None


def _token_count(value: object) -> int | None:
    # Only persist counts that fit the interaction's PositiveIntegerFields.
    return value if type(value) is int and 0 <= value <= 2_147_483_647 else None


def complete_with_tools(
    *,
    messages: list[dict],
    tools: list[dict],
    tool_choice: str | dict = "auto",
) -> DeepSeekToolResult:
    if not settings.DEEPSEEK_API_KEY:
        raise DeepSeekProviderError(AIInteractionErrorCode.CONFIG_MISSING)
    client = OpenAI(
        api_key=settings.DEEPSEEK_API_KEY,
        base_url=settings.DEEPSEEK_BASE_URL,
        timeout=settings.DEEPSEEK_TIMEOUT_SECONDS,
    )
    # The pinned SDK's reasoning_effort type does not include DeepSeek's "max".
    extra_body: dict[str, object] = {}
    thinking = settings.GOPLAN_AI_THINKING_ENABLED
    if thinking is not None:
        extra_body["thinking"] = {"type": "enabled" if thinking else "disabled"}
    if thinking is not False and settings.GOPLAN_AI_REASONING_EFFORT is not None:
        extra_body["reasoning_effort"] = settings.GOPLAN_AI_REASONING_EFFORT

    try:
        response = client.chat.completions.create(
            model=settings.DEEPSEEK_MODEL,
            messages=messages,
            tools=tools,
            tool_choice=tool_choice,
            stream=False,
            max_tokens=settings.DEEPSEEK_MAX_OUTPUT_TOKENS,
            extra_body=extra_body,
        )
    except APITimeoutError as exc:
        raise DeepSeekProviderError(AIInteractionErrorCode.TIMEOUT) from exc
    except APIStatusError as exc:
        raise DeepSeekProviderError(_map_status_error(exc)) from exc
    except APIConnectionError as exc:
        raise DeepSeekProviderError(AIInteractionErrorCode.PROVIDER_UNAVAILABLE) from exc

    usage = getattr(response, "usage", None)
    reported = DeepSeekUsage(
        input_tokens=_token_count(getattr(usage, "prompt_tokens", None)),
        output_tokens=_token_count(getattr(usage, "completion_tokens", None)),
        total_tokens=_token_count(getattr(usage, "total_tokens", None)),
    )
    choice = response.choices[0] if response.choices else None
    if choice is None or choice.finish_reason in {"content_filter", "insufficient_system_resource"}:
        raise DeepSeekProviderError(AIInteractionErrorCode.PROVIDER_BAD_RESPONSE, usage=reported)
    msg = choice.message
    tool_calls = []
    for tc in msg.tool_calls or []:
        tool_calls.append(
            ToolCallParsed(
                id=tc.id,
                name=tc.function.name,
                arguments_json=tc.function.arguments,
            )
        )
    return DeepSeekToolResult(
        text=(msg.content or None),
        tool_calls=tool_calls,
        usage=reported,
        finish_reason=choice.finish_reason,
    )
