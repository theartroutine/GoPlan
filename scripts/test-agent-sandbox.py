"""Exercise the dotenv guards with synthetic data.

Run with Git and Python 3.11+. The hooks only read command text.
"""

import json
import os
from pathlib import Path
import subprocess
import tomllib
import unittest

ROOT = Path(__file__).resolve().parents[1]
CODEX = tomllib.loads((ROOT / ".codex/config.toml").read_text())
CLAUDE = json.loads((ROOT / ".claude/settings.json").read_text())


class AgentSandboxTests(unittest.TestCase):
    def test_profiles(self):
        # Codex rejects [permissions] without default_permissions, so rely on the host.
        self.assertEqual(set(CODEX), {"hooks"})
        claude = CLAUDE["sandbox"]
        self.assertNotIn("enabled", claude)
        self.assertNotIn("network", claude)
        for tool in ("Read", "Edit"):
            for pattern in ("*.env", "*.env.*", "!*.env.example"):
                self.assertIn(f"{tool}({pattern})", CLAUDE["permissions"]["deny"])
        for rule in ("denyRead", "denyWrite"):
            for path in ("./backend/db.env", "./frontend/.env.local"):
                self.assertIn(path, claude["filesystem"][rule])
            self.assertFalse(any(path.endswith(".sock") for path in claude["filesystem"][rule]))

    def test_tool_hooks(self):
        # Feed command text to each configured hook. Never execute the sample commands.
        env = {"PATH": os.environ["PATH"], "CLAUDE_PROJECT_DIR": str(ROOT)}
        for config in (CODEX, CLAUDE):
            hook, = config["hooks"]["PreToolUse"]
            command = hook["hooks"][0]["command"]

            def check(tool, sample, denied):
                with self.subTest(tool=tool, sample=sample, hook=command):
                    self.assertRegex(tool, hook["matcher"])
                    event = {"tool_name": tool, "tool_input": {"command": sample}}
                    output = subprocess.check_output(
                        ["sh", "-c", command], input=json.dumps(event), text=True,
                        cwd=ROOT / "frontend", env=env,
                    )
                    if denied:
                        result = json.loads(output)["hookSpecificOutput"]
                        self.assertEqual(result["hookEventName"], "PreToolUse")
                        self.assertEqual(result["permissionDecision"], "deny")
                    else:
                        self.assertEqual(output, "")

            for sample in ("cat .env", "head '../backend/db.env'", "cat < .env.local", "cat .env*",
                           "cat frontend/.env*local", "cat backend/db.env?bak", "cat .env[.]local",
                           "cat process.env", "rg 'process.env' .env", "rg pattern import.meta.env",
                           "rg -g '*.ts' 'process.env' backend/db.env",
                           "rg -g '.env' 'process.env'", "rg --glob='*.env' 'import.meta.env' backend",
                           "cat nested/.env.example.bak", "source ./test.env.staging"):
                check("Bash", sample, True)
            for sample in ("git status", "cat .env.example ../backend/db.env.example",
                           "cat backend/*.env.example", "rg -g '!**/.env*local' pattern src",
                           "rg 'process.env' frontend", "git grep -F 'process.env' -- '*.ts'",
                           "grep -n import.meta.env src/config.ts",
                           "rg -g '!**/.env.*' 'process.env' src", "rg -g '*.ts' 'process.env'",
                           "rg --glob='*.tsx' 'import.meta.env' src",
                           "rg -g '!**/.env.*' 'process.env.NODE_ENV' src",
                           "docker compose up", "podman ps", "pnpm test:e2e"):
                check("Bash", sample, False)
            if config is CODEX:
                check("apply_patch", "*** Update File: backend/db.env\n", True)
                check("apply_patch", "*** Update File: README.md\n+Use .env locally", False)
            else:
                check("PowerShell", r"Get-Content .\backend\.env", True)


if __name__ == "__main__":
    unittest.main()
