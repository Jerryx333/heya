package main

import (
	"context"
	"fmt"
	"os"
	"heya/apps/desktop/internal/pages/research"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

func (f *testAPI) ResearchReports(context.Context) ([]heyaapi.ResearchReport, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.review.local {
		return nil, localOnlyErr
	}
	var list []heyaapi.ResearchReport
	for _, report := range f.review.research {
		report.Body = ""
		list = append(list, report)
	}
	return list, nil
}
func (f *testAPI) ResearchReport(_ context.Context, slug string) (heyaapi.ResearchReport, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, report := range f.review.research {
		if report.Slug == slug {
			return report, nil
		}
	}
	return heyaapi.ResearchReport{}, &heyaapi.Error{Status: 404, Code: "not-found"}
}
func (f *testAPI) SaveResearch(_ context.Context, slug, title, question, body string) (heyaapi.ResearchSaved, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.review.researchSaved = append(f.review.researchSaved, strings.Join([]string{slug, title, question, body}, ":"))
	if f.review.researchFail != "" {
		return heyaapi.ResearchSaved{}, &heyaapi.Error{Status: 502, Code: f.review.researchFail}
	}
	for i, report := range f.review.research {
		if report.Slug == slug {
			changed := report.Title != title || report.Question != question || report.Body != body
			report.Title, report.Question, report.Body = title, question, body
			f.review.research[i] = report
			return heyaapi.ResearchSaved{Report: report, Changed: changed, Deployed: changed && report.Status == "published"}, nil
		}
	}
	return heyaapi.ResearchSaved{}, &heyaapi.Error{Status: 404, Code: "not-found"}
}
func (f *testAPI) DeleteResearch(_ context.Context, slug string) (heyaapi.ResearchTakedown, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.review.researchDeleted = append(f.review.researchDeleted, slug)
	next := []heyaapi.ResearchReport{}
	removed := heyaapi.ResearchTakedown{OK: true}
	for _, report := range f.review.research {
		if report.Slug != slug {
			next = append(next, report)
		} else if report.Status == "published" {
			removed = f.review.researchTakedown
			removed.OK, removed.Deployed = true, true
		}
	}
	f.review.research = next
	return removed, nil
}
func (f *testAPI) PublishResearch(_ context.Context, slug string) (heyaapi.ResearchPublished, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.review.researchActions = append(f.review.researchActions, "publish:"+slug)
	if f.review.researchFail != "" {
		return heyaapi.ResearchPublished{}, &heyaapi.Error{Status: 409, Code: f.review.researchFail}
	}
	for i, report := range f.review.research {
		if report.Slug == slug {
			report.Status, report.Published, report.URL = "published", "2026-10-31", "https://example.test/@u/"+slug
			f.review.research[i] = report
		}
	}
	return heyaapi.ResearchPublished{OK: true, Live: !f.review.researchNotLive}, nil
}
func (f *testAPI) UnpublishResearch(_ context.Context, slug string) (heyaapi.ResearchTakedown, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.review.researchActions = append(f.review.researchActions, "unpublish:"+slug)
	if f.review.researchFail != "" {
		return heyaapi.ResearchTakedown{}, &heyaapi.Error{Status: 409, Code: f.review.researchFail}
	}
	for i, report := range f.review.research {
		if report.Slug == slug {
			report.Status, report.Published, report.URL = "draft", "", ""
			f.review.research[i] = report
		}
	}
	removed := f.review.researchTakedown
	removed.OK, removed.Deployed = true, true
	return removed, nil
}
func (f *testAPI) StartResearch(_ context.Context, question string) (int64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.review.researchStarted = append(f.review.researchStarted, question)
	return 9, nil
}

func researchFixture() []heyaapi.ResearchReport {
	return []heyaapi.ResearchReport{
		{Slug: "multi-machine-agents", Title: "多机派活", Question: "heya 怎么用上空闲的机器？\n第二行", Status: "draft", Created: "2026-10-30",
			Body: "\n## 摘要\n\n- 先做 SSH relay\n"},
		{Slug: "ecc", Title: "ECC 是什么", Question: "ECC 值不值得装？", Status: "published", Created: "2026-10-27", Published: "2026-10-27",
			URL: "https://research.example.dev/@someone/ecc", Body: "\n## 摘要\n\n正文第一段\n"},
	}
}

func TestResearchPage(t *testing.T) {
	api := &testAPI{review: testReview{local: true, pages: []string{"research", "github", "toolkit"}, research: researchFixture()}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "to-dos", func(s appstate.Snapshot) bool { return s.Review.Ready })
	tt := h.main(t)
	// 要事 · 成果 · 调研 ( 第 1 批).
	openAchievement(t, tt, "调研")
	h.waitUntil(t, "reports", func(s appstate.Snapshot) bool { return s.Review.ResearchReady })
	tt.Frame()
	for _, label := range []string{"2 份报告 · 1 份已发布", "多机派活", "草稿", "2026-10-30", "heya 怎么用上空闲的机器？", "ECC 是什么", "已发布", "2026-10-27"} {
		mustLabel(t, tt, label)
	}
	if tt.HasText("第二行") {
		t.Fatal("more than the question's first line in the list")
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "research-list.png"))
	}
	// Find narrows the list as you type, by title, question or slug, every word.
	h.a.research.SetQuery("ecc 装")
	tt.Frame()
	mustLabel(t, tt, "2 份报告中有 1 份匹配“ecc 装”")
	if tt.HasText("多机派活") {
		t.Fatal("a report that does not match")
	}
	h.a.research.SetQuery("没有这个")
	tt.Frame()
	mustLabel(t, tt, "没有匹配的报告")
	h.a.research.SetQuery("")
	tt.Frame()
	// A published report: read it, open it on the site, edit and save it back up.
	mustClick(t, tt, "ECC 是什么")
	tt.Frame()
	mustLabel(t, tt, "已发布 2026-10-27 · 开始于 2026-10-27 · ecc")
	mustLabel(t, tt, "ECC 值不值得装？")
	mustLabel(t, tt, "正文第一段")
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "research-report.png"))
	}
	mustClick(t, tt, "在网站打开")
	if urls := tt.OpenedURLs(); !reflect.DeepEqual(urls, []string{"https://research.example.dev/@someone/ecc"}) {
		t.Fatal(urls)
	}
	mustClick(t, tt, "编辑")
	tt.Frame()
	mustLabel(t, tt, "已经发布：保存会把新版更新到网站，要一两分钟。")
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "research-edit.png"))
	}
	h.a.research.Draft().Title = "ECC 值不值得装"
	h.a.research.Draft().Body += "\n补一段\n"
	mustClick(t, tt, "保存并更新网站")
	tt.Frame()
	if !reflect.DeepEqual(api.review.researchSaved, []string{"ecc:ECC 值不值得装:ECC 值不值得装？:\n## 摘要\n\n正文第一段\n\n补一段\n"}) {
		t.Fatal(api.review.researchSaved)
	}
	mustLabel(t, tt, "已保存，网站也已更新")
	mustLabel(t, tt, "补一段")
	h.waitUntil(t, "list read again", func(s appstate.Snapshot) bool {
		return len(s.Review.Research) == 2 && s.Review.Research[1].Title == "ECC 值不值得装"
	})
	// A failed deploy keeps the fields open and says why; nothing is lost.
	mustClick(t, tt, "编辑")
	h.a.research.Draft().Body = "改不上去"
	api.mu.Lock()
	api.review.researchFail = "deploy-failed"
	api.mu.Unlock()
	tt.Frame()
	mustClick(t, tt, "保存并更新网站")
	tt.Frame()
	if !h.a.research.Editing() || h.a.research.Draft().Body != "改不上去" {
		t.Fatal("edits lost after a failed deploy")
	}
	mustLabel(t, tt, "站点没部署上去，报告保持原样（多半是 wrangler 登录过期，在终端跑 npx wrangler login）")
	mustClick(t, tt, "取消")
	tt.Frame()
	mustLabel(t, tt, "补一段")
	// Back to the list.
	mustClick(t, tt, "返回调研")
	tt.Frame()
	mustLabel(t, tt, "多机派活")
}

