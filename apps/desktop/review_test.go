package main

import (
	"context"
	"fmt"
	"heya/apps/desktop/locales"
	"reflect"
	"slices"
	"testing"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// testReview is the review routes of testAPI. Unless local is set they
// answer 403 local-only, as for a Mac that reaches heya through the tunnel,
// so the other view tests never see the Review group.
type testReview struct {
	local  bool
	todos  []heyaapi.Todo
	closes []string
	// info empty answers 404 not-found, as an older heya does.
	info     heyaapi.ReviewInfo
	search   heyaapi.ReviewSearch
	searches []string
	// searchErr fails every search with it.
	searchErr error
	projects  []heyaapi.Project
	saved     []heyaapi.Project
	deleted   []string
	// DescribeProject calls as path:name.
	described []string
	// research is the reports with their bodies; saves as slug:title:question:body,
	// removals and new questions as they came. researchFail answers that code.
	research        []heyaapi.ResearchReport
	researchSaved   []string
	researchDeleted []string
	researchStarted []string
	researchFail    string
	// researchActions is publishes and unpublishes as action:slug. A
	// published report's delete or unpublish answers researchTakedown (OK and
	// Deployed set); a publish is live unless researchNotLive.
	researchActions  []string
	researchTakedown heyaapi.ResearchTakedown
	researchNotLive  bool
	// github is the daily picks, newest first; githubReads counts the reads.
	github      []heyaapi.GitHubDay
	githubReads int
	// toolkit is the last check of the tool family; toolkitReads counts the reads.
	toolkit      heyaapi.Toolkit
	toolkitReads int
	// pages is what the to-do list says of the optional pages (nil: an older heya).
	pages []string
	// outputs is the files tasks made; outputsReads counts the reads.
	outputs      []heyaapi.Output
	outputsReads int
}

var localOnlyErr = &heyaapi.Error{Status: 403, Code: "local-only"}

func (f *testAPI) Todos(context.Context) (heyaapi.TodoList, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.review.local {
		return heyaapi.TodoList{}, localOnlyErr
	}
	return heyaapi.TodoList{Items: append([]heyaapi.Todo(nil), f.review.todos...), Pages: slices.Clone(f.review.pages)}, nil
}
func (f *testAPI) CloseTodo(_ context.Context, id int64, note string) (heyaapi.Todo, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.review.local {
		return heyaapi.Todo{}, localOnlyErr
	}
	f.review.closes = append(f.review.closes, fmt.Sprintf("%d:%s", id, note))
	for i, item := range f.review.todos {
		if item.ID == id {
			f.review.todos[i].ClosedAt, f.review.todos[i].CloseNote = testNow.UnixMilli(), note
			return f.review.todos[i], nil
		}
	}
	return heyaapi.Todo{}, &heyaapi.Error{Status: 404, Code: "not-found"}
}
func (f *testAPI) SearchReview(_ context.Context, query string, days int) (heyaapi.ReviewSearch, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.review.local {
		return heyaapi.ReviewSearch{}, localOnlyErr
	}
	f.review.searches = append(f.review.searches, fmt.Sprintf("%s:%d", query, days))
	return f.review.search, f.review.searchErr
}
func (f *testAPI) ReviewInfo(context.Context) (heyaapi.ReviewInfo, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.review.local {
		return heyaapi.ReviewInfo{}, localOnlyErr
	}
	if f.review.info.At == "" {
		return heyaapi.ReviewInfo{}, &heyaapi.Error{Status: 404, Code: "not-found"}
	}
	return f.review.info, nil
}
func (f *testAPI) Projects(context.Context, string) ([]heyaapi.Project, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.review.local {
		return nil, localOnlyErr
	}
	return append([]heyaapi.Project(nil), f.review.projects...), nil
}
func (f *testAPI) SaveProject(_ context.Context, project heyaapi.Project) (heyaapi.Project, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.review.saved = append(f.review.saved, project)
	for i := range f.review.projects {
		if f.review.projects[i].Path == project.Path {
			f.review.projects[i] = project
			return project, nil
		}
	}
	f.review.projects = append(f.review.projects, project)
	return project, nil
}
func (f *testAPI) DescribeProject(_ context.Context, path, name string, again bool) (int64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.review.described = append(f.review.described, fmt.Sprintf("%s:%s:%v", path, name, again))
	if path == "/missing" {
		return 0, &heyaapi.Error{Status: 400, Code: "cwd"}
	}
	return 7, nil
}
func (f *testAPI) DeleteProject(_ context.Context, path string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.review.deleted = append(f.review.deleted, path)
	next := []heyaapi.Project{}
	for _, project := range f.review.projects {
		if project.Path != path {
			next = append(next, project)
		}
	}
	f.review.projects = next
	return nil
}

func TestReviewHiddenThroughTheTunnel(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	h.waitUntil(t, "local-only", func(s appstate.Snapshot) bool { return s.Review.Hidden })
	tt := h.main(t)
	if tt.HasText("复盘") || tt.HasText("待办") {
		t.Fatal("Review shown to a Mac through the tunnel")
	}
}

func TestReviewTodos(t *testing.T) {
	api := &testAPI{review: testReview{local: true, todos: []heyaapi.Todo{
		{ID: 1, Title: "合并任务", Detail: "第一行\n第二行", Origin: "mac-a 工作记录 2026-10-24", CreatedAt: at(-60)},
		{ID: 2, Title: "查卡片", Detail: "详情", Origin: "mac-b 工作记录 2026-10-24", CreatedAt: at(-60)},
		{ID: 3, Title: "早做完的", Detail: "x", Origin: "mac-a 工作记录 2026-10-23", CreatedAt: at(-120), ClosedAt: at(-30), CloseNote: "核过了"},
		{ID: 4, Title: "无出处", Detail: "y", Origin: "2026-10-26 老板在 Discord 要求先记下", CreatedAt: at(-10)},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "to-dos", func(s appstate.Snapshot) bool { return s.Review.Ready })
	tt := h.main(t)
	// 要事 · 要处理 lists the open ones; 全部待办 is the whole page ( 第 1 批).
	mustClick(t, tt, "要事")
	h.waitUntil(t, "to-dos", func(s appstate.Snapshot) bool { return len(s.Review.Todos) == 4 })
	tt.Frame()
	mustLabel(t, tt, "合并任务：第一行")
	if hasLabel(tt, "早做完的：x") {
		t.Fatal("a done to-do in 要处理")
	}
	mustClick(t, tt, "全部待办 ›")
	tt.Frame()
	mustLabel(t, tt, "3 项待办 · 最近 7 天关闭的显示为灰色")
	for _, label := range []string{"mac-a", "mac-b", "其他", "合并任务：第一行", "早做完的：x"} {
		mustLabel(t, tt, label)
	}
	if tt.HasText("第二行") {
		t.Fatal("full detail before expanding")
	}
	mustClick(t, tt, "早做完的：x")
	tt.Frame()
	mustLabel(t, tt, "已关闭：核过了")
	mustClick(t, tt, "合并任务：第一行")
	tt.Frame()
	mustLabel(t, tt, "第一行\n第二行")
	mustClick(t, tt, "已完成")
	tt.Frame()
	mustClick(t, tt, "标记完成")
	h.waitUntil(t, "closed", func(s appstate.Snapshot) bool { return s.Review.OpenTodos() == 2 })
	if !reflect.DeepEqual(api.review.closes, []string{"1:" + locales.ReviewDefaultNote()}) {
		t.Fatal(api.review.closes)
	}
	tt.Frame()
	mustLabel(t, tt, "2 项待办 · 最近 7 天关闭的显示为灰色")
}

// The work records' note (⌘K's 工作记录 tip) names heya's Macs and collection time, and speaks in
// general until heya has said them (an older heya never does).
func TestSearchHint(t *testing.T) {
	for _, c := range []struct {
		info heyaapi.ReviewInfo
		want string
	}{
		{heyaapi.ReviewInfo{}, "搜索你的 Mac上你问 Claude Code 和 Codex 的事。\n今天的记录明天早上就能搜到。"},
		{heyaapi.ReviewInfo{Machines: []string{"mac-a"}, At: "04:30"}, "搜索mac-a上你问 Claude Code 和 Codex 的事。\n今天的记录明天 04:30 后就能搜到。"},
		{heyaapi.ReviewInfo{Machines: []string{"a", "b", "c"}, At: "05:10"}, "搜索a、b 和 c上你问 Claude Code 和 Codex 的事。\n今天的记录明天 05:10 后就能搜到。"},
	} {
		if got := searchHint(c.info); got != c.want {
			t.Errorf("%v: %q", c.info, got)
		}
	}
}

func TestReviewProjectsPage(t *testing.T) {
	api := &testAPI{review: testReview{local: true, projects: []heyaapi.Project{
		{Path: "~/code/rereel", Name: "rereel", Summary: "视频采集\n第二行", CreatedAt: at(-100), UpdatedAt: at(-50)},
		{Path: "~/code/old", Name: "old", Summary: "旧的"},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "to-dos", func(s appstate.Snapshot) bool { return s.Review.Ready })
	tt := h.main(t)
	openAchievement(t, tt, "项目")
	h.waitUntil(t, "projects", func(s appstate.Snapshot) bool { return s.Review.ProjectsReady })
	tt.Frame()
	mustLabel(t, tt, "视频采集")
	mustClick(t, tt, "rereel")
	tt.Frame()
	mustLabel(t, tt, "~/code/rereel")
	h.a.projects.Draft().Path = "~/code/rereel2"
	h.a.projects.Draft().Resources = "外置盘"
	mustClick(t, tt, "保存")
	h.waitUntil(t, "moved", func(s appstate.Snapshot) bool {
		return len(s.Review.Projects) == 2 && s.Review.Projects[1].Path == "~/code/rereel2"
	})
	if len(api.review.saved) != 1 || api.review.saved[0].Resources != "外置盘" || !reflect.DeepEqual(api.review.deleted, []string{"~/code/rereel"}) {
		t.Fatal(api.review.saved, api.review.deleted)
	}
	if h.a.projects.OpenPath() != "~/code/rereel2" {
		t.Fatal(h.a.projects.OpenPath())
	}
	// Delete asks first; No keeps the card.
	asked := 0
	h.a.ask = func(string, string, string, string) bool { asked++; return false }
	tt.Frame()
	mustClick(t, tt, "删除")
	if asked != 1 || len(api.review.deleted) != 1 || h.a.projects.OpenPath() == "" {
		t.Fatal(asked, api.review.deleted)
	}
	h.a.ask = func(string, string, string, string) bool { return true }
	tt.Frame()
	mustClick(t, tt, "删除")
	h.waitUntil(t, "deleted", func(s appstate.Snapshot) bool { return len(s.Review.Projects) == 1 })
	if h.a.projects.OpenPath() != "" || !reflect.DeepEqual(api.review.deleted, []string{"~/code/rereel", "~/code/rereel2"}) {
		t.Fatal(h.a.projects.OpenPath(), api.review.deleted)
	}
}

func TestReviewProjectsAdd(t *testing.T) {
	api := &testAPI{review: testReview{local: true, projects: []heyaapi.Project{{Path: "~/code/old", Name: "old", Summary: "旧的"}}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "to-dos", func(s appstate.Snapshot) bool { return s.Review.Ready })
	tt := h.main(t)
	openAchievement(t, tt, "项目")
	h.waitUntil(t, "projects", func(s appstate.Snapshot) bool { return s.Review.ProjectsReady })
	tt.Frame()
	// Add is one click: the folder dialog, then straight to heya. Cancelling does nothing.
	folder := ""
	h.a.pickFolder = func(string, string) string { return folder }
	mustClick(t, tt, "添加")
	h.waitUntil(t, "cancelled", func(appstate.Snapshot) bool { return !h.a.projects.Busy() })
	// A folder that is not there says why on the list.
	folder = "/missing"
	tt.Frame()
	mustClick(t, tt, "添加")
	h.waitUntil(t, "refused", func(appstate.Snapshot) bool { return h.a.projects.ErrorText() != "" })
	tt.Frame()
	mustLabel(t, tt, "这个目录不存在，或不是绝对路径 / ~/ 开头")
	folder = "~/code/new"
	mustClick(t, tt, "添加")
	h.waitUntil(t, "started", func(appstate.Snapshot) bool { return h.a.projects.PendingTask() == 7 })
	tt.Frame()
	mustLabel(t, tt, "任务 #7 正在读文件夹，回报后这里的卡片就会更新。")
	if h.a.projects.ErrorText() != "" || !reflect.DeepEqual(api.review.described, []string{"/missing::false", "~/code/new::false"}) {
		t.Fatal(h.a.projects.ErrorText(), api.review.described)
	}
	// The task's report reads the cards again and ends the watch.
	h.a.projects.WatchTask([]heyaapi.Task{{ID: 6, ReportedAt: 1}, {ID: 7, Status: "running"}})
	if h.a.projects.PendingTask() != 7 {
		t.Fatal("stopped watching before the report")
	}
	api.mu.Lock()
	api.review.projects = append(api.review.projects, heyaapi.Project{Path: "~/code/new", Name: "新项目", Summary: "AI 写的说明"})
	api.mu.Unlock()
	h.a.projects.WatchTask([]heyaapi.Task{{ID: 7, Status: "idle", ReportedAt: 99}})
	h.waitUntil(t, "read again", func(s appstate.Snapshot) bool { return len(s.Review.Projects) == 2 })
	if h.a.projects.PendingTask() != 0 {
		t.Fatal("still watching")
	}
	tt.Frame()
	mustLabel(t, tt, "AI 写的说明")
	// Describe again on the card: the saved card is rewritten, the list waits for that task.
	mustClick(t, tt, "新项目")
	tt.Frame()
	mustClick(t, tt, "重新整理")
	h.waitUntil(t, "rewriting", func(appstate.Snapshot) bool { return h.a.projects.PendingTask() == 7 })
	if h.a.projects.OpenPath() != "" || api.review.described[2] != "~/code/new::true" {
		t.Fatal(h.a.projects.OpenPath(), api.review.described)
	}
}
