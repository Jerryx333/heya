package main

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

func (f *testAPI) Outputs(context.Context) ([]heyaapi.Output, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.review.local {
		return nil, localOnlyErr
	}
	f.review.outputsReads++
	return append([]heyaapi.Output(nil), f.review.outputs...), nil
}

func outputSize(n int64) *int64 { return &n }

func TestOutputTooLargeLine(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.main(t)
	output := heyaapi.Output{Task: 1, Title: "报告", Missing: true, Reason: "too-large", Elsewhere: "Work Mac"}
	if line := h.a.files.Line(output); !strings.Contains(line, "在 Work Mac 上，文件太大没带回") || strings.Contains(line, "文件已不在了") {
		t.Fatal(line)
	}
	showLanguage(t, tt, "en")
	if line := h.a.files.Line(output); !strings.Contains(line, "On Work Mac; too large to bring back") {
		t.Fatal(line)
	}
}

func TestOutputUnsupportedLine(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.main(t)
	output := heyaapi.Output{Task: 1, Title: "报告", Missing: true, Reason: "unsupported", Elsewhere: "Work Mac"}
	if line := h.a.files.Line(output); !strings.Contains(line, "在 Work Mac 上，没能带回") || strings.Contains(line, "文件已不在了") {
		t.Fatal(line)
	}
	showLanguage(t, tt, "en")
	if line := h.a.files.Line(output); !strings.Contains(line, "On Work Mac; couldn't bring it back") {
		t.Fatal(line)
	}
}

