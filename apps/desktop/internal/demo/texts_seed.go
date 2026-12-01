//go:build js && wasm

package demo

import (
	"fmt"
	"sort"
	"strings"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// The demo's words are made up, all of them: no real person, Mac,
// task or account. Files named texts*.go are content to the ui-text check.

const (
	demoDevice = "演示 Mac"
	demoHome   = "/Users/demo"
)

var texts = struct {
	stopped, gotIt, onIt, followDone, chatReply, okSuggest string
}{
	stopped:    "已停下。要接着做就再说一声。",
	gotIt:      "收到，先列个计划。",
	onIt:       "在看你说的",
	followDone: "按你说的改好了：\n\n- 重新核对了一遍，前面的结论不变\n- 你提到的那一处已经补上\n\n还有要改的直接说。",
	chatReply:  "这是网页里的演示版 Heya，数据都是编的。点左上角「新任务」发一个试试，或者打开左边的任务看看回报。",
	okSuggest:  "按你定的做完了：两张抬头不对的发票先退回重开，另外 7 张已经填进报销单。\n\n报销单在成果里，打开就能看。",
}

func str(s string) *string { return &s }

// seed is the world a visitor finds: two tasks done, one waiting on a
// choice, one report unread and one running that finishes on its own.
func seed(now time.Time) *world {
	w := &world{tasks: map[int64]*task{}, nextID: 21, files: map[string]string{}, circle: newCircle(), seatModels: map[string]seatModel{}}
	ago := func(d time.Duration) time.Time { return now.Add(-d) }

	photos := &task{t: heyaapi.Task{ID: 21, Title: "旅行照片按地点整理", Status: "idle", Seat: str("claude"), Kind: "claude", CreatedAt: ms(ago(26 * time.Hour)), Dir: "Pictures"}}
	photos.say(ago(26*time.Hour), "owner", "把相册里这次日本旅行的照片按城市分好文件夹，重复的挑一张留下。")
	photos.plan("按拍摄地点分城市", "找出重复和连拍", "每组留一张最清楚的", "整理成文件夹")
	photos.tick(4)
	photos.report(ago(25*time.Hour), "照片整理好了：\n\n- 东京 214 张、京都 168 张、大阪 97 张\n- 连拍和重复的 63 组，每组留了最清楚的一张，其余放进「待删」\n\n「待删」里的你看一眼没问题就可以清掉。", 0)
	photos.seen = photos.t.LatestReport
	w.add(photos)

	downloads := &task{t: heyaapi.Task{ID: 22, Title: "整理下载文件夹", Status: "idle", Seat: str("claude"), Kind: "claude", CreatedAt: ms(ago(5 * time.Hour)), Dir: "Downloads"}}
	downloads.say(ago(5*time.Hour), "owner", "下载文件夹太乱了，按类型分一下，安装包用完的删掉。")
	downloads.plan("按类型分类", "找出已装过的安装包", "移到废纸篓")
	downloads.tick(3)
	downloads.report(ago(5*time.Hour-8*time.Minute), "整理完了：文档、图片、压缩包、安装包各一个文件夹；装过的 12 个安装包挪进了废纸篓（共 3.4 GB），没有删别的。", 1)
	downloads.output(ago(5*time.Hour-8*time.Minute), demoHome+"/Downloads/整理记录.md", "")
	w.files[demoHome+"/Downloads/整理记录.md"] = "# 下载文件夹整理记录\n\n| 类型 | 个数 |\n|---|---|\n| 文档 | 48 |\n| 图片 | 131 |\n| 压缩包 | 22 |\n| 安装包（已挪进废纸篓）| 12 |\n"
	downloads.seen = downloads.t.LatestReport
	w.add(downloads)

	minutes := &task{t: heyaapi.Task{ID: 23, Title: "把周会录音整理成纪要", Status: "idle", Seat: str("claude"), Kind: "claude", CreatedAt: ms(ago(70 * time.Minute)), Dir: "Documents"}}
	minutes.say(ago(70*time.Minute), "owner", "桌面上的周会录音帮我整理成纪要，列出每个人的待办。")
	minutes.plan("转成文字", "按议题分段", "列出待办和负责人")
	minutes.tick(3)
	minutes.report(ago(52*time.Minute), "纪要整理好了，一共 4 个议题、7 条待办：\n\n- 小林：周五前交新版报价\n- 阿杰：下周一约客户演示\n- Mia：整理上线清单\n\n全文在成果里。", 1)
	minutes.output(ago(52*time.Minute), demoHome+"/Documents/周会纪要.md", "")
	w.files[demoHome+"/Documents/周会纪要.md"] = "# 周会纪要\n\n## 议题\n\n1. 报价调整\n2. 客户演示\n3. 上线准备\n4. 下周安排\n\n## 待办\n\n- [ ] 小林：周五前交新版报价\n- [ ] 阿杰：下周一约客户演示\n- [ ] Mia：整理上线清单\n"
	w.add(minutes)

	invoices := &task{t: heyaapi.Task{ID: 24, Title: "这个月的发票填进报销单", Status: "idle", Seat: str("claude"), Kind: "claude", CreatedAt: ms(ago(40 * time.Minute)), Dir: "Documents", Decide: true}}
	invoices.say(ago(40*time.Minute), "owner", "邮箱里这个月的发票都找出来，填进公司的报销单。")
	invoices.plan("从邮箱找出发票", "核对抬头和金额", "填进报销单")
	invoices.tick(2)
	invoices.report(ago(31*time.Minute), "找到 9 张发票，7 张没问题；有 2 张抬头写成了个人。\n\n要你定：抬头不对的 2 张，先退回让商家重开（我推荐，报销不会被打回），还是先把 7 张报了、那 2 张下次再说？", 0)
	w.add(invoices)

	robot := &task{t: heyaapi.Task{ID: 25, Title: "挑一台扫地机器人", Status: "running", Seat: str("claude"), Kind: "claude", CreatedAt: ms(ago(6 * time.Minute)), Dir: "Documents"}}
	robot.say(ago(6*time.Minute), "owner", "预算三千左右，家里有猫，帮我挑一台扫地机器人。")
	robot.say(ago(6*time.Minute-20*time.Second), "heya", texts.gotIt)
	robot.plan("列出三千价位的热门型号", "对比吸力、防缠毛和避障", "看真实用户的差评", "给出推荐")
	robot.tick(2)
	robot.step(ago(30*time.Second), "在看真实用户的差评")
	robot.after(now, 9*time.Second, func(w *world, t *task, now time.Time) {
		t.tick(3)
		t.step(now, "在写推荐")
	})
	robot.after(now, 18*time.Second, func(w *world, t *task, now time.Time) {
		t.tick(4)
		t.report(now, "推荐 A 款：防缠毛滚刷对猫毛最友好，避障能认出猫砂盆和电线，差评主要是 App 广告多。\n\n- 预算再紧一点：B 款，少了自动集尘\n- 不推荐 C 款：差评集中在卡猫毛\n\n对比表在成果里。", 1)
		t.output(now, demoHome+"/Documents/扫地机器人对比.md", "")
		w.files[demoHome+"/Documents/扫地机器人对比.md"] = "# 扫地机器人对比\n\n| 型号 | 价格 | 防缠毛 | 避障 | 自动集尘 |\n|---|---|---|---|---|\n| A 款 | 2999 | 好 | 能认出猫砂盆 | 有 |\n| B 款 | 2399 | 好 | 一般 | 无 |\n| C 款 | 2799 | 常卡毛 | 好 | 有 |\n"
	})
	w.add(robot)

	w.event(heyaapi.Event{Kind: "in", Via: "app", Text: "今天有什么要我看的吗？", CreatedAt: ms(ago(30 * time.Minute))})
	w.event(heyaapi.Event{Kind: "out", Type: "reply", Text: "有一件要你定：#24 发票里有 2 张抬头不对，看看是退回重开还是先报能报的。另外 #23 周会纪要做完了，还没看。", CreatedAt: ms(ago(30*time.Minute - 10*time.Second)), Tasks: []int64{24, 23}})
	w.fresh = nil
	w.digests = []heyaapi.HighlightItem{{CreatedAt: ms(ago(3 * time.Hour)), Title: "今日简报", Line: "日程 2 项、快递 1 件到了", Text: "- 15:00 和设计师对稿\n- 19:30 健身\n- 快递已放在楼下快递柜"}}
	w.alerts = []heyaapi.HighlightItem{{EventID: 9001, CreatedAt: ms(ago(2 * time.Hour)), Title: "备份盘快满了", Line: "外接备份盘只剩 8%，再备份两次就满了", Text: "外接备份盘只剩 8% 的空间。\n\n要清理的话，发个任务「清理备份盘里一年前的旧备份」就行。"}}
	w.records = []heyaapi.HighlightItem{
		{CreatedAt: ms(ago(5*time.Hour - 8*time.Minute)), Title: "整理下载文件夹", Line: "12 个装过的安装包挪进了废纸篓", Text: "12 个装过的安装包挪进了废纸篓（3.4 GB），没有删别的。", Task: 22},
		{CreatedAt: ms(ago(25 * time.Hour)), Title: "旅行照片按地点整理", Line: "按城市分好了，连拍留了最清楚的一张", Text: "东京 214 张、京都 168 张、大阪 97 张。", Task: 21},
	}
	return w
}

// story is what a new task does, picked by what it says.
type story struct {
	words  []string // any of these in the task picks it
	title  string
	plan   []string
	steps  []string // the step line while each plan step runs
	report string
	file   string // an output under ~/Documents, "" for none
	body   string
}

var stories = []story{
	{words: []string{"体检", "检查", "电脑", "Mac", "磁盘", "空间"}, title: "给这台 Mac 做个体检",
		plan: []string{"看磁盘和内存", "找出占空间的大文件", "看开机启动项", "写体检报告"}, steps: []string{"在看磁盘和内存", "在找大文件", "在看启动项", "在写报告"},
		report: "体检做完了，整体健康：\n\n- 磁盘剩 86 GB，最大的是 3 个旧的虚拟机镜像（41 GB）\n- 开机启动项 9 个，有 2 个是已经卸载的软件留下的\n\n要你定：旧镜像和那 2 个残留启动项，要不要我清掉？我推荐清，都能找回。", file: "Mac 体检报告.md",
		body: "# Mac 体检报告\n\n- 磁盘：剩余 86 GB\n- 内存：压力正常\n- 大文件：旧虚拟机镜像 3 个，共 41 GB\n- 启动项：9 个，其中 2 个为残留\n"},
	{words: []string{"旅行", "旅游", "攻略", "行程", "机票", "酒店"}, title: "做一份旅行计划",
		plan: []string{"查交通和住宿", "排每天的行程", "整理成一页"}, steps: []string{"在查交通和住宿", "在排行程", "在整理"},
		report: "旅行计划做好了：三天两晚，每天不超过三个点，住在地铁站旁边。机票和酒店的选择都列了价格和退改规则。\n\n行程表在成果里。", file: "旅行计划.md",
		body: "# 旅行计划\n\n## 第一天\n- 上午：到达、放行李\n- 下午：老街散步\n\n## 第二天\n- 博物馆 → 午饭 → 海边\n\n## 第三天\n- 早市 → 返程\n"},
	{words: []string{"整理", "归类", "文件", "清理"}, title: "整理文件",
		plan: []string{"看看都有什么", "按类型分好", "写整理记录"}, steps: []string{"在看文件", "在分类", "在写记录"},
		report: "整理完了：按类型分成 5 个文件夹，没有删任何东西。整理记录在成果里。", file: "整理记录.md",
		body: "# 整理记录\n\n| 文件夹 | 个数 |\n|---|---|\n| 文档 | 36 |\n| 图片 | 92 |\n| 表格 | 14 |\n| 压缩包 | 9 |\n| 其他 | 21 |\n"},
}

// general is the story of a task no other picks.
var general = story{
	plan: []string{"弄清楚要做什么", "查资料、动手做", "核对一遍", "写回报"}, steps: []string{"在想怎么做", "在做", "在核对", "在写回报"},
	report: "做完了，要点如下：\n\n- 先弄清楚了你要的结果\n- 按步骤做完，每一步都核对过\n- 细节写在成果里\n\n这是演示版，真实的 Heya 会在你的电脑上真的去做。", file: "结果.md",
	body: "# 结果\n\n这是网页演示里编的成果。真实的 Heya 会把做出来的文件放在这里，点开就能看。\n",
}

func demoPeers() []circlePeer {
	return []circlePeer{
		{Key: "p1", Name: "小林", Online: true, Active: true, Today: 3, Streak: 12},
		{Key: "p2", Name: "阿杰", Online: true, Today: 1, Streak: 4},
		{Key: "p4", Name: "阿May", Away: true, Seen: time.Now().Add(-4 * time.Minute).UnixMilli(), Today: 2, Streak: 6}, // 离开 · 4 分钟前在线
		{Key: "p3", Name: "Mia", Today: 0, Streak: 27},
	}
}

func demoProjects() []heyaapi.Project {
	return []heyaapi.Project{
		{Path: demoHome + "/Documents/家里装修", Name: "家里装修", Summary: "报价单、设计图和每周进度", Resources: "报价对比表、施工合同扫描件", CreatedAt: 1762300000000, UpdatedAt: 1762900000000},
		{Path: demoHome + "/Documents/读书笔记", Name: "读书笔记", Summary: "每本书一页，摘抄和自己的想法", Resources: "按年份分的文件夹", CreatedAt: 1760000000000, UpdatedAt: 1762800000000},
	}
}

// review is the Search page: the work records, searched by what it says.
func (w *world) review(query string) heyaapi.ReviewSearch {
	hits := []heyaapi.ReviewHit{}
	for _, t := range w.tasks {
		for _, e := range t.timeline {
			if e.Kind != "report" || (query != "" && !strings.Contains(e.Text, query) && !strings.Contains(t.t.Title, query)) {
				continue
			}
			hits = append(hits, heyaapi.ReviewHit{Source: demoDevice, Date: time.UnixMilli(e.At).Format("2006-01-02"), Header: fmt.Sprintf("#%d %s", t.t.ID, t.t.Title), Line: 1, Snippet: firstLine(e.Text)})
		}
	}
	sort.Slice(hits, func(i, j int) bool { return hits[i].Header > hits[j].Header })
	return heyaapi.ReviewSearch{Hits: hits, Total: len(hits)}
}

func firstLine(s string) string { return strings.SplitN(s, "\n", 2)[0] }
