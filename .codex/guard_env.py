"""Catch explicit dotenv paths before a shell or patch tool runs.

This hook only examines tool input. Implicit file loads need filesystem rules.
"""

import json
import re
import sys


PATH_TOKEN = re.compile(r"""[^\s'"|&;<>:=(),]+""")
PATCH_PATH = re.compile(r"^\*\*\* (?:Add File|Delete File|Update File|Move to): (.+)$", re.M)
ENV_SEARCH = re.compile(
    r"""(?P<prefix>(?:^|[;&|])[ \t]*(?:git[ \t]+grep|grep|rg)"""
    r"""(?:[ \t]+(?:(?:-g|--glob)(?:[ \t]+|=)[^\s;&|]+|--?[\w-]+))*[ \t]+)"""
    r"""(?P<quote>['"]?)(?:process|import\.meta)\.env(?P=quote)(?=\s|$|[;&|])""", re.M
)


def targets_env(tool, command):
    if tool == "apply_patch":
        # A source change can legitimately mention dotenv files in its body.
        command = "\n".join(PATCH_PATH.findall(command))
    else:
        # Ignore the search pattern, but still inspect any file arguments.
        command = ENV_SEARCH.sub(r"\g<prefix>", command)
    for token in PATH_TOKEN.findall(command):
        # Keep source searches and negative search globs usable.
        if token.startswith(("process.env.", "import.meta.env.", "!")):
            continue
        name = token.replace("\\", "/").rsplit("/", 1)[-1]
        if name.endswith(".env.example"):
            continue
        # A shell glob can match the separator before a dotenv suffix.
        if re.search(r"\.env(?:$|[.*?\[])", name):
            return True
    return False


if __name__ == "__main__":
    event = json.load(sys.stdin)
    if targets_env(event["tool_name"], event["tool_input"]["command"]):
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": "Use a placeholder .env.example or db.env.example file.",
        }}))
