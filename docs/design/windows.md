# Heya 后台上 Windows

2026-11-24 定稿。两份设计骨架对比后合成：B（执行方，读 herdr-core v0.1.22 源码）为底，A（主导）补「平台判断只在一处」和第 2 期的取舍。原稿在任务证据目录 `设计A.md`、`设计B.md`。

## 分期

| 期 | 做什么 | 验收 |
|---|---|---|
| 1 ✅ | 桌面端（apps/desktop）能交叉编译出 Windows 程序 | e9d0edb1 |
| 2（本期） | 后台在 Windows x64 上手动启动，经 hc 拉起 Claude Code / Codex 当主导，能收发消息 | 见下「第 2 期验收」 |
| 3（本期） | 无人登录开机自启、密钥私有文件加固、独立评审 6 项低风险、中文用户名 | 见下「第 3 期」 |
| 4（本期） | 朋友版：安装包、首次引导、管理员代装开机自启、桌面端、手机经中转、字节码与更新 | 见下「第 4 期」 |

## 第 2 期验收

1. Mac 不受影响：现有测试全过，重启后台后主导收发正常。
2. 能出 Windows x64 后台包（Node + heya + aiw），在 Windows 上 `heya` 能启动、能报版本。
3. Windows 上 Claude Code 当主导，收发一轮；国产模型和 Claude 自己登录两种都要验。
4. Windows 上 Codex 当主导，收发一轮。
5. 用户名或路径里有中文、空格时也能用；后台重启后，hc 里正在跑的会话不断。

## 平台边界：`src/platform/`

- `process.platform` 只许出现在 `src/platform/` 里，typecheck 脚本负责检查（A）。业务模块调用接口，不自己判断平台。
- POSIX 实现原样搬现有逻辑，Mac 行为一个字节都不变：路径、0600/0700、`/bin/cat`、进程组、sh 引号、256 KiB 启动行上限，全部保持。
- 接口沿用 B 的签名：`LocalIpc`、`Commands`、`LocalProcesses`、`PrivateFiles`、`CredentialStore`。

### hc（B，核实自源码）

- Windows 默认 RPC 管道：`\\.\pipe\herdr-core-<user>-<session>.sock`
  - `<user>`：取 `USERNAME`，只保留 ASCII 字母和数字，大小写不变。
  - `<session>`：heya 使用配置里的 hc 会话（默认 `heya`）。手动启动 hc 时用 `HC_SESSION` 指定同名会话。会话名去掉首尾空白，空值按 `default`，拒绝路径非法字符、`.` 和 `..`。
  - 端点优先级：非空 `HC_SOCKET` > `herdr-core/config.toml` 的顶层 `socket` > 默认值。配置根目录依次取非空 `XDG_CONFIG_HOME`、`APPDATA`、用户目录下的 `AppData/Roaming`。覆盖值须是本机命名管道。
  - 中文用户名过滤后可能变空，或和别人撞名：默认管道保留空用户名以匹配 hc。启动器落地时显式设 `HC_SOCKET`，避免撞名。
- 启动 CLI 时，Windows 用 `terminal.run` 直接传 `argv`，不拼 cmd 命令行；首条提示一律走启动后送达（`promptDropped`）。Mac 维持登录 shell 加 `exec` 的做法。

### hook 和启动器

- hook 通道（2026-11-24 改，取代原先的命名管道方案）：Windows 上只监听 `127.0.0.1` 的随机 TCP 端口，端口和一个随机通道令牌写进 `HEYA_HOME/agent/hook-endpoint.json`，文件按私有文件的规则保护。客户端先发送随机数，后台返回自己的随机数及用通道令牌计算的 HMAC。客户端验证后台后才发送请求。请求和响应分别用两个随机数和各自的方向标识计算 HMAC，`poke` 同样认证；通道令牌不经过连接，结构化请求还照旧校验会话令牌。
  - 不用命名管道的原因：Node（libuv）建监听管道时没有设置 `PIPE_REJECT_REMOTE_CLIENTS`，别的机器的客户端也能尝试连接，要拒绝就得靠原生 helper（Node v24.22.2 的 `deps/uv/src/win/pipe.c` 第 505–513 行）。绑定回环地址从协议层面就只接受本机连接，第 2 期不用原生 helper 也能满足。
  - 第 3 期安全评审时再定：要不要换回命名管道，加原生 helper 设 DACL。POSIX 仍用 Unix socket，行为不变。
