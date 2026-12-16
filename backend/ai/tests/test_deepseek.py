from __future__ import annotations

import json
from unittest.mock import patch

import httpx
from django.test import SimpleTestCase, override_settings
from openai import OpenAI

from ai.deepseek import DeepSeekProviderError, complete_with_tools
from ai.models import AIInteractionErrorCode


@override_settings(
    DEEPSEEK_API_KEY="test-key",
    DEEPSEEK_BASE_URL="https://api.deepseek.com",
    DEEPSEEK_MODEL="deepseek-v4-flash",
    DEEPSEEK_TIMEOUT_SECONDS=60,
    DEEPSEEK_MAX_OUTPUT_TOKENS=800,
)
class ToolCallingTests(SimpleTestCase):
    def test_thinking_options_in_chat_completion_body(self):
        bodies = []

        def respond(request):
            bodies.append(json.loads(request.content))
            return httpx.Response(200, json={
                "choices": [{"finish_reason": "stop", "message": {"role": "assistant", "content": "ok"}}],
            })

        with httpx.Client(transport=httpx.MockTransport(respond)) as http:
            client = OpenAI(api_key="test-key", base_url="https://example.invalid", http_client=http)
            for enabled, effort, expected in (
                (None, None, {}),
                (None, "low", {"reasoning_effort": "low"}),
                (True, None, {"thinking": {"type": "enabled"}}),
                (True, "low", {"thinking": {"type": "enabled"}, "reasoning_effort": "low"}),
                (True, "high", {"thinking": {"type": "enabled"}, "reasoning_effort": "high"}),
                (True, "max", {"thinking": {"type": "enabled"}, "reasoning_effort": "max"}),
                (False, "high", {"thinking": {"type": "disabled"}}),
            ):
                with self.subTest(enabled=enabled, effort=effort), self.settings(
                    GOPLAN_AI_THINKING_ENABLED=enabled,
                    GOPLAN_AI_REASONING_EFFORT=effort,
                ), patch("ai.deepseek.OpenAI", return_value=client):
                    complete_with_tools(messages=[{"role": "user", "content": "hi"}], tools=[])
                    body = bodies.pop()
                    self.assertEqual(
                        {k: body[k] for k in ("thinking", "reasoning_effort") if k in body},
                        expected,
                    )

    @patch("ai.deepseek.OpenAI")
    def test_complete_with_tools_returns_parsed_tool_calls(self, openai_cls):
        mock_client = openai_cls.return_value
        mock_response = mock_client.chat.completions.create.return_value
        mock_response.choices = [
            type(
                "C",
                (),
                {
                    "message": type(
                        "M",
                        (),
                        {
                            "content": None,
                            "tool_calls": [
                                type(
                                    "T",
                                    (),
                                    {
                                        "id": "call_1",
                                        "function": type(
                                            "F",
                                            (),
                                            {
                                                "name": "respond_to_user",
                                                "arguments": '{"message":"hi"}',
                                            },
                                        )(),
                                    },
                                )()
                            ],
                        },
                    )(),
                    "finish_reason": "tool_calls",
                },
            )()
        ]
        mock_response.usage = type(
            "U",
            (),
            {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
        )()

        result = complete_with_tools(
            messages=[{"role": "user", "content": "say hi"}],
            tools=[
                {
                    "type": "function",
                    "function": {
                        "name": "respond_to_user",
                        "parameters": {},
                    },
                }
            ],
        )

        self.assertEqual(len(result.tool_calls), 1)
        self.assertEqual(result.tool_calls[0].name, "respond_to_user")
        self.assertEqual(result.tool_calls[0].arguments_json, '{"message":"hi"}')
        self.assertEqual(result.usage.input_tokens, 10)
        self.assertEqual(result.usage.output_tokens, 5)
        self.assertEqual(result.finish_reason, "tool_calls")

    @patch("ai.deepseek.OpenAI")
    def test_complete_with_tools_raises_on_content_filter(self, openai_cls):
        mock_client = openai_cls.return_value
        mock_response = mock_client.chat.completions.create.return_value
        mock_response.choices = [
            type(
                "C",
                (),
                {
                    "message": type(
                        "M",
                        (),
                        {"content": None, "tool_calls": None},
                    )(),
                    "finish_reason": "content_filter",
                },
            )()
        ]
        mock_response.usage = None

        with self.assertRaises(DeepSeekProviderError) as cm:
            complete_with_tools(
                messages=[{"role": "user", "content": "say hi"}],
                tools=[],
            )
        self.assertEqual(
            cm.exception.error_code,
            AIInteractionErrorCode.PROVIDER_BAD_RESPONSE,
        )
