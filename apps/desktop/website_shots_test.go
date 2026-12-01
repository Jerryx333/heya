package main

import (
	"context"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

type websiteShotAPI struct{ *testAPI }

func (websiteShotAPI) TaskLockOptions(context.Context) (heyaapi.TaskLockOptions, error) {
	return heyaapi.TaskLockOptions{}, nil
}

func (websiteShotAPI) TaskOptions(context.Context, url.Values) (heyaapi.TaskOptions, error) {
	return heyaapi.TaskOptions{}, nil
}

func websiteShotEnglish(method, name, path string, _ []byte) ([]byte, error) {
	if method == http.MethodGet && name == "english" {
		path, _, _ = strings.Cut(path, "?")
		switch path {
		case "/api/session":
			return []byte(`{"version":1,"session":null,"today":{"typed":3,"seconds":120,"streak":4}}`), nil
		case "/api/packs":
			return []byte(appsCatalog), nil
		case "/api/packs/build":
			return []byte(`{"jobs":[]}`), nil
		case "/api/circle":
			return []byte(`{
				"me":{"key":"me","name":"晨晨","named":true,"gifts":{"coffee":1}},
				"peers":[
					{"key":"p1","name":"小林","online":true,"active":true,"today":5,"streak":12},
					{"key":"p2","name":"阿杰","online":true,"today":2,"streak":4},
					{"key":"p3","name":"Mia","online":true,"today":3,"streak":7}
				]
			}`), nil
		}
	}
	return nil, &heyaapi.Error{Status: http.StatusNotFound, Code: "not-found"}
}

// TestWebsiteShots captures the real views with an in-memory service and fixed demo data.
func TestWebsiteShots(t *testing.T) {
	dir := os.Getenv("HEYA_WEBSITE_SHOT")
	if dir == "" {
		t.Skip("HEYA_WEBSITE_SHOT not set")
	}
	t.Setenv("HOME", t.TempDir())
	privateText := regexp.MustCompile(`(?i)(/Users/|/home/|[A-Z]:\\|~[/\\]|[\w.+-]+@[\w.-]+\.[A-Z]{2,})`)
	save := func(tt *ui.Tester, name string, labels ...string) {
		t.Helper()
		tt.SetDark(true)
		tt.Frame()
		tt.Frame()
		for _, label := range labels {
			if !tt.HasText(label) {
				t.Fatalf("%s is missing %q: %q", name, label, tt.Texts())
			}
		}
		for _, label := range []string{locales.ActionNotConnected(), "还没配置", "再试一次", "同伴暂时连不上", "还没有", "离线"} {
			if tt.HasText(label) {
				t.Fatalf("%s contains %q", name, label)
			}
		}
		if privateText.MatchString(strings.Join(tt.Texts(), "\n")) {
			t.Fatalf("%s contains an absolute home path or email address", name)
		}
		saveShot(t, tt, filepath.Join(dir, name+".png"))
	}

	tidy := heyaapi.Task{ID: 24, Title: "整理下载文件夹", Status: "idle", DisplayState: "done", Kind: "claude", CreatedAt: at(-50), ReportedAt: at(-18)}
	check := heyaapi.Task{ID: 26, Title: "给这台 Mac 做个体检", Status: "running", Kind: "claude", CreatedAt: at(-5), TurnAt: at(-5)}
	review := heyaapi.Task{ID: 28, Title: "整理发布检查清单", Status: "running", Kind: "codex", CreatedAt: at(-11), TurnAt: at(-11)}
	review.Step = stepAt("按评审意见补齐发布检查清单", -1)
	review.Plan = &heyaapi.TaskPlan{Done: 3, Total: 4, Steps: []heyaapi.PlanStep{
		{Text: "拆解发布前的检查项", Done: true},
		{Text: "派给执行 Agent 整理初稿", Done: true},
		{Text: "交给另一家 Agent 只读评审", Done: true},
		{Text: "补齐验收证据并复核"},
	}}
	check.Plan = &heyaapi.TaskPlan{Done: 1, Total: 4, Steps: []heyaapi.PlanStep{
		{Text: "看磁盘和内存", Done: true}, {Text: "找出占空间的大文件"}, {Text: "看开机启动项"}, {Text: "写体检报告"},
	}}
	tasks := []heyaapi.Task{tidy, check, review,
		{ID: 22, Title: "按地点整理旅行照片", Status: "idle", DisplayState: "done", CreatedAt: at(-180), ReportedAt: at(-90)},
		{ID: 27, Title: "汇总产品说明", Status: "idle", DisplayState: "done", Unseen: true, LatestReport: "demo-report", CreatedAt: at(-30), ReportedAt: at(-8)},
	}
	api := &testAPI{
		tasks:   tasks,
		plugins: []string{"english"},
		plugin:  websiteShotEnglish,
		taskByID: map[int64]heyaapi.TaskDetail{
			tidy.ID: {Task: tidy, Timeline: []heyaapi.TaskTimelineEntry{
				{Kind: "owner", At: at(-50), Text: "请按类型整理下载文件夹，重复的安装包单独列出来。"},
				{Kind: "report", At: at(-18), Text: "整理完了。\n\n- 文档、图片、压缩包和安装包已按类型归类。\n- 找到 12 个重复安装包，共 3.4 GB，已列入整理记录。\n- 所有原文件都保留了。", Outputs: 1},
			}},
			check.ID: {Task: check, Timeline: []heyaapi.TaskTimelineEntry{
				{Kind: "owner", At: at(-5), Text: "给这台 Mac 做个体检，看看磁盘还有多少空间。"},
				{Kind: "heya", At: at(-4), Text: "磁盘和内存检查完成，正在找占空间的大文件。"},
			}},
			review.ID: {Task: review, Timeline: []heyaapi.TaskTimelineEntry{
				{Kind: "owner", At: at(-11), Text: "整理一份发布检查清单，请另一个 Agent 核对验收项。"},
				{Kind: "heya", At: at(-10), Text: "我把检查拆成三块：构建产物、安装验证和回滚。"},
				{Kind: "heya", At: at(-9), Text: "已派给 Codex 整理清单，每一项都要写清验证步骤。"},
				{Kind: "heya", At: at(-6), Text: "Codex 回报：初稿已列出 8 项检查，附上安装和启动验证步骤。"},
				{Kind: "heya", At: at(-5), Text: "已把初稿交给 Claude Code 做只读交叉评审，逐条核对验收项。"},
				{Kind: "heya", At: at(-2), Text: "Claude Code 评审意见：补上安装包校验值，并写清回滚后如何确认旧版恢复。"},
			}},
		},
	}
	api.seatStatus.Dispatches = []heyaapi.Dispatch{
		{Owner: heyaapi.DispatchOwner{Kind: "task", Task: review.ID}, Seat: "Claude Code", RO: true, State: "running", StartedAt: at(-1),
			Activity: &heyaapi.DispatchActivity{LastAt: at(-1), Steps: []heyaapi.DispatchActivityStep{{Text: "复核补充的验收证据", At: at(-1)}}}},
	}
	h := newTestAppWithAPI(t, api, true, websiteShotAPI{api})
	h.waitReady(t)
	h.waitUntil(t, "演示任务与派单", func(s appstate.Snapshot) bool {
		return len(s.Tasks) == len(tasks) && s.SeatStatus != nil
	})
	h.a.sessionsShown = false
	h.a.navFolds = map[string]bool{}
	h.a.setTheme(kit.ThemeIndex("orchestra"))
	openTask := func(task heyaapi.Task) {
		h.a.selectTask(task.ID)
		h.waitUntil(t, task.Title, func(s appstate.Snapshot) bool { return s.Task != nil && s.Task.Task.ID == task.ID })
	}
	openTask(tidy)
	save(ui.NewTester(h.a.mainView, 1440, 900), "main", tidy.Title, "找到 12 个重复安装包")
	openTask(review)
	h.a.planOpen[review.ID] = true
	save(ui.NewTester(h.a.mainView, 1440, 900), "dispatch-review",
		"派单 1", "3/4", "拆解发布前的检查项", "已派给 Codex", "Codex 回报", "只读交叉评审", "Claude Code 评审意见")
	openTask(check)
	demo := ui.NewTester(h.a.mainView, 1600, 900)
	demo.SetDark(true)
	demo.Frame()
	mustClick(t, demo, "English")
	save(demo, "demo", check.Title, "今天 3 句 · 2 分钟", "自由练", "一起练", "3 人在线", "小林", "阿杰", "Mia", "咖啡")

	emptyAPI := &testAPI{}
	newTask := newTestAppWithAPI(t, emptyAPI, true, websiteShotAPI{emptyAPI})
	newTask.waitReady(t)
	newTask.a.selectNew()
	newTask.a.setTheme(kit.ThemeIndex("orchestra"))
	form := ui.NewTester(func(c *ui.Context) {
		p := kit.UsePalette(c)
		ui.Column(c).FillWidth().FillHeight().Background(p.Ground).Children(func() {
			newTask.a.newTaskPane(c, newTask.a.state.Snapshot())
		})
	}, 1000, 680)
	save(form, "newtask", "整理一个文件夹")
}