- Windows 下，heya 生成给 Claude Code 的 hook、statusline 和 apiKeyHelper 命令，都写成绝对路径的 `node.exe <入口> …`，按 Claude Code 在 Windows 上实际用的解释器加引号。新增 `bin/heya.cmd`，给人手动用。Mac 的 sh 入口不动。
- Codex 的 Windows hook 用 PowerShell 调用运算符 `&`。每次回调要启动一个 PowerShell，普通回调给 60 秒，守卫回调在原时限上加 30 秒。
- Windows 上的 doctor 与启动前检查按 PATH 解析 Claude Code / Codex，再读取该文件的版本。启动把通过检查的绝对路径交给 hc，最低版本分别为 2.1.295 和 0.165.0。
- 读密钥：Windows 供应商用 `node.exe <heya>/src/cli.ts read-secret <id>`。`heya init` 和 `heya account add` 写入的 API 密钥，以及免费桥密钥用同一入口的 `read-key-file <绝对路径>`，只读 `HEYA_HOME` 下的 API 密钥文件和免费桥密钥文件。配置校验识别对应的固定 argv 形态。

### 后台进程

- 手动启动，跳过 launchd、standby 和 relay 服务的安装，在 Windows 上明确提示「这期请手动启动」。`heya init` 省略 launchd 配置，优先从 PATH 找 `herdr-core`、其次找 `hc`，均找不到时使用 `%LOCALAPPDATA%\Programs\herdr-core\herdr-core.exe`。
- 子进程用 Job Object 或 `taskkill /T` 结束进程树。`ssh` 和 `git` 按 PATH 找；`ps` 换成 Win32 进程查询；查不到时标为未知，不能因此误杀。
- 私有文件：第 2 期用 `icacls` 去掉继承并授权当前用户。复查通过 `icacls /save` 读取 DACL，要求受保护且至少有一条当前用户的允许项，额外允许项限于 LocalSystem 和内置 Administrators。失败时明确报错并保留底层原因。
- `HEYA_HOME` 环境变量优先。Windows 默认在 `%LOCALAPPDATA%\Heya\heya`，daemon 启动时保护状态目录；打开状态库前也保护已存在的数据库、WAL 和 SHM 文件。
- Windows 的 CIM 进程查询提供 PID、父 PID、命令行和创建时间。进程组、终端 scope 和进程环境无法按 POSIX 的方式确认时，会话仍按未知处理。
- Windows 的前台入口为 `bin\heya.cmd daemon`，Ctrl+C 走 daemon 的常规关闭路径。服务安装和 daemon 重启命令提示手动启动。

### 引擎

- `scripts/engine.ts` 加 `--target darwin-arm64|win-x64`。win-x64 用官方 `node-v26.12.1-win-x64.zip`，SHA-256 `b3efd5c7…25e2b4`（出自 nodejs.org SHASUMS256）。
- 字节码只能用目标平台的 Node 来编。第 2 期 Windows 包先带打包后的 JS，只给老板自己测；字节码到第 4 期在 Windows 机器上编。

### aiw

- 第 2 期只做到能导入，不跑派单。加 `platform_lock.py`、`platform_process.py`，POSIX 委托原实现。Windows 上派单能力标为不可用，第 4 期验收也排除派单（见下）。

## 第 3 期（2026-11-25 定稿）

两份设计比对后合成：B（执行方，读 hc v0.1.22 源码和本仓库）为底，A（主导）补实测结论和取舍。原稿在任务证据目录 `设计/第3期-设计A.md`、`设计/第3期-设计B.md`。

### 验收

1. 测试机重启后停在登录界面、没人登录，3 分钟内 hc 和后台自己起来，手机发消息 Codex 主导能回。
2. 密钥（老板选「不存 Windows 密码」）：只存在 HEYA_HOME 私有目录的文件里，启动和 doctor 逐个复查权限，别处不落明文。
3. 独立评审的 6 项低风险问题全部处理，每项有测试。
4. 中文加空格用户名的 Windows 用户能装能跑，和别的用户互相读不到密钥。
5. Mac 不受影响；本期代码另做一次独立评审，中等以上问题修完再实机复测。

### 实测前提（测试机，`第3期-摸底-不登录启动.txt`）

- 计划任务 S4U（不存密码）开机能跑：session 0 里 node、hc、Codex 可运行，网络通；任务结束后它起的 hc 仍活着。
- S4U 下凭据管理器看不到用户凭据；DPAPI（当前用户）没人登录时拒绝访问。所以第 2 期设想的「凭据管理器」不做，`CredentialStore` 在 Windows 上就是私有文件。
- Tailscale 需开无人值守（不归 Heya 管，doctor 只提示）。

### 开机自启：计划任务 + 监督器

