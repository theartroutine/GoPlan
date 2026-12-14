# Impeccable distribution

The provider-specific skill directories under `.agents`, `.claude` and `.agent` are vendored from [pbakaus/impeccable at 6a5c946804d4](https://github.com/pbakaus/impeccable/tree/6a5c946804d4429fbc04662917b5f1d1cd276be9). Each provider reads only its own directory: Codex `.agents`, Claude Code `.claude` and Antigravity `.agent`. Their `SKILL.md` and references stay provider-specific. The engine in `scripts/` is identical upstream, so only `.agents/skills/impeccable/scripts` holds it and the other two link there. The archive digest and reproducible import are in [the maintenance script](../../tools/install-impeccable.py).

- [Apache License 2.0](Impeccable-LICENSE) and [upstream third-party notices](Impeccable-NOTICE.md). The upstream notices include optional artifacts from the browser extension. The extension is outside this distribution.
- [Platform Design Skills](https://github.com/ehmo/platform-design-skills) by ehmo, [MIT](platform.LICENSE).
- [modern-screenshot](https://github.com/qq15725/modern-screenshot) by wxm, [MIT](modern-screenshot.LICENSE).

The imported Markdown examples in `reference/harden.md`, `reference/optimize.md` and `reference/extract.md` have trailing whitespace normalized and a change note. Provider paths, prompts, launchers and engine checksums otherwise match the pinned archive, apart from the shared `scripts/` link. Changes to the GoPlan design belong in the [design decisions](../../DESIGN.md), independently of vendor updates.
