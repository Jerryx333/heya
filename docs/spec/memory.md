# 记忆与工作记录

- 工作记录摘要是老板的私人记录：整篇只用 Claude Code 自带子代理读；`heya review search` 的片段私密主会话可以直接看（只有老板和私密主会话能搜）；都不交给 aiw 任何座位或外部模型。
- 项目档案（`heya project`）只记目录是做什么的、可复用资源在哪，不记进度和密钥；只注入私密主会话，由每日复盘和主会话维护；老板也可以在 Mac App 的 Projects 页加目录，由 `POST /api/projects/describe` 起的后台任务读目录后写（提示词是 `src/agent/tasks.ts` 的 `projectDescribePrompt`）。