- `heya service install`（Windows）：每个安装一个计划任务，名字由用户 SID 和规范化 HEYA_HOME 派生。开机触发、延迟 60 秒；S4U、最低权限；允许电池、无执行时限、MultipleInstances=IgnoreNew、失败 1 分钟后重试。动作是固定绝对路径的 `node.exe` 加启动脚本，没有 shell 展开，任务定义里不带密码、密钥和继承的环境。注册后回读 SID、LogonType、动作、触发器核对。安装前检查当前令牌的管理员权限，并优先从 LSA 查询批处理登录权及拒绝项，按当前用户和组 SID 比对。LSA 查询失败时导出合并策略，缺少权限节时再导出本地策略。管理员令牌的批处理登录权无法确认时按 Windows 默认给出警告并继续，确认缺权或被拒时停止。普通用户即使获授 SeBatchLogonRight 也无法自行注册这种开机任务。安装失败时可在登录后手动运行 `heya daemon`。本期暂不支持管理员代装，注册人和运行人 SID 必须一致。`heya doctor` 报告当前令牌和批处理登录权，无法读取策略时标为未知。
- 任务运行 `service run` 监督器（`src/daemon/windows-supervisor.ts`）：
  1. 占 `runtime/windows-supervisor.lock`（复用 `src/daemon/lock.ts` 的锁机制，不靠删锁文件抢占）。
  2. 从安装记录读取 HC_SESSION 和 HC_SOCKET。管道不可连时通过 WMI 启动独立进程，以白名单环境运行 `herdr-core server start --json`，最多等 30 秒，管道身份核验通过后才启动 daemon。
  3. 前台起 daemon（daemon 照旧拿 `daemon.lock`）；启动准备及异常退出按退避重试，连续 8 次失败后改为每 5 分钟重试。任务定义不匹配或配置校验确认无效时记录原因并退出。
- 新安装记录使用 `heya-<pipeSuffix 前 12 位>`，让 hc 的状态目录和管道都按安装隔离。`service install` 把旧 `heya` 记录迁到同一后缀派生的新会话，提示用户自行结束旧默认会话。daemon、attach、status 和 doctor 使用记录中的会话及管道。
- 登录不另起：只注册开机触发器，用户登录后看到的就是同一个实例。手动 `heya daemon` 在任务已注册时改成查询或请求启动这个任务；两条路撞上时由锁裁决。
- `heya daemon restart [--if-idle|--now]`：Windows 上启用现有 `RestartQueue` 和 `RESTART_DUE` 退出，由监督器起新 daemon，`--if-idle` 排队后立即返回 0，`--if-idle --wait` 和 `--now` 等待新实例就绪。**不用停计划任务来重启**，hc 和已有终端不动。
- `heya status --json`、`heya doctor`：任务状态、上次结果、SID 和定义是否一致、hc 和 daemon 是否就绪、Tailscale 是否无人值守。
- 监督器写运行快照（代际、PID 加创建时间、就绪状态、错误码、脱敏错误详情）。计划任务的监督器故障和 daemon 输出写入 `HEYA_HOME/logs/windows-service.log`，按 5 MiB 轮转，共保留三份。status 和 doctor 显示日志路径。安装逐步输出耗时，就绪等待上限为 120 秒。任务的 Node 路径变化时 doctor 提示重新安装；仅 Node 路径不同的任务可由 install 重新注册。

### 密钥：私有文件

- 保留现有 `Keychain`/文件密钥的调用形状。私有 DACL 要求：禁继承，所有者是安装用户 SID，只显式允许该 SID 和 SYSTEM（去掉第 2 期放行的管理员组），拒绝重解析点、多硬链接和越界路径；状态目录只能在本机 NTFS 上，拒绝 UNC、映射盘和 EFS。
- 启动和 doctor 逐个复查密钥目录、密钥文件、端点文件、数据库；检查包含各账号的 Codex 登录凭据。DACL 不对时重写完整所有者和访问规则，修不好时后台拒绝启动，doctor 报具体路径。
- 读密钥（评审低-5）：Node 先打开拿 fd，对同一 fd 做 fstat（类型、大小、链接数），再从同一 fd 限长读。DACL 按句柄核对需要 PowerShell，这台机器冷启动 12–21 秒，放在每次读密钥路径上太慢，所以只在启动、doctor 和写入时核对；目录本身已是私有，路径被替换的窗口靠目录权限挡。（A，取代 B 的每次读都走 PowerShell 句柄核对）
- 明文盘点：配置只存读密钥命令；Claude 用 apiKeyHelper、Codex 用 auth command，密钥不进环境变量（已核实）；`account add` 只读 stdin。hc 服务器环境和 RPC 终端环境都改成白名单（系统路径、profile、locale、代理、证书和 CODEX_HOME）；daemon 继承父进程环境，剔除已知敏感变量和 HC_*。测试用唯一假密钥扫任务 XML、argv、hc 终端环境、日志、转录、临时文件，记录命中位置。
- 本期不做（记为已知限制）：会话令牌 `HEYA_AGENT_TOKEN` 仍经环境变量下发（同一用户可见，Codex shell snapshot 会写入用户目录）；改用私有票据文件会动到 Mac 合同，留到以后。订阅登录（Claude 登录、ChatGPT 登录）在无人值守下是否可用不在本期验收，本期只保证 API 密钥账号。

### 评审的 6 项低风险

