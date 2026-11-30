export const MOVED_HERE = '这个任务是从另一台电脑搬过来跑的：关任务、重开、改派单名单只有那台的主会话能做。把要做的事写进回报。';
// What a task run here for another computer hears when its ledger call did not go through (computers/ledger.ts).
export const LEDGER_ERRORS: Record<string, string> = {
  'watch-old-origin': '发起那台电脑还没更新到支持停止条件的版本，等那台更新后再操作',
  'watch-old-origin-cancelled': '发起那台电脑还没更新到支持停止条件的版本，已撤销这个定时，等那台更新后再排',
  'watch-old-origin-no-id': '发起那台电脑还没更新到支持停止条件的版本，回复缺少有效定时编号，无法撤销，请核对发起端定时',
  'watch-old-origin-cancel-failed': '发起那台电脑还没更新到支持停止条件的版本，撤销未成功，请先在发起端核对并取消，等那台更新后再排',
  'watch-old-origin-cancel-pending': '发起那台电脑还没更新到支持停止条件的版本，撤销尚未确认，已保留重试，请核对发起端定时',
  pending: '发起这个任务的电脑现在连不上：这一步已经先存着，连上后自动补办，办好会给本任务发一条说明。回报里如实写「还没办成，连上后补办」，别说已经办好',
  'old-origin': '发起这个任务的电脑上的 Heya 版本太旧，还不能替搬过来的任务办这一步。把要做的事写进回报，请那边的主会话代办',
  unreachable: '发起这个任务的电脑现在连不上，没有查到',
  task: '发起这个任务的电脑认为这个任务已经不在这台跑了，没有执行',
  'not-moved': '这个任务不是从别的电脑搬来的',
};
export const taskUsage = 'task: 用法 pal task start --title <标题> [--cwd <目录>] [--ro | --worktree] [--autopilot] [--model <模型>] [--effort <档位>] [--seat <名> | --kind claude|codex|agy] [--machine <电脑>|local] [--allow write=<座位>[+<座位>…],review=<座位>,draft=none] (<说明>|-) | pal task autopilot off <原因> | pal task autopilot log [<编号>] | pal task send <编号> (<文字>|-) | pal task list | pal task close <编号> [理由…] | pal task reopen <编号> [(<补的话>|-)] | pal task title <标题> | pal task web | pal task order [--do <做什么> --not <不做什么> --where <文件和现状> --accept <验收命令或证据> --risk low|medium|high [--id <编号>]] | pal task pick [--order <单号>] [--dir <派单工作目录绝对路径>] [--need write,image,shell] [--review] [--no-net] | pal task order --run <单号> --seat <实际座位> --run-id <运行目录> [--dir <派单工作目录绝对路径>] [--review] | pal task order --result <单号> pass|fail [哪条没过] [--review] | pal task self <原因> | pal task tier small|simple|complex "<一句理由>" | pal task rules <主题> | pal task plan <步骤>… | pal task plan --done <第几步>… (--check <命令> | --evidence <文件绝对路径> | --unverified <为什么验不了>) | pal task plan --undo <第几步>… | pal task end done|external [一句说明] | pal task end ask|do --item <事项> [一句说明] | pal task allow <编号> write=<座位>[+<座位>…],review=<座位>|none,draft=…';

export const taskEventsUsage = 'pal events [--task <编号>] [--json] | pal task wait <编号> --until done|closed [--timeout <秒>] [--json]';