func TestResearchDraftEditAndDelete(t *testing.T) {
	api := &testAPI{review: testReview{local: true, pages: []string{"research", "github", "toolkit"}, research: researchFixture()}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "to-dos", func(s appstate.Snapshot) bool { return s.Review.Ready })
	tt := h.main(t)
	openAchievement(t, tt, "调研")
	h.waitUntil(t, "reports", func(s appstate.Snapshot) bool { return s.Review.ResearchReady })
	tt.Frame()
	mustClick(t, tt, "多机派活")
	tt.Frame()
	if tt.HasText("在网站打开") {
		t.Fatal("a draft has no address on the site")
	}
	mustClick(t, tt, "编辑")
	tt.Frame()
	if tt.HasText("保存并更新网站") {
		t.Fatal("a draft does not go up on the site")
	}
	// Unchanged, Save says so; an empty title cannot be saved.
	mustClick(t, tt, "保存")
	tt.Frame()
	mustLabel(t, tt, "没有改动")
	mustClick(t, tt, "编辑")
	h.a.research.Draft().Title = "  "
	tt.Frame()
	mustClick(t, tt, "保存")
	if len(api.review.researchSaved) != 1 {
		t.Fatal("saved with an empty title", api.review.researchSaved)
	}
	// Leaving for another page and back keeps edits not saved.
	h.a.research.Draft().Title = "多机派活：调研"
	mustClick(t, tt, "要处理") // away to 要事 · 要处理
	tt.Frame()
	openAchievement(t, tt, "调研")
	tt.Frame()
	if !h.a.research.Editing() || h.a.research.Draft().Title != "多机派活：调研" {
		t.Fatal("edits lost going to another page and back")
	}
	mustClick(t, tt, "取消")
	tt.Frame()
	// Delete asks first, and says the notes go too; No keeps the report.
	var asked []string
	h.a.ask = func(title, message, detail, yes string) bool { asked = append(asked, message+"|"+detail); return false }
	mustClick(t, tt, "删除")
	if len(asked) != 1 || !strings.Contains(asked[0], "删除「多机派活」？") || !strings.Contains(asked[0], "notes/") || strings.Contains(asked[0], "撤下") ||
		len(api.review.researchDeleted) != 0 || h.a.research.OpenSlug() == "" {
		t.Fatal(asked, api.review.researchDeleted)
	}
	h.a.ask = func(string, string, string, string) bool { return true }
	tt.Frame()
	mustClick(t, tt, "删除")
	h.waitUntil(t, "deleted", func(s appstate.Snapshot) bool { return len(s.Review.Research) == 1 })
	if h.a.research.OpenSlug() != "" || !reflect.DeepEqual(api.review.researchDeleted, []string{"multi-machine-agents"}) {
		t.Fatal(h.a.research.OpenSlug(), api.review.researchDeleted)
	}
	tt.Frame()
	mustLabel(t, tt, "1 份报告 · 1 份已发布")
	// A published one's question says it comes off the site, and what the
	// site keeps showing, in the words Unpublish uses.
	mustClick(t, tt, "ECC 是什么")
	tt.Frame()
	asked = nil
	h.a.ask = func(title, message, detail, yes string) bool { asked = append(asked, detail); return false }
	mustClick(t, tt, "删除")
	if len(asked) != 1 || !strings.Contains(asked[0], "会同时从 Research 站撤下") ||
		!strings.Contains(asked[0], "Cloudflare 的缓存清不掉，个别地方最多还会显示一周，以前部署的专属地址也还能打开。") {
		t.Fatal(asked)
	}
}

