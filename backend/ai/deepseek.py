from __future__ import annotations

from dataclasses import dataclass, field

from django.conf import settings
from openai import APIConnectionError, APIStatusError, APITimeoutError, OpenAI

from ai.models import AIInteractionErrorCode


@dataclass(frozen=True)
class DeepSeekUsage:
    input_tokens: int | None
    output_tokens: int | None
    total_tokens: int | None

    def combined(self, other: DeepSeekUsage) -> DeepSeekUsage:
        # A partial sum would look like a complete usage sample.
        def add(a, b):
            return _token_count(a + b) if a is not None and b is not None else None

        return DeepSeekUsage(
            add(self.input_tokens, other.input_tokens),
            add(self.output_tokens, other.output_tokens),
            add(self.total_tokens, other.total_tokens),
        )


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
    reasoning_content: str | None = field(default=None, repr=False)

    def tool_messages(self, call: ToolCallParsed, content: str) -> list[dict]:
        # DeepSeek requires the thinking field on the same tool turn. Do not
        # replay preliminary prose or forward other provider-specific fields.
        assistant = {
            "role": "assistant",
            "tool_calls": [{
                "id": call.id, "type": "function",
                "function": {"name": call.name, "arguments": call.arguments_json},
            }],
        }
        if self.reasoning_content is not None:
            assistant["reasoning_content"] = self.reasoning_content
        return [assistant, {"role": "tool", "tool_call_id": call.id, "content": content}]


def _token_count(value: object) -> int | None:
    # Only persist counts that fit the interaction's PositiveIntegerFields.
    return value if type(value) is int and 0 <= value <= 2_147_483_647 else None


def complete_with_tools(
    *,
    messages: list[dict],
    tools: list[dict],
    tool_choice: str | dict = "auto",
    timeout: float | None = None,
) -> DeepSeekToolResult:
    if not settings.DEEPSEEK_API_KEY:
        raise DeepSeekProviderError(AIInteractionErrorCode.CONFIG_MISSING)
    client = OpenAI(
        api_key=settings.DEEPSEEK_API_KEY,
        base_url=settings.DEEPSEEK_BASE_URL,
        timeout=timeout if timeout is not None else settings.DEEPSEEK_TIMEOUT_SECONDS,
        max_retries=0,  # The worker owns retries across both completions.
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
    msg = getattr(choice, "message", None)
    if msg is None:
        raise DeepSeekProviderError(AIInteractionErrorCode.PROVIDER_BAD_RESPONSE, usage=reported)
    tool_calls = []
    for tc in msg.tool_calls or []:
        fn = getattr(tc, "function", None)
        if (getattr(tc, "type", "function") != "function" or not isinstance(getattr(tc, "id", None), str)
                or not tc.id.strip() or not isinstance(getattr(fn, "name", None), str)
                or not isinstance(getattr(fn, "arguments", None), str)):
            raise DeepSeekProviderError(AIInteractionErrorCode.PROVIDER_BAD_RESPONSE, usage=reported)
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
        reasoning_content=getattr(msg, "reasoning_content", None) if thinking is not False else None,
    )
