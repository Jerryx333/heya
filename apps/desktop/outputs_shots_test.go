package main

import (
	"os"
	"path/filepath"
	"testing"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// TestOutputsShots saves 要事 · 成果's tabs for the evidence page ( 第 4
// 批): HEYA_SHOT=<dir>.
func TestOutputsShots(t *testing.T) {
	shot := os.Getenv("HEYA_SHOT")
	if shot == "" {
		t.Skip("HEYA_SHOT not set")
	}
	dir := t.TempDir()
	file := func(name string, size int64) string {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, make([]byte, size), 0o644); err != nil {
			t.Fatal(err)
		}
		return path
	}
	sz := func(n int64) *int64 { return &n }
	api := &testAPI{review: testReview{local: true, pages: []string{"outputs", "research", "github"},
		outputs: []heyaapi.Output{
			{Task: 1154, Title: "调研优秀 UI/UX 设计资源", Name: "index.html", Path: file("index.html", 156_000), Size: sz(156_000), At: at(-40)},
			{Task: 1201, Title: "给周报写摘要", Name: "周报摘要-11月第3周.md", Path: file("周报摘要.md", 4_000), Size: sz(4_000), At: at(-180)},
			{Task: 1163, Title: "研究 easyslides 制作 PPT", Name: "easyslides-试做.pptx", Path: file("easyslides.pptx", 2_100_000), Size: sz(2_100_000), At: at(-210)},
			{Task: 1152, Title: "编写多 Agent 协作制作网站教程", Name: "教程", Path: dir, Folder: true, At: at(-1500)},
			{Task: 404, Title: "模拟交易 纸账户每日巡检", Name: "trading-巡检.csv", Missing: true, At: at(-6000)},
		},
		research: []heyaapi.ResearchReport{
			{Slug: "ui-sources", Title: "优秀 UI/UX 设计资源", Question: "哪些设计资源值得长期看", Status: "draft", Created: "2026-11-21"},
			{Slug: "easyslides", Title: "easyslides 做 PPT 的能力", Question: "能不能用来出周报 PPT", Status: "published", Created: "2026-11-20"},
		},
		projects: []heyaapi.Project{
			{Path: "/Users/me/code/heya", Name: "heya", Summary: "Heya 背后的后台", CreatedAt: at(-9000), UpdatedAt: at(-30)},
			{Path: "/Users/me/code/tasks", Name: "tasks", Summary: "任务的默认目录", CreatedAt: at(-9000), UpdatedAt: at(-300)},
		},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "review read", func(s appstate.Snapshot) bool { return s.Review.Ready })
	tt := h.main(t)
	for _, page := range []struct{ name, sel string }{
		{"1-files", selOutputs}, {"2-research", selResearch}, {"3-projects", selProjects},
	} {
		h.a.files.FilterTask(0)
		h.a.selectReview(page.sel)
		for i := 0; i < 20; i++ {
			tt.Frame()
		}
		saveShot(t, tt, filepath.Join(shot, page.name+".png"))
	}
}
