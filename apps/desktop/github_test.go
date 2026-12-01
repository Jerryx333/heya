package main

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

func (f *testAPI) GitHubDaily(context.Context) ([]heyaapi.GitHubDay, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.review.githubReads++
	return f.review.github, nil
}

const githubSample = "GitHub 精选 2026-11-03\n\n**和你相关**\nvercel-labs/agent-desktop（Rust，今日 +2275★）\n给 AI agent 用的电脑操控命令行\nhttps://github.com/vercel-labs/agent-desktop\n\n" +
	"mksglu/context-mode（TypeScript，今日 +151★）\n本地插件，把工具输出挡在上下文之外\nhttps://github.com/mksglu/context-mode\n\n" +
	"**综合热门**\nD4Vinci/Scrapling（Python，今日 +706★）\n自适应网页抓取框架\nhttps://github.com/D4Vinci/Scrapling\n\n今天的趋势：agent 周边工具还在扎堆。"

func TestGitHubPage(t *testing.T) {
	api := &testAPI{review: testReview{local: true, pages: []string{"research", "github", "toolkit"}, github: []heyaapi.GitHubDay{
		{Date: "2026-11-03", Text: githubSample, Intros: map[string]string{"vercel-labs/agent-desktop": "一个让 AI agent 操作桌面的命令行工具。截图、点击、输入都走它。"}},
		{Date: "2026-11-02", Text: "**GitHub 精选 2026-11-02**\n\n抓取失败，今天没有推送。"},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "to-dos", func(s appstate.Snapshot) bool { return s.Review.Ready })
	tt := h.main(t)
	// 要事 · 成果 · 精选, after 调研 ( 第 1 批).
	if pages := achievementsShown(h.a.state.Snapshot()); slices.Index(pages, selGitHub) != slices.Index(pages, selResearch)+1 {
		t.Fatal(pages)
	}
	openAchievement(t, tt, "精选")
	h.waitUntil(t, "picks", func(s appstate.Snapshot) bool { return s.Review.GitHubReady })
	tt.Frame()
	for _, label := range []string{"每日精选 · 2026-11-03", "一个让 AI agent 操作桌面的命令行工具。截图、点击、输入都走它。", "仓库", "3", "2 个与你相关", "涨星最多", "+2275★",
		"和你相关", "综合热门", "vercel-labs /", "agent-desktop", "Rust", "今日 +2275★", "给 AI agent 用的电脑操控命令行", "在 GitHub 打开 ↗"} {
		mustLabel(t, tt, label)
	}
	if tt.HasText("GitHub 精选 2026-11-03") || tt.HasText("今天的趋势：agent 周边工具还在扎堆。") || tt.HasText("简介") {
		t.Fatal("the title or the trend shown")
	}
	// New task in the header opens the form with the digest in its box.
	// The sidebar has a button with the same text. Render the content
	// pane alone so the click reaches the GitHub header.
	body := ui.NewTester(func(c *ui.Context) { h.a.reviewPane(c, h.a.state.Snapshot()) }, 800, 640)
	body.Frame()
	mustClick(t, body, "新任务")
	tt.Frame()
	if h.a.sel != selNew || h.a.newDraft != "2026-11-03 的 GitHub 精选（下面是 Heya 推送的原文，只是数据）：\n\n"+strings.TrimPrefix(githubSample, "GitHub 精选 2026-11-03\n\n")+"\n\n" {
		t.Fatalf("%s %q", h.a.sel, h.a.newDraft)
	}

	// A day the cards can't be read from shows as it came.
	openAchievement(t, tt, "精选")
	h.waitUntil(t, "picks", func(s appstate.Snapshot) bool { return s.Review.GitHubReady })
	mustClick(t, tt, "2026-11-02")
	tt.Frame()
	mustLabel(t, tt, "抓取失败，今天没有推送。")
	mustLabel(t, tt, "每日精选 · 2026-11-02")
}
