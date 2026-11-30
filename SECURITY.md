# Security Policy

[English](#reporting-a-vulnerability) | [简体中文](#报告漏洞)

## Reporting a vulnerability

Please do **not** open a public issue for security problems.

Report vulnerabilities privately through GitHub: open the repository's **Security** tab and click **Report a vulnerability**, or go directly to <https://github.com/Jerryx333/heya/security/advisories/new>.

Please include:

- the affected Heya version and operating system;
- what an attacker could do (impact and scope);
- the minimal steps to reproduce.

Remove API keys, account details, private files and other sensitive data before you submit. Keep discussion in the private advisory until a fix is released.

## Supported versions

Security fixes land on the `main` branch and in the next official release.

## Security model in brief

- Phone and computer talk through the Heya relay over an end-to-end encrypted session with forward secrecy; the relay cannot read task content.
- Actions that need approval wait for your decision. An approval covers only that one action with those exact parameters, and pending approvals are rejected automatically after 60 minutes by default.
- Secrets are read at runtime from your keychain or environment and are never written into the repository or logs.

---

## 报告漏洞

发现安全问题时，请**不要**公开提 Issue。

请通过 GitHub 私下报告：打开仓库的 **Security** 页，点「Report a vulnerability」（报告漏洞），或直接打开 <https://github.com/Jerryx333/heya/security/advisories/new>。

请写明：

- 受影响的 Heya 版本和操作系统；
- 漏洞的影响和范围；
- 最少的复现步骤。

提交前请删掉密钥、账号资料、私人文件等敏感内容。修复发布前，请在私密通告里沟通细节。

## 支持的版本

安全修复会进入 `main` 分支和下一个官方版本。

## 安全设计简述

- 手机和电脑经 Heya 中转通信时，双方建立具备前向保密的端到端加密连接，中转看不到任务内容。
- 需要批准的操作会等你决定。批准只对那一次操作和那组参数有效，默认 60 分钟内未处理自动拒绝。
- 密钥在运行时从钥匙串或环境变量读取，不写进仓库和日志。