export const jsonHelp = `用法：以下 pal 命令接受 --json。任务查询的文件权限和代理 token 仅用于本机命令级判定。

| 命令 | 终端主人 | 主会话 | 任务会话 | 其他会话 | 凭据或条件 |
| --- | --- | --- | --- | --- | --- |
| \`pal events --json\` | 全部 | 未锁定 | 拒绝 | 拒绝 | 本机库，代理需有效 token |
| \`pal events --task <编号> --json\` | 所选任务树 | 未锁定 | 自己及子孙，未锁定 | 拒绝 | 本机库，代理需有效 token |
| \`pal task wait <编号> --until done|closed --json\` | 可用 | 未锁定 | 自己及子孙，未锁定 | 拒绝 | 本机库，代理需有效 token |
| \`pal task audit <编号> --json\` | 可用 | 拒绝 | 拒绝 | 拒绝 | 本机库，拒绝非空 token |
| \`pal status --json\` | 可用 | 可用 | 可用 | 可用 | 本机状态 |
| \`pal outbox list --json\` | 可用 | 可用 | 可用 | 可用 | 本机库 |
| \`pal memory list --json\` | 可用 | 可用 | 可用 | 可用 | 本机库 |
| \`pal plugins --json\` | 可用 | 可用 | 可用 | 可用 | 本机配置 |
| \`pal privacy --json\` | 可用 | 可用 | 可用 | 可用 | 本机隐私状态 |
| \`pal toolkit --json\` | 可用 | 可用 | 可用 | 可用 | 本机缓存 |
| \`pal doctor --json\` | 可用 | 可用 | 可用 | 可用 | 本机检查 |
| \`pal doctor --heya --json\` | 可用 | 可用 | 可用 | 可用 | 本机检查，可加 --answer 或 --try-answer |
| \`pal settings --json\` | 可用 | 可用 | 可用 | 可用 | 本机配置和库 |
| \`pal team rules --json\` | 可用 | 可用 | 可用 | 可用 | 本机配置和库 |
| \`pal ai list --json\` | 可用 | 可用 | 可用 | 可用 | 本机配置和库 |
| \`pal seat list --json\` | 可用 | 可用 | 可用 | 可用 | 需座位目录及 aiwConfig |
| \`pal skills --json\` | 可用 | 可用 | 可用 | 可用 | 本机技能目录和缓存 |
| \`pal skills list --json\` | 可用 | 可用 | 可用 | 可用 | 同上 |
| \`pal review status --json\` | 可用 | 可用 | 可用 | 可用 | 本机库 |
| \`pal review pending --json\` | 可用 | 可用 | 可用 | 可用 | 本机库及复盘文件 |
| \`pal todo list --json\` | 可用 | 可用 | 可用 | 可用 | 本机库 |
| \`pal shadow summary --json\` | 可用 | 可用 | 可用 | 可用 | 本机库，可加 --days N |
| \`pal shadow rework --json\` | 可用 | 私密座位 | 私密座位 | 拒绝 | 本机库，代理按 history task 校验，可加 --days N |
| \`pal agents migrate --dry-run --json\` | 可用 | 可用 | 可用 | 可用 | 本机配置，可加 --aiw-local <路径> |
| \`pal app cloud status --json\` | 可用 | 可用 | 可用 | 可用 | 本机云账号状态，无需联网 |
| \`pal deploy --json\` | 可用 | 可用 | 可用 | 可用 | 编排机部署库和编排任务 ai.pal.deploy，非编排机经 SSH 转发；可加 ref、--no-wait 等，见 \`pal deploy\` 用法 |
| \`pal deploy status --json\` | 可用 | 可用 | 可用 | 可用 | 编排机部署库，非编排机经 SSH 转发；可加编号，可能刷新手机安装状态 |
| \`pal deploy rollback --json\` | 可用 | 可用 | 可用 | 可用 | 编排机部署库和编排任务 ai.pal.deploy，非编排机经 SSH 转发；可加 --to <提交> |
| \`pal setup windows check --json\` | 可用 | 可用 | 可用 | 可用 | Windows x64 |
| \`pal setup windows status --json\` | 可用 | 可用 | 可用 | 可用 | Windows x64 |
| \`pal setup windows ensure-tool <工具> --json\` | 可用 | 拒绝 | 拒绝 | 拒绝 | Windows x64，拒绝非空 token，可加 --path <路径> |
| \`pal setup windows init --agent claude|codex --json\` | 可用 | 拒绝 | 拒绝 | 拒绝 | Windows x64，拒绝非空 token，可加 --port <端口> |
| \`pal setup windows probe-account <分身> --json\` | 可用 | 拒绝 | 拒绝 | 拒绝 | Windows x64，拒绝非空 token |
| \`pal setup windows apply-account <分身> --json\` | 可用 | 拒绝 | 拒绝 | 拒绝 | Windows x64，拒绝非空 token |

「可用」仍需本机文件权限和相应配置。现有命令的权限列描述 CLI 自身检查，工具守卫另行执行。\n`;
