# aiw 点名运行续接提案（未实现）

核对日期：2026-11-15，依据本机 aiw 与 sample-dispatch-config 源码；没有修改这两个仓库。

## 已核实的边界

- `aiw/ai_worker.py:3032` 的点名派单参数没有 `--resume`。`ai_worker.py:2285` 每次 Claude 执行生成新 UUID 并传 `--session-id`，用于统计，不是续接。
- `aiw/flow.py:329` 附近复用已完成步骤缓存；`:398` 的执行仍创建派单进程，`:524` 的 `flow run --resume` 恢复流水目录。它没有把上次模型会话 ID 交回点名执行。
- `aiw/handoff.py:91` 构造 `claude <读交接文件的提示>`，`:98` 通过 Orca `terminal create` 开新会话；不是 `claude --resume`。
- `aiw/ai_worker.py:2562` 的 `read_attachments` 拒绝工作目录外的附件；单纯把 aiw 运行目录的 `output.md` 直接传 `--attach` 行不通。heya 先提示复制到本单工作目录，再给点名派单写法，沿用原隐私扫描、普通文件和大小限制。
- 检索 sample-dispatch-config 的 Python、Shell 和 Markdown，未发现补充的 `codex resume` / `claude --resume` / `--resume` 实现。不能据此推断底层 CLI 不支持续接；其当前安装版本行为未核实。

## 建议 aiw 增加什么

新增可探测能力 `named-run-resume-v1`，以及 `aiw <seat> <workdir> <timeout> <prompt-file> --resume <run-directory>`。heya 只有探测到该能力才输出续接写法；没有能力就保留附件方式。

运行目录保存脱敏元数据：实际座位、执行工具、账号引用（不存凭据）、模型/强度、工作目录、执行模式、供应商会话 ID、会话目录/所属主机、退出状态。不得把调用者账本里的 `session` 当执行方会话 ID。已有运行缺元数据要明确报“不支持续接”。

续接须校验同座位/账号/模型与工作目录身份，重新过暂停、锁定、隐私和只读权限上限；不能因恢复会话放宽权限。Claude/Codex 分别由适配器构造已经实测的续接参数；其他工具明确声明不支持。参数或配置不匹配拒绝，不暗中换人或新开会话。

新一轮有独立运行目录，记录 parent run 与实际会话 ID；同一会话一次只运行一轮，崩溃后可判断该轮是否执行。跨机须保留执行主机，避免误在另一台恢复同名目录。模型能力、会话是否还在、认证失效都应给可操作错误。

验收应覆盖同一会话能回答前轮约定、新工作单不串上下文、执行和评审会话不混用、账号/目录/模式不匹配拒绝、暂停后拒绝、两次验收失败改派时携带前轮输出、额度错误换同档、崩溃重试不重复执行。这里只提出接口，不改 aiw。

## heya 当前行为

主导执行后登记 `heya task order --run N --seat <实际座位> --run-id <运行目录>`；这是主导上报的记录，不把推荐当作已执行。验收用 `--result N pass|fail [失败项]`；评审登记加 `--review`，与执行分开。后续 `pick --order N` 推荐原座位，并输出复制笔记的准备命令与带 `--attach` 的派单命令。两次相同验收失败升档时也携带原执行输出。