| # | 改法 |
|---|---|
| 1 未鉴权连接 | 第一阶段从 accept 起给 nonce 1 秒，之后给鉴权请求 5 秒，每阶段不因分段到达而顺延。Windows 客户端在请求发出前遇到断连时退避后重试一次。补未鉴权和总连接上限（32/128），超了立即断；计数在 error、close、鉴权成功时准确释放。 |
| 2 hc 管道撞名 | init/install 生成 128 位随机持久后缀，写进 `runtime/windows-install.json`。监督器、daemon、attach 提示、所有本安装的 hc 客户端都用同一个显式 HC_SOCKET，并覆盖继承的 HC_SOCKET/HC_SESSION。旧配置没有这一项时退回默认名；切到新管道需要重开会话。管道名可见。hc v0.1.22 首次创建使用 `FILE_FLAG_FIRST_PIPE_INSTANCE`，DACL 只允许运行 SID 和 SYSTEM。监督器和 daemon 均核验管道服务端身份，见下文。 |
| 3 私有文件被占用 | rename 遇共享冲突（EPERM/EBUSY/EACCES）退避重试 50/100/200/400 毫秒加抖动；ACL 拒绝不重试。失败保留旧文件，清掉临时文件。 |
| 4 删账号大小写 | Windows 受管路径统一规范化，按文件身份（卷序列号 + 文件 ID）判断是不是同一个文件，不靠转小写；只在最后一个引用删除时才删文件。 |
| 5 读密钥窗口 | 见上「读密钥」。 |
| 6 heya.cmd URL | 启动器改为固定相对位置的 Node bootstrap，用普通文件路径启动，再在 Node 里用 `pathToFileURL` 加载 compile-cache 和 CLI；路径含中文、空格、`#`、`%`、括号都要测。计划任务也走这个 bootstrap。 |

### 中文用户名

监督器准备 hc、daemon 启动以及本机 RPC 和 attach 建连前，复用各自的 PowerShell 进程，用 Win32 打开一条禁止服务端模拟客户端身份的探测连接。探测不发业务数据。`GetNamedPipeServerProcessId` 取得实际服务端 PID，再从该进程句柄读取创建时间。PID 或创建时间变化时，重新核对令牌用户 SID 与安装 SID，以及映像路径与安装记录中 hc 可执行文件的规范路径。旧记录缺少可执行路径时使用私有配置的路径。连接失败后清除核验缓存。管道缺失时启动流程可启动 hc，身份不符或无法核验时报告冲突并停止发送。PowerShell 只在首次核验或辅助进程失效时启动。

Windows 在向现有管道增加实例时要求 `FILE_CREATE_PIPE_INSTANCE`。hc v0.1.22 的正常实例存活期间，未获其 DACL 权限的用户不能增加实例。仍有竞态：探测通过后，如果 hc 恰好退出、合法管道名称释放，并且其他本地用户在真正的 RPC 或 attach 连接建立前抢先创建同名管道，真实连接可能落到替代实例。攻击者须知道管道名并命中这个交接窗口。

在测试机新建本地标准用户（中文加空格），走一遍 install、无人登录启动、Codex 主导收发；两个用户互读对方的 HEYA_HOME、密钥文件、端点文件、hc 管道都要被拒。hc 管道的 DACL 只授权所属 SID 和 SYSTEM（B 读 hc v0.1.22 `platform/windows.rs:197`、339–350）。

### 升级

只有老板的测试机装过第 2 期。install 先只读盘点（HEYA_HOME、账号、hc 进程和终端、旧的登录自启任务、文件 ACL），旧的手动 daemon 还在跑就停下报告，不杀未核实的进程；然后收紧 ACL、写安装记录、注册任务并立刻运行一次，hc 就绪、daemon ready 才算成功，最后禁用第 2 期测试用的登录自启任务。重复 install 复用原来的后缀和任务名。

### 第 3 期提交顺序

1. 本设计。
2. 私有文件原语：替换重试、同 fd 读、删账号按文件身份、heya.cmd bootstrap（低-3、4、5、6）。
3. 回调连接上限（低-1）、hc 白名单环境、显式 HC_SOCKET（低-2）、密钥复查和明文扫描。
4. 监督器、计划任务、daemon restart、status/doctor。
5. 实机验收、独立评审、修复。

## 第 4 期（2026-11-25 定稿）

两份设计比对后合成：B（执行方）为底，A（主导）改三处：安装全部每用户、提权段只做两件事、字节码先在测试机编。原稿在任务证据目录 `设计/第4期-设计A.md`、`设计/第4期-设计B.md`。

### 验收

1. 干净 Windows 用户双击安装文件 → 打开 Heya → 首次引导装好 herdr-core 和 Codex（或 Claude Code，含 Git）→ 加国产模型或中转站账号 → 当主导收发一轮，全程不敲命令；中文空格用户名、已有旧版 Codex、杀毒拦截要考虑。
2. 管理员账号：安装时一次 UAC 授权，给自己注册 S4U 开机任务，重启无人登录 3 分钟内能回复。普通账号：登录后自动启动，不做无人登录。
3. Windows 桌面端主窗口、对话、切换主导可用。
4. 手机经中转配对 Windows 后台并收发。
5. Windows 上编的字节码引擎；朋友版能收到更新（实际演练一次升级）；Mac 不受影响；独立评审。
不做：代码签名证书（SmartScreen 会提示）。Windows 版派单见下文。」。）

