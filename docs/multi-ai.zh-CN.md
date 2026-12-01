# 多家 AI 分工

[English](multi-ai.md)

| 角色 | 工作范围 |
| --- | --- |
| 写代码 | 授权一个执行方修改指定工作区。收回产物后核对 diff，并重跑验收测试。 |
| 只读评审 | 给评审方看 diff、相关文件和验收标准。要求附证据，核实问题再修改。 |
| 起草 | 用文本模式写提纲、润色或摘要。只给所需材料，收回后核对原文和产物。 |
| 多家会诊 | 请不同厂商的模型各自回答同一份简报。逐项对照证据，保留尚未解决的分歧。 |

写代码和评审应选不同的**模型厂商**，以减少共同盲点。不同工具或接入服务可能调用同一家的模型，只有能核实底层模型厂商时才算独立评审。写代码途中换人后，重新核对评审搭配。

## Heya

把 [Heya 配置片段](../examples/multi-ai/heya.config.fragment.json) 合并到使用 `seats` 和 `seatRoles` 的现有 `config.json`，保留其他配置，包括有效的 `agent.seat` 和 `agent.runtime: "hc"`。例如将 `agent.seat` 设为 `"writer"`，就用该座位跑 Heya 的主对话。角色数组按优先顺序引用座位名。使用 Agent 名录格式（`agentCatalogVersion: 1`）时，在 Heya 设置对应的改动、把关、查资料人选和备用顺序。名录格式与本片段的字段互斥。见 [Agent 名录设计](design/agent-catalog.md)。

片段描述座位身份和角色偏好。Heya 的 `private` 和 `cost` 字段用于标示座位资格和费用档，文件系统权限由实际运行器执行。

## aiw

把[座位示例](../examples/multi-ai/seats.local.json)合并到 `~/.config/aiw/seats.local.json`，把[规则示例](../examples/multi-ai/router-rules.local.json)合并到 `~/.config/aiw/router-rules.local.json`。也可分别用 `AIW_CONFIG` 和 `AIW_ROUTER_RULES` 指定文件。两份文件用于独立配置的 aiw。相同 ID 的本地规则会整条替换内置规则，包括匹配表达式。

- 在 `roles` 下适用的分组里用 `write`、`review`、`draft` 排候选顺序。示例的 `roles.default` 适用于未识别主助手的情况，识别了主助手时用对应分组。运行 `aiw panel <workdir> 600 <brief-file> --text` 可用 `panel_default` 中符合条件的座位做文本会诊。
- 在 `fallback` 下给首选座位列出可顶替的顺序。示例的顶替链先留空，核实替代方后再填。换人时仍须满足原任务的授权、数据访问与费用边界。写入任务重试前，确认原执行方已停，并核对已有改动。评审顶替后重新核对厂商。
- 替换供应商和模型占位值，核实运行能力后再解除 `disabled`。免费座位只用已核实的免费档。aiw 的 `free_only` 声明座位只用免费档，启用前逐个核实配置中的模型。`free_guard` 在支持的情况下增加执行时收费检测。免费任务的顶替链不放付费座位。用 `max_concurrency` 限制单座位的并发数，访问权限或费用存疑时先暂停。
- `ro_only` 限制 aiw 的运行模式。没有经核实的操作系统沙箱时，座位可能读取本机文件，按可写座位的信任级别管理。仓库评审应在限定读取范围的只读沙箱里做，只需处理文本的座位只接收必要的摘录。

每份派单说明都写清背景、验收标准和目标仓库的规格路径（通常是 `docs/spec.md`）。说明和附件都不带凭据及个人资料。
