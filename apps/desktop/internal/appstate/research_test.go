package appstate

import (
	"context"
	"reflect"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

// fakeResearch is the research routes of fakeAPI.
type fakeResearch struct {
	reports  []heyaapi.ResearchReport
	listErr  error
	lists    int
	saved    heyaapi.ResearchSaved
	saveErr  error
	saves    []string
	deleted  []string
	delErr   error
	started  []string
	startErr error
	// publishes and unpublishes as action:slug; takedown is what unpublish and
	// delete answer.
	actions   []string
	actionErr error
	published heyaapi.ResearchPublished
	takedown  heyaapi.ResearchTakedown
}

func (f *fakeAPI) ResearchReports(context.Context) ([]heyaapi.ResearchReport, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.research.lists++
	return f.research.reports, f.research.listErr
}
func (f *fakeAPI) ResearchReport(_ context.Context, slug string) (heyaapi.ResearchReport, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, report := range f.research.reports {
		if report.Slug == slug {
			return report, nil
		}
	}
	return heyaapi.ResearchReport{}, &heyaapi.Error{Status: 404, Code: "not-found"}
}
func (f *fakeAPI) SaveResearch(_ context.Context, slug, title, question, body string) (heyaapi.ResearchSaved, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.research.saves = append(f.research.saves, slug+":"+title+":"+question+":"+body)
	return f.research.saved, f.research.saveErr
}
func (f *fakeAPI) DeleteResearch(_ context.Context, slug string) (heyaapi.ResearchTakedown, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.research.deleted = append(f.research.deleted, slug)
	if f.research.delErr != nil {
		return heyaapi.ResearchTakedown{}, f.research.delErr
	}
	return f.research.takedown, nil
}
func (f *fakeAPI) PublishResearch(_ context.Context, slug string) (heyaapi.ResearchPublished, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.research.actions = append(f.research.actions, "publish:"+slug)
	if f.research.actionErr != nil {
		return heyaapi.ResearchPublished{}, f.research.actionErr
	}
	return f.research.published, nil
}
func (f *fakeAPI) UnpublishResearch(_ context.Context, slug string) (heyaapi.ResearchTakedown, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.research.actions = append(f.research.actions, "unpublish:"+slug)
	if f.research.actionErr != nil {
		return heyaapi.ResearchTakedown{}, f.research.actionErr
	}
	return f.research.takedown, nil
}
func (f *fakeAPI) StartResearch(_ context.Context, question string) (int64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.research.started = append(f.research.started, question)
	if f.research.startErr != nil {
		return 0, f.research.startErr
	}
	return 31, nil
}

func TestResearchListSaveDeleteStart(t *testing.T) {
	api := &fakeAPI{research: fakeResearch{reports: []heyaapi.ResearchReport{{Slug: "a", Title: "甲"}, {Slug: "b", Title: "乙"}}}}
	s := New(Deps{})
	s.api = api
	ctx := context.Background()
	s.RefreshResearch(ctx)
	if view := s.Snapshot().Review; !view.ResearchReady || len(view.Research) != 2 || view.ResearchErr != "" {
		t.Fatal(view)
	}
	// A failed read keeps the list and says why.
	api.research.listErr = &heyaapi.Error{Status: 404, Code: "no-research"}
	s.RefreshResearch(ctx)
	if view := s.Snapshot().Review; len(view.Research) != 2 || view.ResearchErr != "Heya 没配 research-use 的位置（config.json 的 app.researchHome）" {
		t.Fatal(view)
	}
	api.research.listErr = nil
	if report, failure := s.ResearchReport(ctx, "gone"); report.Slug != "" || failure != "这篇报告已经不在了" {
		t.Fatal(report, failure)
	}
	// Save trims the one-line fields, keeps the body, and reads the list again.
	api.research.saved = heyaapi.ResearchSaved{Report: heyaapi.ResearchReport{Slug: "a", Title: "甲二"}, Changed: true}
	lists := api.research.lists
	if saved, failure := s.SaveResearch(ctx, "a", " 甲二 ", " 问 ", "  正文\n"); saved.Report.Title != "甲二" || failure != "" || api.research.lists != lists+1 ||
		!reflect.DeepEqual(api.research.saves, []string{"a:甲二:问:  正文\n"}) {
		t.Fatal(saved, failure, api.research.saves)
	}
	api.research.saved.Warning = "commit"
	if saved, failure := s.SaveResearch(ctx, "a", "甲", "问", ""); saved.Report.Slug != "a" || failure != "已保存，但 research-use 的 git 提交没成功" {
		t.Fatal(saved, failure)
	}
	for errCode, want := range map[string]string{"deploy-failed": "站点没部署上去，报告保持原样（多半是 wrangler 登录过期，在终端跑 npx wrangler login）",
		"research-failed": "research 命令行出错了，报告没动", "invalid": "内容不合规定（长度、换行或空白）"} {
		api.research.saveErr = &heyaapi.Error{Status: 502, Code: errCode}
		if saved, failure := s.SaveResearch(ctx, "a", "甲", "问", ""); saved.Report.Slug != "" || failure != want {
			t.Fatal(errCode, saved, failure)
		}
	}
	api.research.saveErr = &heyaapi.Error{Status: 413}
	if _, failure := s.SaveResearch(ctx, "a", "甲", "问", ""); failure != "正文太长（超过 1 MB）" {
		t.Fatal(failure)
	}
	// Delete drops it from the list and says what the site still shows; one
	// already gone counts as deleted.
	api.research.takedown = heyaapi.ResearchTakedown{OK: true, Deployed: true, Site: "cached", Expires: "2026-11-07T02:59:00Z", Warning: "commit"}
	if removed, failure := s.DeleteResearch(ctx, "a"); !removed.OK || removed.Site != "cached" || failure != "已删除，但 research-use 的 git 提交没成功" ||
		len(s.Snapshot().Review.Research) != 1 {
		t.Fatal(removed, failure, s.Snapshot().Review.Research)
	}
	api.research.delErr = &heyaapi.Error{Status: 404, Code: "not-found"}
	if removed, failure := s.DeleteResearch(ctx, "b"); !removed.OK || removed.Deployed || failure != "" || len(s.Snapshot().Review.Research) != 0 {
		t.Fatal(removed, failure)
	}
	api.research.delErr = &heyaapi.Error{Status: 502, Code: "deploy-failed"}
	if removed, failure := s.DeleteResearch(ctx, "c"); removed.OK || failure == "" {
		t.Fatal("a failed delete said nothing")
	}
	// Publish and unpublish read the list again; a commit warning, a report
	// changed elsewhere and a CLI stopped halfway each say so.
	api.research.reports = []heyaapi.ResearchReport{{Slug: "d", Title: "丁", Status: "published"}}
	api.research.published = heyaapi.ResearchPublished{OK: true, Live: true}
	lists = api.research.lists
	if published, failure := s.PublishResearch(ctx, "d"); !published.OK || failure != "" || api.research.lists != lists+1 || s.Snapshot().Review.Research[0].Status != "published" {
		t.Fatal(published, failure)
	}
	api.research.published.Warning = "commit"
	if _, failure := s.PublishResearch(ctx, "d"); failure != "已发布，但 research-use 的 git 提交没成功" {
		t.Fatal(failure)
	}
	api.research.takedown = heyaapi.ResearchTakedown{OK: true, Deployed: true, Site: "gone"}
	if removed, failure := s.UnpublishResearch(ctx, "d"); !removed.OK || removed.Site != "gone" || failure != "" || api.research.lists != lists+3 {
		t.Fatal(removed, failure)
	}
	api.research.takedown.Warning = "commit"
	if _, failure := s.UnpublishResearch(ctx, "d"); failure != "已撤下，但 research-use 的 git 提交没成功" {
		t.Fatal(failure)
	}
	for errCode, want := range map[string]string{"state-changed": "这篇报告刚在别处发布或撤下了，回列表再看",
		"research-timeout": "research 命令行太久没答完，被停掉了，可能只做了一半：回列表看看现在的样子"} {
		api.research.actionErr = &heyaapi.Error{Status: 409, Code: errCode}
		if published, failure := s.PublishResearch(ctx, "d"); published.OK || failure != want {
			t.Fatal(errCode, published, failure)
		}
		if removed, failure := s.UnpublishResearch(ctx, "d"); removed.OK || failure != want {
			t.Fatal(errCode, removed, failure)
		}
	}
	if !reflect.DeepEqual(api.research.actions, []string{"publish:d", "publish:d", "unpublish:d", "unpublish:d", "publish:d", "unpublish:d", "publish:d", "unpublish:d"}) {
		t.Fatal(api.research.actions)
	}
	api.research.actionErr = nil
	if id, failure := s.StartResearch(ctx, "问题"); id != 31 || failure != "" || !reflect.DeepEqual(api.research.started, []string{"问题"}) {
		t.Fatal(id, failure)
	}
	api.research.startErr = &heyaapi.Error{Status: 503, Code: "busy"}
	if id, failure := s.StartResearch(ctx, "问题"); id != 0 || failure != "Heya 还没准备好，过一会儿再试" {
		t.Fatal(id, failure)
	}
	// Through the tunnel the whole Review group hides, Research with it, and is not asked again.
	api.research.listErr = localOnly
	s.RefreshResearch(ctx)
	lists = api.research.lists
	s.RefreshResearch(ctx)
	if view := s.Snapshot().Review; !view.Hidden || api.research.lists != lists {
		t.Fatal(view, api.research.lists)
	}
}

func (f *fakeAPI) GitHubDaily(context.Context) ([]heyaapi.GitHubDay, error) {
	return nil, nil
}