// A long report's body opens at its first line, not at its sources, also
// coming back to its edits from another page: a click at the field's top
// left lands in the first line.
func TestResearchEditorOpensAtTop(t *testing.T) {
	var lines []string
	for i := 1; i <= 200; i++ {
		lines = append(lines, fmt.Sprintf("line %d", i))
	}
	long := strings.Join(lines, "\n")
	api := &testAPI{review: testReview{local: true, pages: []string{"research", "github", "toolkit"}, research: []heyaapi.ResearchReport{{Slug: "long", Title: "长", Question: "问", Status: "draft", Created: "2026-10-31", Body: long}}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "to-dos", func(s appstate.Snapshot) bool { return s.Review.Ready })
	tt := h.main(t)
	openAchievement(t, tt, "调研")
	h.waitUntil(t, "reports", func(s appstate.Snapshot) bool { return s.Review.ResearchReady })
	tt.Frame()
	mustClick(t, tt, "长")
	tt.Frame()
	mustClick(t, tt, "编辑")
	tt.Frame()
	typeAtTop := func(text string) int {
		t.Helper()
		label, ok := tt.Find("报告（Markdown）")
		if !ok {
			t.Fatal("no body field")
		}
		tt.ClickAt(label.X+30, label.Y+label.H+16)
		tt.Frame()
		tt.Type(text)
		tt.Frame()
		return strings.Index(h.a.research.Draft().Body, text)
	}
	if at := typeAtTop("X"); at < 0 || at > len("line 1") {
		t.Fatal("typed at", at, "of", len(h.a.research.Draft().Body))
	}
	mustClick(t, tt, "要处理") // away to 要事 · 要处理
	tt.Frame()
	openAchievement(t, tt, "调研")
	tt.Frame()
	if at := typeAtTop("Y"); at < 0 || at > len("lineX 1") {
		t.Fatal("typed at", at, "of", len(h.a.research.Draft().Body), "after coming back")
	}
}

func TestResearchNew(t *testing.T) {
	api := &testAPI{review: testReview{local: true, pages: []string{"research", "github", "toolkit"}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "to-dos", func(s appstate.Snapshot) bool { return s.Review.Ready })
	tt := h.main(t)
	openAchievement(t, tt, "调研")
	h.waitUntil(t, "reports", func(s appstate.Snapshot) bool { return s.Review.ResearchReady })
	tt.Frame()
	mustLabel(t, tt, "还没有报告")
	mustClick(t, tt, "新调研")
	tt.Frame()
	mustLabel(t, tt, "你想让 Heya 查清什么？")
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "research-new.png"))
	}
	// Start waits for a question.
	mustClick(t, tt, "开始")
	if len(api.review.researchStarted) != 0 {
		t.Fatal("started without a question")
	}
	h.a.research.SetQuestion("  Claude Code 的插件生态现在什么样？  ")
	tt.Frame()
	mustClick(t, tt, "开始")
	tt.Frame()
	if !reflect.DeepEqual(api.review.researchStarted, []string{"Claude Code 的插件生态现在什么样？"}) || h.a.research.PendingTask() != 9 || h.a.research.Starting() || h.a.research.QuestionText() != "" {
		t.Fatal(api.review.researchStarted, h.a.research.PendingTask())
	}
	mustLabel(t, tt, "任务 #9 正在调研，回报后报告会显示在这里。")
	// The task's report reads the list again and ends the watch.
	h.a.research.WatchTask([]heyaapi.Task{{ID: 9, Status: "running"}})
	if h.a.research.PendingTask() != 9 {
		t.Fatal("stopped watching before the report")
	}
	api.mu.Lock()
	api.review.research = []heyaapi.ResearchReport{{Slug: "cc-plugins", Title: "插件生态", Question: "Claude Code 的插件生态现在什么样？", Status: "draft", Created: "2026-10-31"}}
	api.mu.Unlock()
	h.a.research.WatchTask([]heyaapi.Task{{ID: 9, Status: "idle", ReportedAt: 99}})
	h.waitUntil(t, "read again", func(s appstate.Snapshot) bool { return len(s.Review.Research) == 1 })
	if h.a.research.PendingTask() != 0 {
		t.Fatal("still watching")
	}
	tt.Frame()
	mustLabel(t, tt, "插件生态")
}