// TestOutputsPage: the files tasks named show in Review once heya has
// some; a click previews, Open and Show in Finder reach the desktop, a gone
// file says so, and a report's line opens the page on its task.
func TestOutputsPage(t *testing.T) {
	api := &testAPI{review: testReview{local: true, pages: []string{}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "to-dos", func(s appstate.Snapshot) bool { return s.Review.Ready })
	tt := h.main(t)
	if hasLabel(tt, "成果") {
		t.Fatal("Outputs before any task made a file")
	}
	var looked, opened, shown []string
	h.a.outputs.look = func(path string) error { looked = append(looked, path); return nil }
	h.a.outputs.open = func(path string) error { opened = append(opened, path); return nil }
	h.a.outputs.reveal = func(path string) { shown = append(shown, path) }
	h.a.outputs.here = func(heyaapi.Output) bool { return true }
	api.mu.Lock()
	api.review.pages = []string{"outputs"}
	api.review.outputs = []heyaapi.Output{
		{Task: 4, Title: "体检", Ref: "report:r2", At: testNow.UnixMilli(), Path: "/Users/x/Heya/体检报告.md", Name: "体检报告.md", Size: outputSize(2048)},
		{Task: 5, Title: "整理", Ref: "report:r3", At: testNow.UnixMilli(), Path: "/Users/x/Heya/下载", Name: "下载", Folder: true},
		{Task: 4, Title: "体检", Ref: "report:r1", At: testNow.UnixMilli(), Path: "/Users/x/Heya/旧.md", Name: "旧.md", Missing: true},
	}
	api.mu.Unlock()
	h.a.state.RefreshTodos(h.a.context())
	tt.Frame()
	openAchievement(t, tt, "") // 要事 · 成果 opens on its files
	h.waitUntil(t, "outputs", func(s appstate.Snapshot) bool { return s.Review.OutputsReady })
	tt.Frame()
	// A table ( 第 4 批): the file and its task, when, how big.
	for _, label := range []string{"文件 · 来自哪个任务", "时间", "大小", "体检报告.md", "#4 体检", "2 KB", "下载", "#5 整理", "文件夹", "旧.md", "文件已不在了 · #4 体检"} {
		mustLabel(t, tt, label)
	}
	if n := achievementCount(h.a.state.Snapshot().Review, selOutputs); n != 3 { // the tab says how many
		t.Fatalf("文件's count %d", n)
	}
	if pages := achievementsShown(h.a.state.Snapshot()); len(pages) == 0 || pages[0] != selOutputs {
		t.Fatal("文件 leads 成果:", pages)
	}
	mustClick(t, tt, "预览 体检报告.md")
	if err := tt.Click("预览 旧.md"); err == nil && len(looked) != 1 {
		t.Fatal("a missing file previews", looked)
	}
	if len(looked) != 1 || looked[0] != "/Users/x/Heya/体检报告.md" {
		t.Fatal(looked)
	}
	mustClick(t, tt, "打开 体检报告.md")
	mustClick(t, tt, "更多 · 下载") // Finder is in the row's ⋯
	tt.Frame()
	mustClick(t, tt, "在访达中显示")
	tt.Frame()
	if len(opened) != 1 || opened[0] != "/Users/x/Heya/体检报告.md" || len(shown) != 1 || shown[0] != "/Users/x/Heya/下载" {
		t.Fatal(opened, shown)
	}

	// A report that named files says how many and opens the page on its task.
	api.mu.Lock()
	api.tasks = []heyaapi.Task{{ID: 4, Title: "体检", Status: "idle", CreatedAt: testNow.UnixMilli()}}
	api.task = heyaapi.TaskDetail{Task: heyaapi.Task{Title: "体检", Status: "idle"}, Timeline: []heyaapi.TaskTimelineEntry{
		{Kind: "report", At: testNow.UnixMilli(), Text: "写好了。", Ref: "report:r2", Outputs: 2}}}
	api.mu.Unlock()
	h.a.state.RefreshTasks(h.a.context())
	h.a.selectTask(4)
	h.waitUntil(t, "task", func(s appstate.Snapshot) bool { return s.Task != nil && len(s.Task.Timeline) == 1 })
	tt.Frame()
	mustClick(t, tt, "显示 2 个成果")
	h.waitUntil(t, "outputs", func(s appstate.Snapshot) bool { return s.Review.OutputsReady })
	tt.Frame()
	if h.a.sel != selOutputs || h.a.files.TaskFilter() != 4 || hasLabel(tt, "下载") || !hasLabel(tt, "体检报告.md") {
		t.Fatalf("not on task 4's outputs: %s %d %q", h.a.sel, h.a.files.TaskFilter(), tt.Texts())
	}
	mustClick(t, tt, "显示全部")
	tt.Frame()
	mustLabel(t, tt, "下载")

	// The filter keeps the files whose name or task has its words.
	h.a.files.SetQuery("整理")
	tt.Frame()
	if !hasLabel(tt, "下载") || hasLabel(tt, "体检报告.md") {
		t.Fatalf("filtered on 整理: %q", tt.Texts())
	}
	h.a.files.SetQuery("没有这个")
	tt.Frame()
	mustLabel(t, tt, "没有文件名或任务里有「没有这个」的文件")
	// With one task's files the filter looks among those only.
	h.a.files.FilterTask(4)
	h.a.files.SetQuery("旧")
	tt.Frame()
	if !hasLabel(tt, "旧.md") || hasLabel(tt, "体检报告.md") || hasLabel(tt, "下载") {
		t.Fatalf("task 4 filtered on 旧: %q", tt.Texts())
	}
	h.a.files.SetQuery("下载")
	tt.Frame()
	mustLabel(t, tt, "没有文件名或任务里有「下载」的文件")
	h.a.files.FilterTask(7)
	h.a.files.SetQuery("")
	tt.Frame()
	mustLabel(t, tt, "任务 #7 还没有文件") // one task's, and it has none (复核 #351)
	h.a.files.FilterTask(0)
}

// TestOutputsElsewhere: on another Mac than heya's the paths are not
// here; Preview, Open and Show in Finder act on a copy fetched from heya, a
// file fetched once while unchanged, a folder unzipped; a failure says so.
func TestOutputsElsewhere(t *testing.T) {
	api := &testAPI{review: testReview{local: true, pages: []string{"outputs"}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	cache := t.TempDir()
	var looked, opened, shown, fetched []string
	h.a.outputs.cache = cache
	h.a.outputs.look = func(path string) error { looked = append(looked, path); return nil }
	h.a.outputs.open = func(path string) error { opened = append(opened, path); return nil }
	h.a.outputs.reveal = func(path string) { shown = append(shown, path) }
	src := t.TempDir()
	if err := os.MkdirAll(filepath.Join(src, "下载", "里"), 0o755); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(src, "下载", "里", "a.txt"), []byte("a"), 0o644)
	zip := filepath.Join(t.TempDir(), "下载.zip")
	if out, err := exec.Command("/usr/bin/ditto", "-c", "-k", "--keepParent", filepath.Join(src, "下载"), zip).CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	var mu sync.Mutex
	h.a.outputs.fetch = func(_ context.Context, path string, w io.Writer) error {
		mu.Lock()
		fetched = append(fetched, path)
		mu.Unlock()
		switch path {
		case "/Users/elsewhere/Heya/报告.md":
			_, err := io.WriteString(w, "# 报告\n")
			return err
		case "/Users/elsewhere/Heya/下载":
			data, _ := os.ReadFile(zip)
			_, err := w.Write(data)
			return err
		}
		return errors.New("Not found")
	}
	at := testNow.Add(-time.Hour).UnixMilli()
	report := heyaapi.Output{Task: 4, Title: "体检", At: testNow.UnixMilli(), Path: "/Users/elsewhere/Heya/报告.md", Name: "报告.md", Size: outputSize(9), ModifiedAt: &at}
	folder := heyaapi.Output{Task: 4, Title: "体检", At: testNow.UnixMilli(), Path: "/Users/elsewhere/Heya/下载", Name: "下载", Folder: true}
	gone := heyaapi.Output{Task: 4, Title: "体检", At: testNow.UnixMilli(), Path: "/Users/elsewhere/Heya/x.md", Name: "x.md", Size: outputSize(1)}
	done := func(n int) {
		h.waitUntil(t, "fetched", func(appstate.Snapshot) bool {
			return h.a.outputs.fetching == "" && len(looked)+len(opened)+len(shown) >= n
		})
	}
	h.a.withOutput(report, h.a.outputs.quickLook)
	done(1)
	copy := looked[0]
	if data, err := os.ReadFile(copy); err != nil || string(data) != "# 报告\n" || !strings.HasPrefix(copy, cache) || filepath.Base(copy) != "报告.md" {
		t.Fatal(copy, string(data), err)
	}
	h.a.withOutput(report, h.a.outputs.openPath)
	done(2)
	if opened[0] != copy || len(fetched) != 1 {
		t.Fatal("unchanged file fetched again", opened, fetched)
	}
	h.a.withOutput(folder, func(path string) error { h.a.outputs.showInFinder(path); return nil })
	done(3)
	if data, err := os.ReadFile(filepath.Join(shown[0], "里", "a.txt")); err != nil || string(data) != "a" || filepath.Base(shown[0]) != "下载" {
		t.Fatal(shown, err)
	}
	h.a.withOutput(gone, h.a.outputs.openPath)
	h.waitUntil(t, "failed", func(appstate.Snapshot) bool { return h.a.outputs.fetching == "" && h.a.outputsErr != "" })
	if !strings.HasPrefix(displayText(h.a.outputsErr), "没拿到：") || len(opened) != 1 {
		t.Fatal(h.a.outputsErr, opened)
	}
}

// TestStarters: a heya with no task offers tasks to start with a
// click; one that asks for a folder starts there, one with words to fill in
// puts them in the box; a heya with tasks (the owner's) shows none.
func TestStarters(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	for _, s := range starters() {
		mustLabel(t, tt, s.title)
	}
	mustClick(t, tt, "给这台 Mac 做个体检")
	h.waitUntil(t, "started", func(appstate.Snapshot) bool { api.mu.Lock(); defer api.mu.Unlock(); return len(api.creates) == 1 })
	api.mu.Lock()
	first := api.creates[0]
	api.mu.Unlock()
	if !strings.Contains(first.Prompt, "~/Heya") || first.Cwd != "" {
		t.Fatalf("%+v", first)
	}
	h.a.taskCreating = false
	h.a.pickFolder = func(string, string) string { return "" }
	mustClick(t, tt, "整理一个文件夹")
	h.a.pickFolder = func(string, string) string { return "/Users/x/Desktop/乱" }
	mustClick(t, tt, "整理一个文件夹")
	h.waitUntil(t, "started in the folder", func(appstate.Snapshot) bool { api.mu.Lock(); defer api.mu.Unlock(); return len(api.creates) == 2 })
	api.mu.Lock()
	second := api.creates[1]
	api.mu.Unlock()
	if second.Cwd != "/Users/x/Desktop/乱" || !strings.Contains(second.Prompt, "只移动、不删除") {
		t.Fatalf("cancelled folder started a task, or wrong folder: %+v", second)
	}
	mustClick(t, tt, "查清楚一件事")
	if !strings.HasPrefix(h.a.newDraft, "帮我查清楚：") || len(api.creates) != 2 {
		t.Fatal(h.a.newDraft)
	}

	// The owner's heya has tasks: no starters.
	api.mu.Lock()
	api.tasks = []heyaapi.Task{{ID: 1, Title: "x", Status: "closed", CreatedAt: testNow.UnixMilli()}}
	api.mu.Unlock()
	h.a.state.RefreshTasks(h.a.context())
	h.a.selectNew()
	tt.Frame()
	if hasLabel(tt, "给这台 Mac 做个体检") {
		t.Fatal("starters with tasks")
	}
}
