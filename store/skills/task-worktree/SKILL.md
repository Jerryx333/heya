---
name: task-worktree
description: 用独立的 Git 工作树隔离并行任务，核对合入和本地文件后按需清理。
---

# 管理 Git 工作树

## 建立工作树

- 先用 `git worktree list` 和 `git status --short` 核实已有工作树和本地改动。其他任务使用中的目录继续交由它们使用。项目已有工作树约定时沿用。
- 选择未被使用的分支名、目录和已核实的起点。例如在仓库执行：

  ```sh
  git worktree add -b task/example ../project-example BASE_REF
  ```

  用项目认可的分支名、路径和提交引用替换示例。进入新目录核对分支和提交，再按项目文档安装依赖。依赖尽量重建，按需向用户确认本地配置的来源和使用权限。
- 在该目录内修改、测试和提交。记录工作树路径、分支名、起点和验收结果，方便交接。

## 清理

- 确认目标工作树已闲置，任务提交已进入预期集成分支。普通合并可用 `git merge-base --is-ancestor` 核对提交包含关系。压缩合并需核对合入记录及实际改动。
- 在目标目录用 `git status --short --untracked-files=all --ignored` 检查未提交、未跟踪和忽略的文件。先保留需要交接的成果和配置，再移走可以重建的文件。
- 从另一个工作树执行 `git worktree remove PATH`，以核实的目录替换占位符。遇到 Git 拒绝移除就保留目录并核查原因。分支保留供追溯。