func TestResearchPublishAndUnpublish(t *testing.T) {
	api := &testAPI{review: testReview{local: true, pages: []string{"research", "github", "toolkit"}, research: researchFixture()}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "to-dos", func(s appstate.Snapshot) bool { return s.Review.Ready })
	tt := h.main(t)
	openAchievement(t, tt, "调研")
	h.waitUntil(t, "reports", func(s appstate.Snapshot) bool { return s.Review.ResearchReady })
	tt.Frame()
	mustClick(t, tt, "多机派活")
	tt.Frame()
	if tt.HasText("撤下") {
		t.Fatal("a draft has nothing to take off the site")
	}
	// Publish asks first, says no tweet goes out; No does nothing.
	var asked []string
	h.a.ask = func(title, message, detail, yes string) bool {
		asked = append(asked, message+"|"+detail+"|"+yes)
		return false
	}
	mustClick(t, tt, "发布")
	tt.Frame()
	if len(asked) != 1 || !strings.Contains(asked[0], "把「多机派活」发布到 Research 站？") || !strings.Contains(asked[0], "不发推") ||
		len(api.review.researchActions) != 0 || h.a.research.BusyText() != "" {
		t.Fatal(asked, api.review.researchActions, h.a.research.BusyText())
	}
	h.a.ask = func(string, string, string, string) bool { return true }
	mustClick(t, tt, "发布")
	h.waitUntil(t, "published", func(s appstate.Snapshot) bool {
		return len(s.Review.Research) == 2 && s.Review.Research[0].Status == "published"
	})
	tt.Frame()
	tt.Frame()
	if !reflect.DeepEqual(api.review.researchActions, []string{"publish:multi-machine-agents"}) {
		t.Fatal(api.review.researchActions)
	}
	// The page takes the new state from the list, the body stays.
	for _, label := range []string{"已发布，网站上能看到了", "已发布 2026-10-31 · 开始于 2026-10-30 · multi-machine-agents", "在网站打开", "撤下"} {
		mustLabel(t, tt, label)
	}
	if h.a.research.Shown().Body == "" {
		t.Fatal("body lost")
	}
	// Unpublish says what the site still shows: here a cache near heya's Mac.
	api.mu.Lock()
	api.review.researchTakedown = heyaapi.ResearchTakedown{Site: "cached", Expires: "2026-11-07T02:59:00Z"}
	api.mu.Unlock()
	mustClick(t, tt, "撤下")
	h.waitUntil(t, "unpublished", func(s appstate.Snapshot) bool { return s.Review.Research[0].Status == "draft" })
	tt.Frame()
	tt.Frame()
	until, _ := time.Parse(time.RFC3339, "2026-11-07T02:59:00Z")
	mustLabel(t, tt, "已从网站撤下，改回草稿；你这台 Mac 附近的 Cloudflare 可能还会显示旧页面，直到 "+until.Local().Format("2006-01-02 15:04")+"（pages.dev 缓存无法清除）")
	mustLabel(t, tt, "发布")
	// A page not up within the check is published all the same.
	api.mu.Lock()
	api.review.researchNotLive = true
	api.mu.Unlock()
	mustClick(t, tt, "发布")
	h.waitUntil(t, "published again", func(s appstate.Snapshot) bool { return s.Review.Research[0].Status == "published" })
	tt.Frame()
	tt.Frame()
	mustLabel(t, tt, "已发布，但 90 秒后网站上还没看到页面；过一分钟再打开看看")
	// Taken off elsewhere meanwhile: nothing done, and it says so.
	api.mu.Lock()
	api.review.researchFail = "state-changed"
	api.mu.Unlock()
	mustClick(t, tt, "撤下")
	h.waitUntil(t, "refused", func(appstate.Snapshot) bool { return h.a.research.ErrorText() != "" })
	tt.Frame()
	mustLabel(t, tt, "这篇报告刚在别处发布或撤下了，回列表再看")
	// While a question is up, no busy line: nothing runs until it is answered.
	h.a.research.SetBusy("正在从网站撤下…")
	h.a.showQuestion(kit.Question{Title: "撤下调研报告", Message: "把「多机派活」从 Research 站撤下？", Yes: "撤下", Answer: func(bool) {}})
	tt.Frame()
	if tt.HasText("正在从网站撤下…") {
		t.Fatal("busy while still asking")
	}
	h.a.dropQuestion()
	tt.Frame()
	mustLabel(t, tt, "正在从网站撤下…")
	h.a.research.SetBusy("")
	// Deleting a published report says what the site still shows, on the list.
	api.mu.Lock()
	api.review.researchFail, api.review.researchTakedown = "", heyaapi.ResearchTakedown{Site: "still-up"}
	api.mu.Unlock()
	tt.Frame()
	mustClick(t, tt, "删除")
	h.waitUntil(t, "deleted", func(s appstate.Snapshot) bool { return len(s.Review.Research) == 1 })
	tt.Frame()
	tt.Frame()
	if h.a.research.OpenSlug() != "" {
		t.Fatal("still open")
	}
	mustLabel(t, tt, "已删除并从网站撤下，但部署 90 秒后网站上仍有显示；过几分钟再看看")
}

