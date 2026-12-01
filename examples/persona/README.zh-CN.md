# 可选人设模板

[English](README.md)

把要用的 Markdown 模板复制到 `~/.heya/persona/`（通常为 `HEYA_HOME` 下的 `persona` 目录）。如果在 `config.json` 里设置了 `agent.personal`，就复制到指定目录。已有同名文件时先备份或合并。Heya 生成新说明时读取这些文件，已生成的提示词和历史记录保留原文。

每个 `## <id>` 节替换该文件对应的可编辑默认段。省略的段沿用默认文字。`{{callName}}` 会替换成 `agent.callName` 指定的称呼，未设置时用默认称呼。锁定段不可覆盖。`## extra` 追加补充说明，与核心要求冲突时以核心为准。

| 模板 | 段落 |
| --- | --- |
| [main.md](main.md) | `questions` 管提问和决策，`report-style` 管简短回报，`discovery` 管查找资源，`inventory` 管只读盘点，`remember-habits` 管可复用的做事习惯，`review-tiers` 管风险分级和评审，`review-method` 管方案比较和评审证据。`extra` 追加截图和隐私提醒。 |
| [task.md](task.md) | `report-style` 管派单任务的回报，`plain-reply` 管回复用语，`remember-habits` 管允许记录时的做事习惯。 |
| [task-owner.md](task-owner.md) | `related-work` 管用户自开任务如何在适用授权内处理相关工作。 |

可用 `heya doctor` 检查文件是否不可读、是否用了未知或锁定的段落 ID。
