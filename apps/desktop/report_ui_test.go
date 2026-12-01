package main

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/report"
	"heya/apps/desktop/locales"
)

// reportFixture makes h a build that sends reports, to a recorder: its logs
// in a directory of the test's, with a crash log, and its answer in another.
type reportFixture struct {
	sent []report.Report
	err  error
}

func withReports(t *testing.T, h *testApp) *reportFixture {
	t.Helper()
	f := &reportFixture{}
	h.a.reports = "https://example.com/v1/reports"
	h.a.logDir = t.TempDir()
	h.a.crashChoiceFile = filepath.Join(t.TempDir(), "heya", "crash-reports")
	h.a.sendReport = func(_ context.Context, r report.Report) error {
		if f.err != nil {
			return f.err
		}
		f.sent = append(f.sent, r)
		return nil
	}
	if err := os.WriteFile(filepath.Join(h.a.logDir, "heya.log"), []byte("time=… level=INFO msg=start build=\"Heya\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	crash(t, h, "20261106-101010-crash.log")
	return f
}

func crash(t *testing.T, h *testApp, name string) {
	t.Helper()
	dir := filepath.Join(h.a.logDir, "crashes")
	os.MkdirAll(dir, 0o700)
	text := "Heya 0.3.0 (abc1234) darwin/arm64 go1.27.3, started 2026-11-06T04:10:10Z\npanic: boom\n\ngoroutine 1 [running]:\nmain.main()\n\theya/apps/desktop/main.go:341 +0x2b8\n"
	if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
}

const crashQuestion = "Heya 上次意外退出了。把崩溃报告发给 Heya 的作者吗？"

// TestTheCrashQuestionIsAskedOnceAndRemembered: after a crash the question
// shows; Send sends the report and keeps on, so the next crash goes without
// asking; one that could not go is tried at the next start.
func TestTheCrashQuestionIsAskedOnceAndRemembered(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	f := withReports(t, h)
	tt := h.main(t)
	h.a.checkCrashes(report.LoadChoice(h.a.crashChoiceFile))
	tt.Frame()
	mustLabel(t, tt, crashQuestion)
	mustLabel(t, tt, "不发送")
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		for _, dark := range []bool{false, true} {
			tt.SetDark(dark)
			tt.Frame()
			saveShot(t, tt, filepath.Join(dir, "crash-question"+map[bool]string{false: "-light", true: "-dark"}[dark]+".png"))
		}
		tt.SetDark(false)
		tt.Frame()
	}
	clickDialogSend(t, tt)
	tt.Frame()
	if len(f.sent) != 1 || f.sent[0].Kind != "crash" || len(f.sent[0].Files) != 1 || !strings.Contains(f.sent[0].Files[0].Text, "panic: （内容去掉了）\n\ngoroutine 1 [running]:\nmain.main()") || f.sent[0].Log == "" {
		t.Fatalf("sent %+v", f.sent)
	}
	if hasLabel(tt, crashQuestion) || report.LoadChoice(h.a.crashChoiceFile) != report.On {
		t.Fatalf("the question stayed or the answer was not kept: %q", tt.Texts())
	}
	if pending := report.Pending(h.a.logDir, time.Now()); pending != nil {
		t.Fatalf("still pending %q", pending)
	}

	crash(t, h, "20261106-111111-crash.log")
	f.err = report.ErrOffline
	h.a.checkCrashes(report.LoadChoice(h.a.crashChoiceFile))
	tt.Frame()
	if hasLabel(tt, crashQuestion) || len(report.Pending(h.a.logDir, time.Now())) != 1 {
		t.Fatalf("offline: asked again or let go: %q", tt.Texts())
	}
	f.err = nil
	h.a.checkCrashes(report.LoadChoice(h.a.crashChoiceFile))
	if len(f.sent) != 2 || report.Pending(h.a.logDir, time.Now()) != nil {
		t.Fatalf("the next start did not send it: %d sent", len(f.sent))
	}
	crash(t, h, "20261106-121212-crash.log")
	f.err = report.ErrRejected
	h.a.checkCrashes(report.On)
	if report.Pending(h.a.logDir, time.Now()) != nil {
		t.Fatal("a report the relay refused comes back")
	}
}

// TestDontSendIsRememberedAndEscapeIsNot: Don't Send keeps off, and crashes
// after go unasked and unsent; Escape sends nothing and keeps no answer.
func TestDontSendIsRememberedAndEscapeIsNot(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	f := withReports(t, h)
	tt := h.main(t)
	h.a.checkCrashes(report.Ask)
	tt.Frame()
	mustClick(t, tt, "不发送")
	tt.Frame()
	if len(f.sent) != 0 || report.LoadChoice(h.a.crashChoiceFile) != report.Off || report.Pending(h.a.logDir, time.Now()) != nil {
		t.Fatalf("Don't Send: sent %d, choice %v", len(f.sent), report.LoadChoice(h.a.crashChoiceFile))
	}
	crash(t, h, "20261106-111111-crash.log")
	h.a.checkCrashes(report.LoadChoice(h.a.crashChoiceFile))
	tt.Frame()
	if hasLabel(tt, crashQuestion) || len(f.sent) != 0 || report.Pending(h.a.logDir, time.Now()) != nil {
		t.Fatalf("off: asked or sent: %q", tt.Texts())
	}

	report.SaveChoice(h.a.crashChoiceFile, report.Ask)
	crash(t, h, "20261106-121212-crash.log")
	h.a.checkCrashes(report.Ask)
	tt.Frame()
	mustLabel(t, tt, crashQuestion)
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if hasLabel(tt, crashQuestion) || len(f.sent) != 0 || report.LoadChoice(h.a.crashChoiceFile) != report.Ask || report.Pending(h.a.logDir, time.Now()) != nil {
		t.Fatalf("Escape: question %v, sent %d, choice %v", hasLabel(tt, crashQuestion), len(f.sent), report.LoadChoice(h.a.crashChoiceFile))
	}
}

// TestTheCrashQuestionShowsBeforePairing: a crash before Heya was paired
// tells most; the question shows over the pairing page.
func TestTheCrashQuestionShowsBeforePairing(t *testing.T) {
	h := newTestApp(t, &testAPI{}, false)
	f := withReports(t, h)
	tt := h.main(t)
	h.a.checkCrashes(report.Ask)
	tt.Frame()
	mustLabel(t, tt, crashQuestion)
	clickDialogSend(t, tt)
	tt.Frame()
	if len(f.sent) != 1 {
		t.Fatalf("sent %d", len(f.sent))
	}
}

// TestFeedbackGoesWithWhatTheUserChose: Send waits for words; diagnostics,
// on unless unticked, add the log's end; a refusal says why and keeps the
// words; once sent, the words go and thanks show.
func TestFeedbackGoesWithWhatTheUserChose(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	f := withReports(t, h)
	h.a.showFeedback()
	if !h.a.checkup.FeedbackFocus() {
		t.Fatal("opening feedback did not ask for the caret")
	}
	tt := h.settings(t)
	tt.Frame()
	mustLabel(t, tt, "反馈")
	scrollTo(tt, "发送")
	tt.Frame()
	mustClick(t, tt, "发送")
	tt.Frame()
	if len(f.sent) != 0 {
		t.Fatal("empty feedback went")
	}
	h.a.checkup.SetFeedbackDraft("配对页一直转圈。微信 jane")
	tt.Frame()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		for _, dark := range []bool{false, true} {
			tt.SetDark(dark)
			tt.Frame()
			saveShot(t, tt, filepath.Join(dir, "feedback"+map[bool]string{false: "-light", true: "-dark"}[dark]+".png"))
		}
		tt.SetDark(false)
		tt.Frame()
	}
	f.err = report.ErrTooMany
	scrollTo(tt, "发送")
	tt.Frame()
	mustClick(t, tt, "发送")
	tt.Frame()
	mustLabel(t, tt, "这会儿发得太多了，过一会儿再试。")
	if h.a.checkup.FeedbackDraft() != "配对页一直转圈。微信 jane" {
		t.Fatalf("the words went: %q", h.a.checkup.FeedbackDraft())
	}
	f.err = nil
	scrollTo(tt, "发送")
	tt.Frame()
	mustClick(t, tt, "发送")
	tt.Frame()
	if len(f.sent) != 1 || f.sent[0].Kind != "feedback" || f.sent[0].Message != "配对页一直转圈。微信 jane" || f.sent[0].Log == "" {
		t.Fatalf("sent %+v", f.sent)
	}
	mustLabel(t, tt, "已发送 ✓")
	if h.a.checkup.FeedbackDraft() != "" {
		t.Fatalf("the words stayed: %q", h.a.checkup.FeedbackDraft())
	}
	// The button says 已发送 for two seconds, then goes back to 发送.
	h.a.checkup.ResetFeedbackSent()
	h.a.checkup.SetFeedbackDraft(strings.Repeat("长", report.MaxMessage/3+1))
	tt.Frame()
	scrollTo(tt, "发送")
	tt.Frame()
	h.a.checkup.SendFeedback()
	tt.Frame()
	scrollTo(tt, "写得太长了（最多大约一万字），删短一点再发。")
	tt.Frame()
	mustLabel(t, tt, "写得太长了（最多大约一万字），删短一点再发。")
	if len(f.sent) != 1 || len(h.a.checkup.FeedbackDraft()) <= report.MaxMessage {
		t.Fatalf("long words went or were cut: %d sent", len(f.sent))
	}
	h.a.checkup.ResetFeedbackSent()
	h.a.checkup.SetFeedbackDraft("")
	tt.Frame()
	h.a.checkup.SetFeedbackDraft("想要深色主题")
	mustClick(t, tt, "附上体检结果")
	tt.Frame()
	h.a.checkup.ClearDiagnostics()
	scrollTo(tt, "发送")
	tt.Frame()
	mustClick(t, tt, "发送")
	tt.Frame()
	if len(f.sent) != 2 || f.sent[1].Message != "想要深色主题" || f.sent[1].Log != "" {
		t.Fatalf("without diagnostics: %+v", f.sent[1])
	}
	if h.a.checkup.FeedbackOpen() {
		t.Fatal("the old dialog is still open")
	}
}

