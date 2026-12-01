package main

import (
	"encoding/json/v2"
	"testing"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

func oldClosedSearch(t *testing.T, who string) heyaapi.AppSearch {
	t.Helper()
	var result heyaapi.AppSearch
	if err := json.Unmarshal([]byte(`{"total":1,"hits":[{"kind":"task","task":91,"title":"旧归档","status":"closed","dir":"archive","at":1000,"who":"`+who+`","text":"旧归档"}]}`), &result); err != nil {
		t.Fatal(err)
	}
	return result
}

func TestFindOldClosedTaskOutsideList(t *testing.T) {
	for _, who := range []string{"report", "title"} {
		t.Run(who, func(t *testing.T) {
			api := findTaskAPI()
			api.search = func(string) heyaapi.AppSearch { return oldClosedSearch(t, who) }
			api.taskByID = map[int64]heyaapi.TaskDetail{91: {Task: heyaapi.Task{ID: 91, Title: "旧归档", Status: "closed", Dir: "archive"}}}
			h := newTestApp(t, api, true)
			h.waitReady(t)
			tt := h.chat(t)
			tt.Key(ui.Cmd, ui.KeyK)
			tt.Type("旧归档")
			askHeya(h, tt)
			if hits := h.a.findResults(h.a.state.Snapshot()); len(hits) != 0 {
				t.Fatalf("开着的不该列出列表外已关闭任务：%+v", hits)
			}
			mustClick(t, tt, "只看已关闭")
			tt.Frame()
			hits := h.a.findResults(h.a.state.Snapshot())
			if len(hits) != 1 || hits[0].task != 91 || !hits[0].shut || hits[0].dir != "archive" {
				t.Fatalf("只看已关闭必须保留后台的状态和目录：%+v", hits)
			}
			if !tt.HasText("archive · 1") {
				t.Fatalf("目录应计入旧关闭任务：%q", tt.Texts())
			}
			if who == "title" && hits[0].key != "" {
				t.Fatalf("标题命中不能当时间线条目：%+v", hits[0])
			}
			mustClick(t, tt, "archive · 1")
			tt.Frame()
			tt.Key(0, ui.KeyEnter)
			for i := 0; i < 8 && h.a.state.Snapshot().TaskID != 91; i++ {
				tt.Frame()
			}
			s := h.a.state.Snapshot()
			if h.a.sel != taskSel(91) || s.Task == nil || s.Task.Task.ID != 91 || s.Task.Task.Status != "closed" {
				t.Fatalf("应打开列表外已关闭任务：sel=%s task=%+v", h.a.sel, s.Task)
			}
			tt.Frame()
			if !tt.HasText("旧归档") {
				t.Fatalf("任务页面应画出旧关闭任务标题：%q", tt.Texts())
			}
		})
	}
}

func TestFindLiveStateOverridesSearch(t *testing.T) {
	h := newTestApp(t, findTaskAPI(), true)
	h.waitReady(t)
	a := h.a
	a.findText, a.findScope = "needle", findAll
	for _, source := range []string{"list", "detail"} {
		for _, status := range []string{"idle", "closed", "stopped"} {
			stale := "closed"
			if status != "idle" {
				stale = "idle"
			}
			task := heyaapi.Task{ID: 91, Title: "needle", Status: status, Dir: "live-folder", CreatedAt: 100, ReportedAt: 200}
			s := appstate.Snapshot{Find: appstate.FindView{Query: "needle", Hits: []heyaapi.SearchHit{
				{Kind: "task", Task: 91, Title: "needle", Status: stale, Dir: "stale-folder", Who: "title", At: 9000},
				{Kind: "task", Task: 91, Title: "needle", Status: stale, Dir: "stale-folder", Who: "report", Text: "needle body", At: 150},
			}}}
			if source == "list" {
				s.Tasks = []heyaapi.Task{task}
			} else {
				s.Task = &heyaapi.TaskDetail{Task: task}
				s.TaskID = 91
			}
			a.findClosed, a.findOnlyClosed = true, status != "idle"
			hits := a.findResults(s)
			if len(hits) != 1 || hits[0].shut != (status != "idle") || hits[0].dir != "live-folder" || len(findEntries(hits[0])) != 1 || hits[0].at != 200 {
				t.Fatalf("%s %s: 应按实时状态、目录和时间合并：%+v", source, status, hits)
			}
			if a.findDirHits["live-folder"] != 1 || len(a.findDirHits) != 1 {
				t.Fatalf("目录只计一次：%v", a.findDirHits)
			}
			a.findClosed, a.findOnlyClosed = false, false
			hits = a.findResults(s)
			if (len(hits) == 0) != (status != "idle") {
				t.Fatalf("%s %s: 开着的筛选：%+v", source, status, hits)
			}
		}
	}
}

func TestFindStoppedEverySource(t *testing.T) {
	h := newTestApp(t, findTaskAPI(), true)
	h.waitReady(t)
	a := h.a
	a.findText, a.findScope = "needle", findAll
	task := heyaapi.Task{ID: 91, Title: "needle", Status: "stopped", Dir: "archive", CreatedAt: 100}
	for _, who := range []string{"title", "report"} {
		s := appstate.Snapshot{Find: appstate.FindView{Query: "needle", Hits: []heyaapi.SearchHit{{Kind: "task", Task: 91, Title: "needle", Status: "stopped", Dir: "archive", Who: who, Text: "needle", At: 100}}}}
		a.findClosed, a.findOnlyClosed = false, false
		if hits := a.findResults(s); len(hits) != 0 {
			t.Fatalf("stopped 不能算开着：%+v", hits)
		}
		a.findClosed, a.findOnlyClosed = true, true
		if hits := a.findResults(s); len(hits) != 1 || !hits[0].shut || a.findDirHits["archive"] != 1 {
			t.Fatalf("stopped 应算关闭：%+v", hits)
		}
	}
	s := appstate.Snapshot{Tasks: []heyaapi.Task{task}, TaskID: 91, Task: &heyaapi.TaskDetail{Task: task, Timeline: []heyaapi.TaskTimelineEntry{{Kind: "report", At: 100, Text: "needle"}}}}
	if !a.titleHit(task, "").shut {
		t.Fatal("本地标题应关闭")
	}
	a.findDirHits = nil
	if folders := a.findFolders(s); len(folders) != 1 || folders[0].open != 1 {
		t.Fatalf("关闭目录计数：%+v", folders)
	}
}

func TestFindDetailAndQueryPrecedence(t *testing.T) {
	h := newTestApp(t, findTaskAPI(), true)
	h.waitReady(t)
	a := h.a
	a.findText = "needle"
	s := appstate.Snapshot{Tasks: []heyaapi.Task{{ID: 91, Status: "idle", Dir: "list"}}, TaskID: 91, Task: &heyaapi.TaskDetail{Task: heyaapi.Task{ID: 91, Status: "stopped", Dir: "detail"}, Timeline: []heyaapi.TaskTimelineEntry{{Kind: "report", At: 100, Text: "needle"}}}, Find: appstate.FindView{Query: "previous", Hits: []heyaapi.SearchHit{{Kind: "task", Task: 92, Status: "closed"}}}}
	info := a.findTaskInfo(s)
	if info[91].Status != "stopped" || info[91].Dir != "detail" || len(info) != 1 {
		t.Fatalf("详情优先且旧查询不能串入：%+v", info)
	}
	a.sel = taskSel(91)
	if hits := a.findTask(s, []string{"needle"}); len(hits) != 1 || !hits[0].shut {
		t.Fatalf("本地时间线也按 stopped 关闭：%+v", hits)
	}
}

func TestFindTitleNumberAndTimeStayStable(t *testing.T) {
	h := newTestApp(t, findTaskAPI(), true)
	h.waitReady(t)
	a := h.a
	s := appstate.Snapshot{Tasks: []heyaapi.Task{{ID: 852, Title: "archive", Status: "idle", Dir: "project", CreatedAt: 100, ReportedAt: 200}, {ID: 853, Title: "archive", Status: "idle", CreatedAt: 100, ReportedAt: 300}}}
	for _, q := range []string{"#", "8", "85", "#85", "x852", "8520"} {
		if hits := a.findTitles(s, findTerms(q)); len(hits) != 0 {
			t.Fatalf("编号不该部分匹配 %s：%+v", q, hits)
		}
	}
	for _, q := range []string{"852", "#852", "#852 project"} {
		if hits := a.findTitles(s, findTerms(q)); len(hits) != 1 || hits[0].task != 852 {
			t.Fatalf("编号应整词匹配 %s：%+v", q, hits)
		}
	}
	a.findText, a.findScope = "archive", findAll
	before := a.findResults(s)
	s.Find = appstate.FindView{Query: "archive", Hits: []heyaapi.SearchHit{{Kind: "task", Task: 853, Title: "archive", Status: "idle", Who: "title", At: 10000}, {Kind: "task", Task: 852, Title: "archive", Status: "idle", Who: "title", At: 9000}}}
	after := a.findResults(s)
	if len(before) != 2 || len(after) != 2 {
		t.Fatalf("标题数：%+v %+v", before, after)
	}
	for i := range before {
		if before[i].task != after[i].task || before[i].at != after[i].at {
			t.Fatalf("后台返回后位置或时间跳动：%+v %+v", before, after)
		}
	}
}