func TestResearchTakedownNote(t *testing.T) {
	expires := "2026-11-07T02:59:00Z"
	at, _ := time.Parse(time.RFC3339, expires)
	for _, c := range []struct {
		removed heyaapi.ResearchTakedown
		want    string
	}{
		{heyaapi.ResearchTakedown{OK: true}, "已删除"},
		{heyaapi.ResearchTakedown{OK: true, Deployed: true, Site: "gone"}, "已删除"},
		{heyaapi.ResearchTakedown{OK: true, Deployed: true, Site: "cached", Expires: expires}, "已删除；你这台 Mac 附近的 Cloudflare 可能还会显示旧页面，直到 " + at.Local().Format("2006-01-02 15:04") + "（pages.dev 缓存无法清除）"},
		{heyaapi.ResearchTakedown{OK: true, Deployed: true, Site: "cached", Expires: "soon"}, "已删除；你这台 Mac 附近的 Cloudflare 可能还会显示旧页面，最多一周（pages.dev 缓存无法清除）"},
		{heyaapi.ResearchTakedown{OK: true, Deployed: true, Site: "unknown"}, "已删除；没能确认 Cloudflare 是否还缓存着旧页面"},
		{heyaapi.ResearchTakedown{OK: true, Deployed: true, Site: "still-up"}, "已删除，但部署 90 秒后网站上仍有显示；过几分钟再看看"},
	} {
		if got := displayText(research.New(researchHost{}).TakedownNote(deferredText("researchDeleted", nil), c.removed)); got != c.want {
			t.Errorf("%+v: %q", c.removed, got)
		}
	}
}