// TestReportsAreHeyaForFriendsOnly: the owner's build has Help with 体检… only,
// its own 体检 tab and no Feedback tab or question; a friend's has them, and
// the tab's switch keeps the answer.
func TestReportsAreHeyaForFriendsOnly(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	for _, item := range h.a.menuItems(false) {
		if item.Role == mygo.RoleHelp && (len(item.Submenu) != 1 || item.Submenu[0].Label != locales.MenuDoctor()) {
			t.Fatalf("the owner's Help is %v, want 体检… alone", item.Submenu)
		}
	}
	if tabs := h.a.settingsTabList(h.a.state.Snapshot()); !slices.Contains(tabs, tabFeedback) || slices.Contains(tabs, "doctor") {
		t.Fatalf("the owner's settings are %v, want 体检 and no 反馈", tabs)
	}
	h.a.crashOffer, h.a.crashOfferOpen = []string{"x"}, true
	h.a.checkup.PreviewFeedback("")
	tt := h.settings(t)
	h.a.settingsTab = tabFeedback
	h.a.selectSettings()
	tt.Frame()
	if hasLabel(tt, crashQuestion) || hasLabel(tt, "反馈") || hasLabel(tt, "遇到了什么问题，或者想要什么？") {
		t.Fatalf("the owner's build shows reports: %q", tt.Texts())
	}
	h.a.crashOffer, h.a.crashOfferOpen = nil, false
	h.a.checkup.FocusFeedback()

	withReports(t, h)
	items := h.a.menuItems(true)
	help := items[len(items)-1]
	if help.Role != mygo.RoleHelp || len(help.Submenu) != 2 || help.Submenu[0].Label != "体检…" || help.Submenu[0].Click == nil ||
		help.Submenu[1].Label != "发送反馈…" || help.Submenu[1].Click == nil {
		t.Fatalf("Help: %+v", help)
	}
	tt.Frame()
	mustLabel(t, tt, "反馈")
	mustClick(t, tt, "反馈")
	tt.Frame()
	if !tt.HasText("还没选过：下次崩溃时会问你。") {
		t.Fatalf("the tab: %q", tt.Texts())
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "settings-feedback.png"))
	}
	mustClick(t, tt, "发送崩溃报告")
	tt.Frame()
	if report.LoadChoice(h.a.crashChoiceFile) != report.On || tt.HasText("还没选过") {
		t.Fatalf("the switch did not keep on: %v", report.LoadChoice(h.a.crashChoiceFile))
	}
	mustClick(t, tt, "发送崩溃报告")
	tt.Frame()
	if report.LoadChoice(h.a.crashChoiceFile) != report.Off {
		t.Fatal("the switch did not keep off")
	}
	if !tt.HasText("反馈") || !tt.HasText("附上体检结果") {
		t.Fatalf("the friend's page has no feedback box: %q", tt.Texts())
	}
}

// clickDialogSend clicks the dialog's 发送. The composer under the dialog has
// a 发送 of its own, drawn first, so the name alone finds that covered one:
// this goes by place, the button right of the dialog's 不发送 or 取消.
func clickDialogSend(t *testing.T, tt *ui.Tester) {
	t.Helper()
	for _, other := range []string{"不发送", "取消"} {
		if r, ok := tt.Find(other); ok {
			// Find gives the other button's words: past its padding, the gap and 发送's padding.
			tt.ClickAt(r.X+r.W+44, r.Y+r.H/2)
			return
		}
	}
	t.Fatalf("没有带「发送」的弹层：%q", tt.Texts())
}
