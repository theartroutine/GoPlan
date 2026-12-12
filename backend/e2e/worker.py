"""Run real queued tasks, substituting just the external model completion."""

import json
import os

import django

if os.environ.get("DJANGO_SETTINGS_MODULE") != "e2e.settings":
    raise RuntimeError("Start the fixture worker through the browser runner")

django.setup()

from ai.agent import runner
from ai.deepseek import DeepSeekToolResult, DeepSeekUsage, ToolCallParsed
from configs.celery import app


def suggest_walk(*, messages, **kwargs):
    context = json.loads(messages[1]["content"].removeprefix("CONTEXT:\n"))
    activity = {
        "section_id": context["sections"][0]["section_id"],
        "title": "Riverside walk",
        "system_type": "SIGHTSEEING",
        "time_mode": "FLEXIBLE",
    }
    return DeepSeekToolResult(
        text=None,
        tool_calls=[
            ToolCallParsed("walk", "create_timeline_activity", json.dumps(activity)),
            ToolCallParsed("reply", "respond_to_user", '{"message":"Review the walk."}'),
        ],
        usage=DeepSeekUsage(10, 5, 15),
        finish_reason="tool_calls",
    )


if __name__ == "__main__":
    runner.complete_with_tools = suggest_walk
    app.worker_main(["worker", "--pool=solo", "--concurrency=1", "-Q", "celery,memory_render"])
