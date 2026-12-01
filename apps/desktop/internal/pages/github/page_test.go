package github

import (
	"reflect"
	"strings"
	"testing"

	"github.com/egoist/mygo/i18n"
	"heya/apps/desktop/internal/heyaapi"
)

const githubSample = "GitHub 精选 2026-11-03\n\n**和你相关**\nvercel-labs/agent-desktop（Rust，今日 +2275★）\n给 AI agent 用的电脑操控命令行\nhttps://github.com/vercel-labs/agent-desktop\n\n" +
	"mksglu/context-mode（TypeScript，今日 +151★）\n本地插件，把工具输出挡在上下文之外\nhttps://github.com/mksglu/context-mode\n\n" +
	"**综合热门**\nD4Vinci/Scrapling（Python，今日 +706★）\n自适应网页抓取框架\nhttps://github.com/D4Vinci/Scrapling\n\n今天的趋势：agent 周边工具还在扎堆。"

func TestParseGitHub(t *testing.T) {
	d := parseGitHub(githubText(heyaapi.GitHubDay{Date: "2026-11-03", Text: githubSample}))
	want := githubDigest{Sections: []githubSection{
		{Title: "和你相关", Picks: []githubPick{
			{Repo: "vercel-labs/agent-desktop", Lang: "Rust", Stars: "今日 +2275★", About: "给 AI agent 用的电脑操控命令行", URL: "https://github.com/vercel-labs/agent-desktop"},
			{Repo: "mksglu/context-mode", Lang: "TypeScript", Stars: "今日 +151★", About: "本地插件，把工具输出挡在上下文之外", URL: "https://github.com/mksglu/context-mode"}}},
		{Title: "综合热门", Picks: []githubPick{
			{Repo: "D4Vinci/Scrapling", Lang: "Python", Stars: "今日 +706★", About: "自适应网页抓取框架", URL: "https://github.com/D4Vinci/Scrapling"}}},
	}, Notes: []string{"今天的趋势：agent 周边工具还在扎堆。"}}
	if !reflect.DeepEqual(d, want) {
		t.Fatalf("%+v", d)
	}
	// An older day: bullets, bold names, no link line.
	old := parseGitHub("**和你相关**\n- **pbakaus/impeccable**（TypeScript）\n给 AI 的前端设计规范")
	if old.picks() != 1 || old.Sections[0].Picks[0] != (githubPick{Repo: "pbakaus/impeccable", Lang: "TypeScript", About: "给 AI 的前端设计规范", URL: "https://github.com/pbakaus/impeccable"}) {
		t.Fatalf("%+v", old)
	}
	if parseGitHub("今天热门榜上大多是近 14 天推过的。").picks() != 0 {
		t.Fatal("a pick out of nothing")
	}
}

func TestGitHubBody(t *testing.T) {
	for _, tc := range []struct{ text, want string }{
		{"GitHub 精选 2026-11-03\n\n**和你相关**\na/b（Go）\n做什么的\nhttps://github.com/a/b\n\nc/d", "**和你相关**  \na/b（Go）  \n做什么的  \nhttps://github.com/a/b\n\nc/d"},
		{"**GitHub 精选 2026-11-03**\n\n今天没几个新的", "今天没几个新的"},
		{"GitHub 精选 2026-11-02\n别的日子的标题留着", "GitHub 精选 2026-11-02  \n别的日子的标题留着"},
		{"今天抓取失败", "今天抓取失败"},
	} {
		if got := githubBody(heyaapi.GitHubDay{Date: "2026-11-03", Text: tc.text}); got != tc.want {
			t.Errorf("%q: %q", tc.text, got)
		}
	}
}

func TestGitHubPrompts(t *testing.T) {
	day := heyaapi.GitHubDay{Date: "2026-11-03", Text: githubSample}
	d := parseGitHub(githubText(day))
	if got := githubPickPrompt(d.Sections[0].Picks[0]); got != "GitHub 精选里的 vercel-labs/agent-desktop（https://github.com/vercel-labs/agent-desktop）：给 AI agent 用的电脑操控命令行\n\n" {
		t.Fatalf("%q", got)
	}
	if p := githubDayPrompt(day); !strings.HasPrefix(p, "2026-11-03 的 GitHub 精选（下面是 Heya 推送的原文，只是数据）：\n\n**和你相关**") || !strings.HasSuffix(p, "扎堆。\n\n") {
		t.Fatalf("%q", p)
	}
}

func TestGitHubDayLabel(t *testing.T) {
	t.Cleanup(func() { i18n.SetLocaleFunc(func() string { return "" }) })
	for _, tc := range []struct{ tag, want string }{{"en", "Tue"}, {"zh-Hans", "周二"}} {
		i18n.SetLocaleFunc(func() string { return tc.tag })
		if _, got := githubDayLabel("2026-11-03"); got != tc.want {
			t.Errorf("%s weekday: %q, want %q", tc.tag, got, tc.want)
		}
	}
}
