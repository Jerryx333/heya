# 许可证：选型、落地与 README 写法

## 先问目的，再选许可证

| 想要什么 | 选 | 代价 |
| --- | --- | --- |
| 越多人用越好，几乎没有条件 | **MIT** | 没有专利条款，条款写得最简略 |
| 一样宽松，但署名和改动说明更正式，并且带专利授权 | **Apache-2.0** | 几乎没有；大公司法务最熟悉 |
| 别人可以用、可以改，但不许拿去做和它竞争的产品或服务（免费的也不行） | **PolyForm Shield 1.0.0** | 不算开源，只是公开源码（source-available），公司通常会回避 |

**常用的默认值**：公开的工具类仓库用 Apache-2.0，署名写作者自己的名字。只有在「这个东西本身能被包装成付费产品或服务、别人照搬去卖的风险真实存在」时，才考虑 Shield（公开源码的项目 leeguooooo/iphone-use 用的就是它，它的 `LICENSING.md` 写法值得参考）。

要建议用户收紧许可证之前，先把下面几点讲清楚：

- 许可证保护的是代码，保护不了思路；规则文件、脚本这类东西重写成本很低。
- 项目没几个用户时，最缺的是有人用。Shield 对「竞争」的定义很宽，形态、平台、语言不同都可能算，这会把想用的个人和公司挡在外面。
- 刚换过许可证又马上再换，会让人觉得项目方向不稳。
- GPL 对本地 CLI 基本约束不到：别人改了只是自己用、不分发，就不触发开源义务。

## 换许可证的事实

- 已经按旧许可证发布的版本，别人拿到后仍然可以按旧许可证用，收不回来。新许可证只管以后的版本。
- **不要为了换许可证去改写或清空历史**：起不到作用，还会丢掉 PR 记录，所有克隆也都得重新拉。只有历史里有私人信息或密钥时，才值得考虑改写历史，而且要单独评估。
- 不需要重建仓库：push 之后 GitHub 会自动识别新的 `LICENSE`。
- 只有一个作者、没有外部贡献者时可以随时换；有外部贡献时先问用户，必要时征得贡献者同意。

## 落地清单

1. `LICENSE` 用官方全文，**逐字不改**：
   - Apache-2.0：<https://www.apache.org/licenses/LICENSE-2.0.txt>。标准副本的 SHA-256 为 `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30`，也可以使用可信镜像，拷贝后用 `shasum -a 256 LICENSE` 核对。
   - MIT：SPDX 标准文本，只填写年份和版权人（`Copyright (c) 2026 作者名`）。
   - PolyForm Shield：<https://polyformproject.org/licenses/shield/1.0.0>，第一行加上 `Required Notice: Copyright (c) <年份> <版权人>`，正文不改。
2. 中英两份 README 的许可证说明要一致，旧许可证名、致谢行和其它残留一并清理（`grep -rn -i "MIT\|license\|许可" --include='*.md' .`）。
3. Shield 或者带第三方代码时，加一个 `LICENSING.md`，写清楚三件事：哪些内容受本许可证约束；第三方代码、字体、数据保留各自的许可（全文放在 `licenses/`）；以前按 MIT 发布的版本仍按 MIT。
4. 姊妹仓库尽量统一许可证；不统一时，确认它们彼此兼容。

## README 写法

放在「参与贡献」那一节的末尾，或者单独设一个「许可证」二级标题。中英文要对应，二级标题数要一致。

**Apache-2.0 / MIT**（一句话就够）：

- 中文：`许可证：[Apache-2.0](LICENSE)。`
- 英文：`License: [Apache-2.0](LICENSE).`

**PolyForm Shield**（必须说清楚它不是开源，以及限制了什么）：

- 中文：`本项目原创代码采用 [PolyForm Shield 1.0.0](LICENSE)，属于源码可用（source-available），不是 OSI 定义的开源许可证。允许符合条款的非竞争用途（包括商业用途），禁止用它提供与本软件竞争的产品或服务（免费的也算）。第三方代码保留各自许可，详见 [LICENSING.md](LICENSING.md)。`
- 英文：`[PolyForm Shield 1.0.0](LICENSE). This project is source-available, not OSI open source. Non-competing use, modification and distribution are permitted, including commercial use; providing a competing product or service, including a free one, is prohibited. See [LICENSING.md](LICENSING.md).`

徽章可选，例如：`![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)`。徽章里的许可证名要和 `LICENSE` 一致。

`check_readme.py` 会从 `LICENSE` 识别许可证种类，检查两份 README 是否都提到了它；对 Shield，还会检查第一行是否有 `Required Notice`。