### 安装布局（A）

- 全部每用户：`%LOCALAPPDATA%\Heya\` 下 `HeyaHost.exe`（稳定小入口）、`versions\<release-id>\`（整版：Heya.exe、engine\node.exe、heya 字节码、release.json）、`active.json`（active/previous/pending/generation，带校验的同卷替换）、`heya\`（HEYA_HOME，沿用第 3 期）、`tools\`（受管 Git/hc/CLI）、`updates\`、`desktop\`。
- S4U 任务以用户本人身份运行，用户可写的入口只能以本人权限执行，不构成提权；所以不建 Program Files 机器层，应用更新不需要管理员。
- 安装器：mygo 自带 NSIS 模板（`RequestExecutionLevel user`）+ 钩子。
- 先验（`第4期-先验-普通账号代装开机任务.md`）：S4U 任务只能由本人以管理员身份给自己注册；管理员或 SYSTEM 代注册别人的会被拒（COM 接口还会悄悄把身份换成调用者）。所以：
  - 当前用户是管理员：安装末尾以同一账号 UAC 提权运行 `heya service install`（第 3 期路径），给自己注册 S4U 任务。
  - 当前用户是普通账号：不提权，注册「登录时运行」的本人任务（Interactive 登录类型，普通用户可给自己建），登录后自动起 Host；界面和 doctor 写明「这台电脑上 Heya 要登录后才运行」。
  - 不存密码、不做系统服务代起。如有需要，再评估系统服务方案。
- 任务动作指向 `HeyaHost.exe service`；Host 在 S4U 下核对令牌 SID 与安装记录，按 `active.json` 启动对应版本的 node + bootstrap `service run`。
- 每用户发行版只接受固定的 `%LOCALAPPDATA%\Heya\heya`。任务参数是 `service <安装键>`，安装键为当前 SID 的 SHA-256 前 32 位十六进制字符，两种登录模式共用；Host 还会核对 `heya\runtime\windows-install.json` 的 SID 和 HEYA_HOME。任务名继续按 SID 和 HEYA_HOME 派生。
- `active.json` 四个字段均须存在。`active` 为发行 ID，`previous` 和 `pending` 为发行 ID 或 null，`generation` 为非负安全整数。发行 ID 用 ASCII 字母数字开头，其余字符可用 ASCII 字母数字、点、下划线、连字符，最长 128 字符，拒绝尾点、Windows 设备名和多层路径。更新 Host 另写可选的 `testing`、`failed`、`retryCount`、`retryAfter`，记录试启动、失败版本及下一次试启动时间。读取时兼容旧的 `trialSnapshot` 字段。Host 检查活跃版目录、引擎入口及 `release.json` 的文件类型和重解析属性。引擎沿用 win-x64 包的 `engine\heya\bin\heya-bootstrap.mjs`。

- 覆盖安装在切换前检查本安装目录下是否还有桌面进程。旧版仍运行时，安装器提示从托盘退出并重试，静默安装返回失败。桌面启动与版本切换共用 Host 启动锁。随后比较固定 Host 的 SHA-256。散列不同时，在更新锁内同卷暂存新映像，把旧映像改名为唯一的 `.old` 再落新文件。运行中的 Host 继续使用旧映像，监督器、daemon 和 hc 继续运行。新文件落位后才写 `active.json`，落位或记录写入失败时恢复旧 Host，并把本次新解包的版本退回暂存目录。后续 Host 启动时重试清理仍在使用的旧映像。朋友版签名整包更新只安装版本目录，固定 Host 仍通过安装器更新。

### 首次引导、桌面端、手机、更新

- 首次引导、桌面平台边界、手机 relay、更新事务与卸载：按设计 B（证据目录 `设计/第4期-设计B.md` 各节）。要点：引导状态以实物探测为准、可中断恢复；工具装进受管目录并以绝对路径绑定；桌面自动配对复用 `heya app pair --local`；更新整包、Ed25519 验签、新版本目录健康后才切 active，失败回退上一版；切换前等当前轮结束。会话入口见「Windows 朋友版检查更新与回退」。
- 桌面端在 Windows 上找后台：按 Host 的 active 版本定位，不扫 LaunchAgents/Homebrew；凭据用第 3 期私有文件规则（`internal/credfile` 的 Windows 实现）。macOS 专属能力（Apple Events、TCC 权限页、afplay、Quick Look、ditto、Terminal/Ghostty 打开）在 Windows 隐藏或换平台实现。

### 字节码与构建（A）

- 构建机通过 `HEYA_WINDOWS_BYTECODE_HOST` 指定 Windows x64 SSH 别名。每次使用独立的临时目录，由发行内同一个 node.exe 用固定随机种子和相对文件名编译 V8 code cache。正式转换在不同目录重复编译并逐文件比较，再验证 CLI、bootstrap、假密钥读取、agent hook、relay 入口及独立 HEYA_HOME 中 daemon 的状态和退出。七项冒烟通过后才标记 `bytecode:true`。
- 输入与输出各用一个 tar 通过 SCP 传输。Windows 校验输入归档 SHA-256，编译与冒烟通过后生成回执，记录输入归档、引擎文件树和回传归档的 SHA-256 及七项冒烟结果。Mac 核对输入与冒烟结果，校验回传归档后解包，校验引擎文件树后替换引擎，重建发行清单并打安装器。
- 远端编译与冒烟限时 15 分钟，SSH 命令有总时限，SCP 每 MiB 给 1 秒加 30 秒，最多 15 分钟。失败中止构建，远端失败时清理、本机退出时尝试清理。同一别名下次构建先重试本机记录的清理失败项，并回收至少一小时前遗留的同名前缀目录。正式包必须指定构建机，测试包可省略并构建 JS。设置 `HEYA_WINDOWS_PAYLOAD_OUT` 时须指定新目录或空目录。

### 第 4 期提交顺序

1. 本设计。
2. 先验小实验：普通账号经 UAC 代装 S4U 并无人登录开机；mygo NSIS 打包与 Windows 整版切换；无人登录时 relay 收发。
3. 安装记录、Host、提权小程序、任务适配。
4. 桌面平台边界、私有凭据、首次引导、自动配对、切主导（界面需老板登录桌面后实机看）。
5. 手机 relay 端到端。
6. Windows 字节码、朋友版更新/回滚/卸载。
7. 干净用户矩阵、独立评审、发布前复验。

## 第 2 期提交顺序

1. 平台骨架、hc 端点和直接 argv 启动，加 typecheck 检查。
2. Windows hook、启动器、statusline、读密钥。
3. 手动启动 daemon、工具和进程、私有文件。
4. win-x64 引擎。
5. aiw 跨平台导入。

每一步都要在 Mac 上全量测试通过，第 1、2、3 步合入后还要实际重启一次后台再验。

Windows Codex 的补按回车只检查最后一个输入框。未显示记号时，有状态行的输入框可与本批粘贴正文开头匹配，至少 40 字符。同一会话代际有另一批匹配此可见前缀时跳过。仍每批最多补按一次，最终送达由带记号的 hook 提交确认。

## 第 4 期首次引导后台

入口和阶段见 [后台运维分册](../spec/operations.md#windows-首次引导)。向导以工具探测、安装记录、活的 daemon 和 hc、配对记录、主导账号验证以及带唯一标记的主会话回复重建状态。工具绑定包含规范化绝对路径、版本及可执行文件的 SHA-256。已有第 2、3 期安装在完成新绑定前仍走原来的配置和启动路径。只有同 SID 的引导进程持有互斥锁时才更新恢复记录。

账号探测用账号目录中的候选账号与模型。探测成功记录候选证据，只有显式应用才切换主导。同一引导标记已有确认送达的回复时，配置或账号目录的升级会保留该完成状态。Codex API 候选拒绝联网搜索参数时关闭该功能重试一次，成功才保存账号设置。正常主导的同类失败只提示用户。首次引导和 doctor 拒绝含 `%` 的相关路径，计划任务与命令包装器可能展开百分号变量。

每用户安装的版本目录只存发行内容。Windows 启动入口将 Node 编译缓存放在
`%LOCALAPPDATA%\Heya\cache\<发行 ID>`，受管监督器和 hc 使用 HEYA_HOME
作为工作目录。覆盖安装校验同 ID 失败时，当前版与上一版原地保留并报错；
有待激活版本时先结束该次激活。未被引用的同 ID 目录移入
`versions\.invalid-*`，然后发布已校验的暂存目录。隔离目录随版本树卸载。


### Windows 朋友版检查更新与回退

- Host 启动一分钟后检查签名更新，之后每天检查一次。桌面菜单「检查更新…」也会调用固定 Host。覆盖安装若保留了旧 Host 进程，新定时检查随下次计划任务启动生效。下载与写入激活记录用不同的锁，Host 等写入锁最多 15 分钟。后台等当前轮空闲后切换，已打开的桌面继续运行。用户再次点快捷方式时，Host 若发现旧桌面仍在运行，会提示从托盘退出再打开。旧进程退出后，快捷方式从 active 记录启动新版。清理会保留运行中映像使用的旧目录；下次版本切换再清理，仍受回滚保留和会话引用保护。覆盖安装可取代 pending。
- Windows 安装器、卸载器、快捷方式、应用列表及桌面窗口共用 Mac 打包的图标源 `apps/desktop/resources/icon.png`。图标更换时运行 `apps/desktop/scripts/generate-windows-icon.sh` 重新生成 ICO 和两个 x64 PE 资源。正式包与测试包的「检查更新…」都调用固定 Host。
- 正式安装包和签名更新整包使用 win-x64 字节码引擎。Host 的更新校验使用构建时写入的引擎形态。测试包按本次引擎清单匹配 JS 或字节码，默认更新地址为 `example.invalid`。已装 JS 渠道的用户通过新安装器覆盖安装迁到字节码渠道，随后由新 Host 接收字节码更新。正式构建还需要更新公钥。
- 候选进程退出立即记失败，存活但未就绪最多试三次，间隔五分钟、十分钟。候选完整初始化（含主聊天、hc 及适用的 App 和中转就绪检查）后，监督器以原有 `daemonReady`、`hcReady` 和 `trialReady` 通知固定 Host。Host 核对监督器 PID 和试运行 ID 后提交 `active`，清空 `pending`。新 Host 回退时等相关进程退出并选择旧发行版。共享文件保留原地，包括试运行期间其他进程写入的更改。较早的固定 Host 仍按其自带的快照逻辑回退，需要覆盖安装才能更新 Host。
- 候选启动跳过供应商整理及同步写入。只有读到本版本成为 `active` 且 `pending` 为 null，才在同一进程运行一次候选延后的整理。配置有变化时沿账号设置使用的空闲检查请求重启。Windows 监督器按普通重启拉起 daemon，使主聊天、座位、派单和免费来源从同一份配置重新初始化。新主聊天请求可入队，待重启加载新配置后分发。
- 新建的受管 Codex 和 Claude Code 会话把回调和安装版读密钥命令交给固定 Host 转发。Claude Code 的 statusline 最多等 stdin 两秒。发现 Codex 进程或持久设置引用时暂缓清理旧目录，以保护此前已启动的会话。
- 后台空闲交接后，快照检查仅结束映像和参数均匹配本安装版本内旧式 statusline 的 Node 进程，并记录发行 ID 和 PID。其余版本内 Node 保留 15 秒退出窗口。试启动前若仍无法安全创建快照，最多尝试三次，间隔五分钟、十分钟，最终记录失败并继续旧版。旧固定 Host 须经覆盖安装换新，签名整包更新只替换版本目录。若旧 Host 仍在运行，进程清理随下次计划任务启动生效。
- 安装器的同 SID 提权子进程校验版本并调用系统计划任务模块注册、回读本人 Limited S4U 任务。正常权限的进程准备状态目录并启动后台。

Windows 桌面端与 Host 复用 `apps/desktop/internal/wininstall` 查找活跃版。桌面引导以 `heya setup windows status --json` 的阶段为准，后台由固定 Host 注册和启动。桌面凭据放在 `desktop/credentials`，经引擎复用 Windows 私有 DACL 写入。桌面日志在 `desktop/logs/heya.log`。桌面中英文目录的 Windows 覆盖只替换当前平台的词条。

引导验证通过后将主聊天选择写入 `agent_choice.main`。Windows 启动后台时用同一选择核对 hc 主会话的座位。座位有差异时走正常交接，已结束的会话把选择交给下一场，正在接管的备用 Agent 继续按备用规则处理。供应商合并时，会话的当前和待切换座位随账号别名改指。

Windows 安装包的固定 Host 使用 GUI 子系统，启动 Node 与任务管理子进程时禁止分配控制台。登录时运行与 S4U 的触发器和身份保持各自原有设置。桌面在每用户安装根的 `desktop/logs/heya.log` 记录启动和引导阶段。云会话放在版本树之外的 `desktop/credentials/cloud.json`，读写只使用本人及 SYSTEM 可访问的目录和文件。

Windows 退出后重新登录时先确认本机连接，再接通当前账号的手机。后台属于旧账号时，入网命令核对预期的旧设备 ID，认领成功后才替换云身份。见 [桌面连接分册](../../apps/desktop/docs/spec/connection.md#windows-退出后重新登录)。

### Windows 朋友版卸载（#1454、#1348）

- `setup-remove` 要求显式传 `keep-data` 或 `delete-data`。交互卸载在数据页记下勾选状态，静默卸载用 `keep-data`。桌面还在运行时 Host 返回 23，交互提示从托盘退出后重试。取消时记日志并退出。
- Windows 卸载程序以 `heya service uninstall --stop-hc` 注销任务，随后由引擎读取安装记录指定的管道和会话。管道可连时，以启动时相同的可执行文件核验管道身份，再用 `windowsHcEnv` 指定 `HC_SOCKET` 和 `HC_SESSION`，运行 `server stop --json`。身份核验、停止命令和等待管道断开使用同一个约十秒的期限。管道不存在或无人监听时跳过；拒绝访问时报告「hc 管道拒绝访问，需要提权停止」，停止失败返回非零。管理员的 S4U 任务使用未拆分的高完整性令牌，管理员组已启用，桌面普通权限无法连接它启动的 hc 管道。普通权限卸载失败时，复用卸载已有的 UAC 提权子进程。子进程注销任务后定位并校验引擎，以同一提权身份和固定的安装根下 `heya` 数据目录再次运行 `heya service uninstall --stop-hc`。`stop hc (elevated)` 步骤记录结果和失败原因。引擎不可用时仅注销任务并记录「未能停独立 hc」；引擎停止 hc 失败时，`setup-remove` 回滚，尝试恢复自启任务并保留文件。
- Host 检查桌面并持有桌面启动锁，注销本人的自启任务后，按映像路径和当前用户 SID 查找各版本目录、工具目录及固定 Host 的进程，排除自身。先请求窗口关闭，等三秒，再用核验过的同一句柄结束剩余进程，并记录其 PID 和映像。仍在运行的占用进程按名称和 PID 写入日志，Host 返回 24，卸载器列出这些进程。
- 停进程后取得更新锁。删除数据时若 `heya` 和 `heya.uninstalling` 并存，先删除上次已确认要删的 `heya.uninstalling`，再将 `heya` 改名为 `heya.uninstalling`。保留数据时将残留的 `heya.uninstalling` 记入日志并保留。改名遇访问拒绝或共享冲突时最多重试四次。旧 `pal` 目录使用同样的流程，改名为 `pal.uninstalling`。数据目录改名仍失败时，日志记录同 SID 下可能占用目录的 hc、Node、Codex 和 Claude 进程，查到候选进程时返回 24，卸载器显示映像名和 PID，请用户关闭后重试。安装目录外的进程仅列出。无法识别占用者的文件错误返回 1。
- 数据目录检查通过后清理上次残留的 `versions.uninstalling`，再将当前版本树改名为 `versions.uninstalling`。删除版本树前或删除失败时的回滚独立尝试恢复版本目录、`heya`、`pal` 和可恢复的自启任务，并汇总错误。版本树清理完毕后才删除其他文件。保留数据时清理 `active.json`、`cache` 和 `updates`。删除数据时继续清理工具、桌面凭据和其余文件，释放句柄后删除锁文件，最后删除 `heya.uninstalling` 和 `pal.uninstalling`。版本树清理完毕后的失败可继续重试清理。目录联接或符号链接只删链接，安装根自身是重解析点时拒绝卸载。
- Host 成功后卸载器删除快捷方式、Host 和卸载器自身，再删除 HKCU 卸载项。Host、`versions` 和 `active.json` 都缺失时可跳过 Host 直接收尾。选删数据时最后尝试移除空安装根，失败只记日志。卸载器和 Host 共写 `%TEMP%\Heya-uninstall.log`，记录所选模式、步骤、错误及 Host 状态。安装日志仍写安装根的 `install.log`。

## Windows 派单（2026-11-27 改定， 第 4 步）

Windows 版通过 aiw 向 WorkBuddy 派单。Qoder、豆包、千问在 Windows 上不接；OpenCode、Qwen Code 维持现状，添加面板写「Windows 上暂不支持」，后台拒绝添加。规矩同 macOS：测试机上按朋友方式真派一单拿回结果才算通，只读另测，实测过的版本才放开把关。Mac 和老板那台的行为不变（Windows 改动都在 Windows 分支里）。

- 派活组件：下载站放 x86_64 Windows 版 python-build-standalone 3.11.13（`WINDOWS_PYTHON`，固定 SHA-256），解到 `runtime/python-3.11.13/python.exe`，解压用系统自带的 `tar.exe`（Git 的 GNU tar 会把 `C:` 当远程主机）。
- aiw：引擎给 win-x64 固定能在 Windows 派单的提交（cli 行、agent_use 行，超时用 `taskkill /T` 收整棵进程树）。Node 不能不经 shell 启动 `.cmd`，heya 自己调用时直接用 Heya 的 Python 跑 `aiw_windows.py`。给会话写两份入口：`runtime/bin/aiw`（Claude Code 的 Git Bash）和 `aiw.cmd`（cmd、PowerShell，Codex），都强制 UTF-8。只在前台派：`--background`、`--deliver`、`--verify` 和 `bg`、`panel` 等子命令 aiw 在 Windows 上直接拒绝（退出码 64），提示词照写。主导不动手模式在 Windows 上仍不支持。
- WorkBuddy：Windows 只有国内版。每用户安装在 `%LOCALAPPDATA%\Programs\WorkBuddy`，版本取 `resources/app.asar` 里的 package.json（读档头，不解包）。agent-use 供应商名 `workbuddy-cn`，名录里仍是 `workbuddy`。免费账号不许用 hy3、hy4-preview 促销已过期，模型用 deepseek-v4.1-flash（国内版只许点名，不进轮换池）。5.11.3 实测只读，放开把关。
- agent-use 核心与 WorkBuddy 适配器：Windows 进程处理（管道读写用线程、`taskkill /T`、`msvcrt` 锁、补齐 Windows 启动必需的环境变量）和 Windows 路径、命名管道唤醒；macOS 引擎仍用原固定提交。
- 证据： 证据目录「第4步-Windows」。
