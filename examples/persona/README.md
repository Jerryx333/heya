# Optional persona templates

[简体中文](README.zh-CN.md)

Copy the Markdown templates you want into `~/.heya/persona/` (normally the `persona` directory under `HEYA_HOME`). If you set `agent.personal` in `config.json`, copy them to that directory instead. Back up or merge any existing templates with the same names. Heya reads the files when it generates instructions, so existing prompts and history retain their original text. The example instructions are written in Chinese and can be translated before use.

Each `## <id>` section replaces the corresponding editable default paragraph for that file. Sections you omit keep their defaults. Heya replaces `{{callName}}` with `agent.callName` or the built-in fallback. Locked paragraphs stay in force. `## extra` appends instructions, and core requirements take precedence in a conflict.

| Template | Paragraphs |
| --- | --- |
| [main.md](main.md) | `questions` for decisions, `report-style` for concise reports, `discovery` for finding resources, `inventory` for read-only investigation, `remember-habits` for reusable corrections, `review-tiers` for risk and review, `review-method` for design comparison and review evidence. `extra` appends screenshot and privacy reminders. |
| [task.md](task.md) | `report-style` for dispatched task reports, `plain-reply` for everyday wording, and `remember-habits` for reusable corrections where habit recording is available. |
| [task-owner.md](task-owner.md) | `related-work` for how user-started tasks handle related work within the applicable authorization. |

Run `heya doctor` to check for unreadable files and unknown or locked paragraph IDs.
