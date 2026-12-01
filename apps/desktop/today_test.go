package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"os"
	"heya/apps/desktop/internal/pages/today"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// Numbers and cells transcribed from C1.html (2026-11-18), with sub-minute
// inactive agents merged into Other as the current /app/today contract requires.
//
//go:embed testdata/today-c1.json
var todayC1 []byte

func todayFixture(t *testing.T) heyaapi.TodayView {
	t.Helper()
	var v heyaapi.TodayView
	if err := json.Unmarshal(todayC1, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func (api *testAPI) Today(ctx context.Context) (heyaapi.TodayView, error) {
	if api.todayRead != nil {
		return api.todayRead(ctx)
	}
	return heyaapi.TodayView{}, errors.New("no today fixture")
}

func TestTodayShots(t *testing.T) {
	for _, kind := range []string{"populated", "empty", "partial", "offline", "pending"} {
		t.Run(kind, func(t *testing.T) {
			v := todayFixture(t)
			if kind == "empty" {
				v = heyaapi.TodayView{From: v.From, UpdatedAt: v.UpdatedAt, To: v.To, Complete: true, Rings: []heyaapi.TodayRing{{Key: "heya", Name: "Heya", Cells: make([]float64, 96)}}}
			}
			if kind == "partial" {
				v.Complete = false
				v.Results.Unknown = 6
				v.Results.Running = 1
			}
			if kind == "offline" {
				v.Complete = false
				v.Machines = []heyaapi.TodayMachine{{Name: "Studio", OK: false, AsOf: v.To - 600000, Why: "offline"}, {Name: "Laptop", OK: false, Why: "unsupported"}}
			}
			if kind == "pending" {
				v.Complete = true
				v.Machines = []heyaapi.TodayMachine{{Name: "Studio", Why: "pending"}}
			}
			api := &testAPI{todayRead: func(context.Context) (heyaapi.TodayView, error) { return v, nil }}
			if kind != "empty" {
				api.tasks = []heyaapi.Task{
					{ID: 1115, Title: "小红书多 Agent 笔记", Status: "idle", DisplayState: "done", CreatedAt: v.From, ReportedAt: v.To, LatestReport: "r1115", Unseen: true},
					{ID: 1117, Title: "写稿：我用 Heya 管理会话", Status: "running", DisplayState: "working", CreatedAt: v.From, TurnAt: v.To},
					{ID: 1118, Title: "为什么做 Heya", Status: "idle", DisplayState: "done", CreatedAt: v.From, ReportedAt: v.To},
				}
			}

			h := newTestApp(t, api, true)
			h.waitReady(t)
			h.waitUntil(t, "读取截图任务", func(s appstate.Snapshot) bool { return len(s.Tasks) == len(api.tasks) })
			h.a.now = func() time.Time { return time.UnixMilli(v.To).In(time.FixedZone("WIB", 7*3600)) }
			h.a.navW = 280
			h.a.sessionsShown = false
			h.a.selectToday()
			tt := ui.NewTester(h.a.mainView, 1440, 1000)
			tt.SetDark(false)
			showLanguage(t, tt, "zh-Hans")
			tt.Frame()
			for _, text := range []string{"今天总览", "跨任务的工作全貌", "今天谁在干活", "谁用了多久"} {
				if !tt.HasText(text) {
					t.Fatalf("missing %q: %v", text, tt.Texts())
				}
			}
			if kind == "empty" {
				if !tt.HasText("今天还没有工作记录") || tt.HasText("每格干了多久：少") {
					t.Fatal(tt.Texts())
				}
			} else if !tt.HasText("Agent 7 小时 7 分") || !tt.HasText("Heya 4 小时 38 分") {
				t.Fatal(tt.Texts())
			}
			if kind != "empty" && !tt.HasText("7 个 Agent 接过活") {
				t.Fatal(tt.Texts())
			}
			if kind == "partial" && (!tt.HasText("部分数据没读到") || !tt.HasText("另有 6 次没说结果、1 次还在跑")) {
				t.Fatal(tt.Texts())
			}
			if kind == "pending" && (!tt.HasText("正在取另一台电脑的数据…") || tt.HasText("部分数据没读到") || tt.HasText("另一台电脑（Studio）没连上，还没有今天的数据")) {
				t.Fatal(tt.Texts())
			}
			if kind == "offline" {
				if !tt.HasText(today.MachineNote(v.Machines[0], h.a.now().Location())) || !tt.HasText("Laptop 还不支持今天总览") {
					t.Fatal(tt.Texts())
				}
			}
			if dir := os.Getenv("HEYA_SHOT"); dir != "" {
				if err := os.MkdirAll(dir, 0755); err != nil {
					t.Fatal(err)
				}
				saveShot(t, tt, filepath.Join(dir, "today-"+kind+"-light.png"))
			}
			showLanguage(t, tt, "en")
			tt.Frame()
			if !tt.HasText("Today at a glance") {
				t.Fatal(tt.Texts())
			}
			if kind == "offline" && (!tt.HasText(today.MachineNote(v.Machines[0], h.a.now().Location())) || !tt.HasText("Laptop does not support Today at a glance yet.")) {
				t.Fatal(tt.Texts())
			}
			if kind == "partial" && !tt.HasText("Some data could not be read") {
				t.Fatal(tt.Texts())
			}
			if kind == "pending" && (!tt.HasText("Fetching data from the other computer…") || tt.HasText("Some data could not be read")) {
				t.Fatal(tt.Texts())
			}
		})
	}
}

func TestTodayNavigationAndFailedRefresh(t *testing.T) {
	v := todayFixture(t)
	reads := 0
	api := &testAPI{todayRead: func(context.Context) (heyaapi.TodayView, error) { reads++; return v, nil }}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.now = func() time.Time { return time.UnixMilli(v.To) }
	tt := ui.NewTester(h.a.mainView, 1440, 1000)
	tt.Frame()
	mustClick(t, tt, "要事")
	tt.Frame()
	mustClick(t, tt, "今天") // 要事's part
	tt.Frame()
	if !h.a.today.Reading() || reads != 1 {
		t.Fatalf("opening lost the request: %+v, reads=%d", h.a.today, reads)
	}
	if order := h.a.navOrder(h.a.state.Snapshot()); len(order) < 2 || order[1] != selHighlights || slices.Contains(order, selToday) || h.a.navCurrent() != selHighlights {
		t.Fatal(order, h.a.navCurrent())
	}
	api.todayRead = func(context.Context) (heyaapi.TodayView, error) { return heyaapi.TodayView{}, errors.New("offline") }
	h.a.activateToday()
	tt.Frame()
	if !tt.HasText("今天的记录没读到，请重试") || !tt.HasText("Agent 7 小时 7 分") {
		t.Fatal(tt.Texts())
	}
	mustClick(t, tt, "要事")
	tt.Frame()
	if h.a.today.Reading() {
		t.Fatal("navigation did not stop reading")
	}
}
