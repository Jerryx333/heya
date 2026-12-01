package main

import (
	"context"
	"errors"
	"heya/apps/desktop/internal/pages/toolkit"
	"slices"
	"strings"
	"testing"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

func (f *testAPI) Toolkit(context.Context) (heyaapi.Toolkit, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.review.toolkitReads++
	return f.review.toolkit, nil
}

const toolkitAt = int64(1793800000000)

var toolkitSample = heyaapi.Toolkit{CheckedAt: toolkitAt + 3600_000, Machines: []heyaapi.ToolkitMachine{
	{Name: "example-mac-a", CheckedAt: toolkitAt + 3600_000, Manager: "0.15.5"},
	{Name: "example-mac-b", CheckedAt: toolkitAt, TriedAt: toolkitAt + 3600_000, Error: "unreachable"}},
	Tools: []heyaapi.ToolkitTool{
		{Name: "use", Cells: map[string]heyaapi.ToolkitCell{"example-mac-a": {Version: "0.15.5", State: "current"}, "example-mac-b": {Version: "0.15.5", State: "current"}}},
		{Name: "sample-device", Cells: map[string]heyaapi.ToolkitCell{
			"example-mac-a":    {Version: "0.27.39", State: "pinned", Pinned: "fork 构建（含 1Password 登录）", Fork: &heyaapi.ToolkitFork{State: "behind", Behind: 3}},
			"example-mac-b": {Version: "0.27.39", State: "pinned", Pinned: "fork 构建"}}},
		{Name: "chrome-use", Cells: map[string]heyaapi.ToolkitCell{"example-mac-a": {Version: "1.5.280", State: "behind", Latest: "1.5.281"}, "example-mac-b": {Version: "1.5.281", State: "current"}}},
		{Name: "sample-profile", Cells: map[string]heyaapi.ToolkitCell{"example-mac-a": {State: "manual", Note: "installed version has no upgrade command"}}},
		{Name: "sample-messenger", Cells: map[string]heyaapi.ToolkitCell{"example-mac-a": {Version: "1.19.17", State: "failed"}}}}}

func TestToolkitPage(t *testing.T) {
	api := &testAPI{review: testReview{local: true, pages: []string{"toolkit"}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "to-dos", func(s appstate.Snapshot) bool { return s.Review.Ready })
	tt := h.main(t)
	// Settings · 体检和反馈's 工具箱 opens it ( 第 1 批): no row in the column.
	if slices.Contains(h.a.navOrder(h.a.state.Snapshot()), selToolkit) {
		t.Fatal("工具箱 still in the column")
	}
	h.a.selectReview(selToolkit)
	tt.Frame()
	h.waitUntil(t, "toolkit", func(s appstate.Snapshot) bool { return s.Review.ToolkitReady })
	tt.Frame()
	mustLabel(t, tt, "还没检查过")

	// Each visit reads again.
	api.mu.Lock()
	api.review.toolkit = toolkitSample
	api.mu.Unlock()
	h.a.selectReview(selToolkit)
	tt.Frame()
	h.waitUntil(t, "toolkit", func(s appstate.Snapshot) bool { return s.Review.Toolkit.CheckedAt != 0 })
	tt.Frame()
	for _, label := range []string{"上次检查：" + toolkit.CheckedTime(toolkitAt+3600_000), "有 2 项可升级",
		"example-mac-b没有回应（" + toolkit.CheckedTime(toolkitAt+3600_000) + "）；显示 " + toolkit.CheckedTime(toolkitAt) + " 的结果",
		"工具", "example-mac-a", "example-mac-b", "1.5.280 → 1.5.281", "1.5.281", "固定的分支", "分支落后 3 个提交", "手动管理", "检查失败", "?", "—",
		"每天 9:00 检查，不会自动升级。", "让 Heya 升级"} {
		mustLabel(t, tt, label)
	}
	if tt.HasText("还没检查过") {
		t.Fatal("still empty")
	}
	if api.review.toolkitReads != 2 {
		t.Fatal(api.review.toolkitReads)
	}

	// 让 Heya 升级: a task listing each Mac's tool that is behind, opened in the main window.
	mustClick(t, tt, "开一个任务把这 2 项升到最新")
	tt.Frame()
	api.mu.Lock()
	creates := append([]heyaapi.CreateTaskRequest(nil), api.creates...)
	api.mu.Unlock()
	if len(creates) != 1 {
		t.Fatalf("the task: %+v", creates)
	}
	for _, want := range []string{"工具箱里有 2 项可以升级", "- example-mac-a 上的 sample-device（固定的分支，0.27.39）：分支比上游落后 3 个提交", "- example-mac-a 上的 chrome-use：1.5.280 → 1.5.281", "不要用上游版本直接覆盖"} {
		if !strings.Contains(creates[0].Prompt, want) {
			t.Fatalf("no %q in %q", want, creates[0].Prompt)
		}
	}
	if strings.Contains(creates[0].Prompt, "example-mac-b 上的 chrome-use") || strings.Contains(creates[0].Prompt, "sample-profile") {
		t.Fatalf("named one that is current: %q", creates[0].Prompt)
	}
	if h.a.sel != taskSel(7) {
		t.Fatalf("not in the task: %q", h.a.sel)
	}
	// Back on the page for the same check: the button opens that task, no second one.
	h.a.selectReview(selToolkit)
	tt.Frame()
	h.waitUntil(t, "toolkit", func(s appstate.Snapshot) bool { return s.Review.Toolkit.CheckedAt != 0 })
	tt.Frame()
	mustClick(t, tt, "看升级任务")
	tt.Frame()
	api.mu.Lock()
	n := len(api.creates)
	api.mu.Unlock()
	if n != 1 || h.a.sel != taskSel(7) {
		t.Fatalf("a second task (%d) or not in it: %q", n, h.a.sel)
	}
	// A failure is said only while there is something to upgrade.
	h.a.toolkit = toolkit.New(failingToolkitHost{toolkitHost{h.a}})
	h.a.selectReview(selToolkit)
	tt.Frame()
	mustClick(t, tt, "开一个任务把这 2 项升到最新")
	tt.Frame()
	mustLabel(t, tt, "没能开任务，请稍后再试")

	// All current: no button.
	api.mu.Lock()
	api.review.toolkit = heyaapi.Toolkit{CheckedAt: toolkitAt, Machines: toolkitSample.Machines[:1], Tools: toolkitSample.Tools[:1]}
	api.mu.Unlock()
	h.a.selectReview(selToolkit)
	tt.Frame()
	h.waitUntil(t, "toolkit", func(s appstate.Snapshot) bool { return s.Review.Toolkit.CheckedAt == toolkitAt })
	tt.Frame()
	mustLabel(t, tt, "全部都是最新的")
	if tt.HasText("让 Heya 升级") || tt.HasText("没能开任务，请稍后再试") {
		t.Fatal("a button with nothing to upgrade")
	}
}

type failingToolkitHost struct{ toolkitHost }

func (failingToolkitHost) StartUpgrade(_ string, done func(int64, error)) {
	done(0, errors.New("upgrade failed"))
}
