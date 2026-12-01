---
name: readme-writer
description: "Write or rewrite a project README value-first: user pain points, what changes after adopting it, honest worries, quick start; move technical detail into docs/guide. Default English README.md plus Chinese README.zh-CN.md, plain language, license choice (Apache-2.0 / MIT / PolyForm Shield) and wording, no private info in public repos; links, headings and license checked by script. Use for 写/改/重写 README、README 太技术、做中英文 README、新项目要 README、选/换许可证、加协议. Not for API reference or in-code docs."
---

# README Writer

README 只回答三件事：**解决什么问题、为什么值得用、怎么开始**。技术细节放到使用指南，README 链过去。

动手前先读用户给出的项目约定和已授权的协作方式。

## 流程

### 1. 摸底（不动笔）

- 读现有 README、`docs/`、`git log --oneline -20`、安装脚本和入口命令。
- `grep -rn README tests/` 找钉住 README 的测试（标题数、文件名、链接），改名或改结构前先知道会碰到什么。
- 判断仓库公开还是私有（`gh repo view --json visibility` 或问用户）。公开仓库开启第 5 步的隐私红线。

### 2. 先和用户对齐价值，再给结构

先用几条短句列出你理解的：

- **用户痛点**：读者现在被什么卡住（额度、时间、上下文、钱、重复劳动……）。
- **价值**：装上后有什么不同，和不用时比。价值不只是「省」，还要看质量、稳定、并行这些方面。
- **读者会担心什么**：质量会不会降、额外开销、数据去哪、平台支持、会不会绑死。这些要直接写出来回答，不能藏着。

问用户还有没有补充，然后给出结构提案和「移出 README 的内容清单」，**等用户点头再写**。

### 3. 结构（价值优先）

二级标题按这个顺序取舍，没内容的节就删掉：

1. 标题 + 语言切换行 + **一句话定位**（说清楚它做什么、能省掉什么麻烦，不出现内部术语）
2. 解决什么问题：3 条左右痛点
3. 装上之后有什么不同：每条先写效果，再写机制
4. （可选）相关项目或生态：用痛点讲，不罗列功能
5. 你可能会担心的：问答形式
6. 5 分钟上手：只放安装命令和第一条能跑通的命令，细节链到指南
7. 常用命令：表格，每行一个示例
8. 更多文档
9. 参与贡献：测试命令、PR 流程、许可证（见第 6.5 步）

**移出 README** 的内容放到 `docs/guide.zh-CN.md` / `docs/guide.md`：安装脚本改了哪些文件、工作原理、自定义、多机器、卸载、技术类 FAQ。移出的内容一句都不能丢，相对链接要改成从 `docs/` 出发的路径，每篇指南开头放「返回 README」的链接。

### 4. 写法

- **大白话**：内部术语换成读者看得到的效果。例如「顶替链/熔断」写成「某家不可用时自动换下一家」，「钩子」写成「它会提示这件事该交给谁」。更多对照见 [references/example-rewrite.md](references/example-rewrite.md)。
- 开发者向的卖点（零依赖、不起服务）可以留，但要用效果来说：「装上就能用，不用起服务、不装依赖」。
- **数字要有出处**：没有对比数据就不写「省 X%」这类话，用定性说法；有数据时，数字和测法一起写。
- 命令示例必须能直接复制运行；不确定的命令先在本机跑一遍。

### 5. 公开仓库红线

不写任何本机或私人信息：私有的工具名或模型名、中转站或供应商账号、账号被封或风控事件、内部机器名、个人邮箱、内部 issue 链接。需要提到时改成泛化说法（如「第三方模型有账号风控风险」），或者问用户要不要写。把这些词列成禁用词，交给第 7 步的脚本扫描。

### 6. 中英文

- 默认 `README.md` 是英文、`README.zh-CN.md` 是中文（GitHub 首页先看到英文，和多数开源项目一致）；指南对应 `docs/guide.md` / `docs/guide.zh-CN.md`。用户另有要求时以用户为准。
- 两份顶部都放 `[English](README.md) | [中文](README.zh-CN.md)`，标题和这一行之间空一行。
- **先写中文稿，用户定稿后再译英文。** 中文是工作稿，定稿后两份一起交；英文逐节对应，二级标题数量一致。英文同样不能出现内部术语，已有的英文命令表可以复用。
- 改了文件名就同步全仓的回链：`grep -rn "README" --include='*.md' --include='*.py' .`

### 6.5 许可证

README 末尾必须写明许可证，并且和 `LICENSE` 一致。没有 `LICENSE`、要换许可证，或用户问该用哪种时，读 [references/licensing.md](references/licensing.md)，里面有 Apache-2.0、MIT、PolyForm Shield 怎么选，换许可证的事实，落地清单，以及中英文措辞模板。要点：

- 先问用户想达到什么目的再推荐。公开的工具仓库一般用 Apache-2.0；只有项目本身可能被别人拿去当产品卖时，才建议 PolyForm Shield。用 Shield 时 README 必须写明它不是开源。
- `LICENSE` 用官方全文，逐字不改，并核对哈希。
- 换许可证不需要重建仓库，也不要改写历史；已经发布的旧版本仍按旧许可证。
- 选型和更换都由用户拍板，不要自己定。

### 7. 验收

```bash
python3 <本 skill 目录>/scripts/check_readme.py <仓库> --forbid 私有词1 --forbid 私有词2
# 只有一份 README：加 --en ''；文件名不同：--zh / --en 指定
```

脚本检查：中英二级标题数一致；前 6 行有互指的语言切换链接；README 以及它链到的 docs 里所有本地链接和锚点都存在；`LICENSE` 存在，两份 README 都提到了同一个许可证（Shield 还要检查 Required Notice）；禁用词。不需要许可证检查时加 `--no-license`。之后跑仓库自己的测试。

最后自己再通读一遍，逐条确认：技术信息没丢；没有量化承诺；没有私人信息；许可证说明和 `LICENSE` 一致；新读者读完第一屏就知道这东西为什么值得装。

### 8. 交付

在分支上改，向用户汇报改了哪些节、移出了什么、还有哪些措辞要用户定。commit、push、PR 和合并都按仓库和用户的既有规矩来，不自作主张。
