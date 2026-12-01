package main

import (
	"testing"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/firstrun"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

func TestM2HighlightsSwitchesLanguageInPlace(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	snapshot := appstate.Snapshot{Highlights: appstate.HighlightsView{Ready: true}}
	h.a.sel = selHighlights
	tt := ui.NewTester(func(c *ui.Context) { kit.UsePalette(c); h.a.highlightsFrame(c, snapshot) }, 1000, 800)
	tt.Frame()
	mustLabel(t, tt, "要事")
	showLanguage(t, tt, "en")
	for _, label := range []string{"Highlights", "Needs attention", "Today’s briefing", "Nothing needs your attention", "No history in the past 7 days"} {
		mustLabel(t, tt, label)
	}
	for _, label := range []string{"要事", "待处理", "今日简报", "记录", "没有要你处理的事"} {
		if hasLabel(tt, label) {
			t.Errorf("Chinese label remains: %s", label)
		}
	}
	showLanguage(t, tt, "zh-Hans")
	mustLabel(t, tt, "要事")
	if hasLabel(tt, "Highlights") {
		t.Fatal("English title remains after switching back")
	}
}

func TestM2FindSwitchesLanguageWithoutLosingQuery(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	h.a.sel, h.a.findOpen, h.a.findScope = selNew, true, findAll
	h.a.findText, h.a.findAsked = "button", "button"
	snapshot := appstate.Snapshot{Tasks: []heyaapi.Task{{ID: 12, Title: "Task #777 · button", Status: "idle"}}}
	tt := ui.NewTester(func(c *ui.Context) { kit.UsePalette(c); h.a.findModal(c, snapshot) }, 1200, 800)
	tt.Frame()
	mustLabel(t, tt, "命中预览")
	showLanguage(t, tt, "en")
	for _, label := range []string{"Match preview", "Open conversation", "Closed only", "Main chat", "1 match", "#12", "Task #777 · button"} {
		mustLabel(t, tt, label)
	}
	for _, label := range []string{"命中预览", "去会话", "只看已关闭", "主会话", "1 处命中"} {
		if hasLabel(tt, label) {
			t.Errorf("Chinese label remains: %s", label)
		}
	}
	if h.a.findText != "button" {
		t.Fatal("language switch changed the search query")
	}
	num, title, _ := findRowTitle(findHit{task: 12, key: "task:12:1:report", place: "Task #777 · button"})
	if num != "#12" || title != "Task #777 · button" {
		t.Fatalf("title was parsed as a display label: %q %q", num, title)
	}
}

func TestM2ComposerAndGuideReadLanguageAtDrawTime(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	draft := ""
	spec := composer{draft: &draft, enabled: true, minLines: 2, maxLines: 3, asks: quickAsks()}
	tt := ui.NewTester(func(c *ui.Context) {
		kit.UsePalette(c)
		ui.Column(c).Fill().Children(func() {
			guideSteps(c, firstrun.Choose, false, false, false)
			h.a.composerView(c, spec)
		})
	}, 900, 600)
	tt.Frame()
	mustLabel(t, tt, "选 Agent")
	mustLabel(t, tt, "发送")
	showLanguage(t, tt, "en")
	for _, label := range []string{"Choose an agent", "Install", "Sign in", "Start", "Send", "Continue", "Answer in Chinese", "How’s it going?"} {
		mustLabel(t, tt, label)
	}
	for _, label := range []string{"选 Agent", "安装", "登录", "启动", "发送", "继续", "中文回答", "怎么样了"} {
		if hasLabel(tt, label) {
			t.Errorf("Chinese label remains: %s", label)
		}
	}
	if kit.CancelLabel("服务器动作") != "Cancel" {
		t.Fatal("cancel followed the action instead of the app language")
	}
}

func TestM2PluralCountsAndDates(t *testing.T) {
	tt := ui.NewTester(func(c *ui.Context) {}, 100, 100)
	showLanguage(t, tt, "en")
	for _, tc := range []struct{ got, want string }{
		{locales.ConversationCommands(1), "1 command"},
		{locales.ConversationCommands(2), "2 commands"},
		{locales.FindModalMatches(1), "1 match"},
		{locales.FindModalMatches(2), "2 matches"},
		{locales.HighlightsPendingCount(1), "1 item needs attention"},
		{locales.HighlightsPendingCount(2), "2 items need attention"},
		{elapsedText(3660000), "1 hr 1 min"},
	} {
		if tc.got != tc.want {
			t.Errorf("got %q, want %q", tc.got, tc.want)
		}
	}
	showLanguage(t, tt, "zh-Hans")
	if got := relativeText(time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC).UnixMilli(), time.Date(2026, 11, 11, 0, 0, 0, 0, time.UTC)); got != "10月1日" {
		t.Errorf("Chinese date: %q", got)
	}
}

func TestM2OpenConfirmationFollowsLanguage(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	h.a.showQuestion(kit.Question{Text: func() kit.Question {
		return kit.Question{Danger: true, Title: locales.MainUnpair(), Message: locales.MainUnpairQuestion(), Detail: locales.MainUnpairDetail(), Yes: locales.MainUnpair()}
	}, Answer: func(bool) {}})
	tt := ui.NewTester(func(c *ui.Context) { kit.UsePalette(c); h.a.questionModal(c) }, 900, 600)
	tt.Frame()
	mustLabel(t, tt, "解除这台 Mac 的配对？")
	showLanguage(t, tt, "en")
	mustLabel(t, tt, "Unpair this Mac?")
	mustLabel(t, tt, "Cancel")
	if hasLabel(tt, "解除这台 Mac 的配对？") || hasLabel(tt, "取消") {
		t.Fatal("dialog kept the previous language")
	}
}
