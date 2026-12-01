package main

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// TestQuestionDialog: a question shows in Heya's own dialog, its action
// answers yes, Cancel and Escape no, and a second one asked while it is open
// is no without replacing it. With HEYA_SHOT set it saves every theme.
func TestQuestionDialog(t *testing.T) {
	defer func() { kit.SetActiveTheme(0) }()
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.main(t)
	var answers []bool
	ask := func(yes string) {
		h.a.showQuestion(kit.Question{Danger: true, Title: "删除项目档案", Message: "删除「~/code/rereel」的档案？",
			Detail: "删掉后 Heya 就查不到它了，要恢复得重新记。", Yes: yes, Answer: func(yes bool) { answers = append(answers, yes) }})
		tt.Frame()
	}
	ask("删除")
	mustLabel(t, tt, "删除「~/code/rereel」的档案？")
	mustLabel(t, tt, "删掉后 Heya 就查不到它了，要恢复得重新记。")
	mustLabel(t, tt, "取消")
	ask("Close")
	if !reflect.DeepEqual(answers, []bool{false}) || !hasLabel(tt, "删除") {
		t.Fatalf("a second question replaced the open one: %v %q", answers, tt.Texts())
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		for i, theme := range kit.Themes {
			kit.SetActiveTheme(i)
			for _, dark := range []bool{false, true} {
				tt.SetDark(dark)
				tt.Frame()
				saveShot(t, tt, filepath.Join(dir, "dialog-"+theme.Key+map[bool]string{false: "-light", true: "-dark"}[dark]+".png"))
			}
		}
		kit.SetActiveTheme(0)
		tt.SetDark(false)
		tt.Frame()
	}
	mustClick(t, tt, "删除")
	tt.Frame()
	if !reflect.DeepEqual(answers, []bool{false, true}) || h.a.asking != nil || hasLabel(tt, "取消") {
		t.Fatalf("the action did not answer yes and close: %v %q", answers, tt.Texts())
	}
	ask("删除")
	mustClick(t, tt, "取消")
	tt.Frame()
	ask("Close")
	mustLabel(t, tt, "取消")
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if !reflect.DeepEqual(answers, []bool{false, true, false, false}) || h.a.asking != nil {
		t.Fatalf("Cancel or Escape did not answer no: %v", answers)
	}
}

// TestReturnAnswers: Return cancels a question, as the system alert did,
// and answers yes to one that asks it to, as closing a task does.
func TestReturnAnswers(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.main(t)
	var answers []bool
	for _, returnYes := range []bool{false, true} {
		h.a.showQuestion(kit.Question{Message: "Close this task?", Yes: "Close", ReturnYes: returnYes,
			Answer: func(yes bool) { answers = append(answers, yes) }})
		tt.Frame()
		tt.Frame()
		tt.Key(0, ui.KeyEnter)
		tt.Frame()
	}
	if !reflect.DeepEqual(answers, []bool{false, true}) || h.a.asking != nil {
		t.Fatalf("Return answered %v", answers)
	}
}

// TestCloseTaskAsksFirst: Close on a task asks in Heya's dialog (App.ask);
// no keeps the task, yes closes it.
func TestCloseTaskAsksFirst(t *testing.T) {
	task := heyaapi.Task{ID: 7, Title: "整理本周提交", Status: "running", CreatedAt: at(-30)}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "task loaded", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	var asked []string
	answer := false
	h.a.confirm = func(title, message, detail, yes string) bool { asked = append(asked, message+" "+yes); return answer }
	closeFromMenu := func() { // 关闭任务 is the ⋯'s last item
		mustClick(t, tt, "任务操作")
		tt.Frame()
		mustClick(t, tt, "关闭任务")
		tt.Frame()
	}
	closeFromMenu()
	answer = true
	closeFromMenu()
	api.mu.Lock()
	closed := append([]int64(nil), api.closedTasks...)
	api.mu.Unlock()
	if !reflect.DeepEqual(asked, []string{"关闭这个任务？ 关闭", "关闭这个任务？ 关闭"}) || !reflect.DeepEqual(closed, []int64{7}) {
		t.Fatalf("asked %q, closed %v", asked, closed)
	}
}

// TestDangerButtonIsReadable: the action's text on the danger color is at
// least 4.5:1 in every theme, light and dark.
func TestDangerButtonIsReadable(t *testing.T) {
	for _, theme := range kit.Themes {
		for _, p := range []kit.Palette{theme.Light, theme.Dark} {
			if r := contrast(p.OnAccent, p.Danger); r < 4.5 {
				t.Errorf("%s dark=%v: text on danger is %.2f", theme.Key, p.Dark, r)
			}
		}
	}
}

// TestQuestionOverSettings: Unpair asks over Settings; the question takes
// the clicks and Escape, and Settings stays open under it.
func TestQuestionOverSettings(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.settings(t)
	h.a.settingsTab = tabDevices
	h.a.selectSettings()
	tt.Frame()
	var answers []bool
	for range 2 {
		h.a.showQuestion(kit.Question{Danger: true, Title: "解除配对", Message: "解除这台 Mac 的配对？", Detail: "会删掉本机钥匙串里的凭据。以后可点重新连接。",
			Yes: "解除配对", Answer: func(yes bool) { answers = append(answers, yes) }})
		tt.Frame()
		if len(answers) == 0 {
			if dir := os.Getenv("HEYA_SHOT"); dir != "" {
				saveShot(t, tt, filepath.Join(dir, "dialog-over-settings.png"))
			}
			mustClick(t, tt, "取消")
		} else {
			tt.Key(0, ui.KeyEscape)
		}
		tt.Frame()
	}
	if !reflect.DeepEqual(answers, []bool{false, false}) || !h.a.settingsOpen || !hasLabel(tt, "设置") {
		t.Fatalf("answers %v, settings open %v", answers, h.a.settingsOpen)
	}
}

// TestQuestionDroppedWithThePage: a question open when heya revokes the Mac
// is answered no, since the pairing page draws no dialog.
func TestQuestionDroppedWithThePage(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.main(t)
	var answers []bool
	h.a.showQuestion(kit.Question{Danger: true, Title: "删除项目档案", Message: "删除？", Yes: "删除", Answer: func(yes bool) { answers = append(answers, yes) }})
	tt.Frame()
	_ = h.a.state.Unpair()
	tt.Frame()
	if !reflect.DeepEqual(answers, []bool{false}) || h.a.asking != nil {
		t.Fatalf("answers %v, still asking %v", answers, h.a.asking != nil)
	}
}

// TestQuestionFollowsTheWindowInFront: with Settings in its own window
//, a question shows over Settings while it is the window in front,
// and only there; once the main window comes to the front, over that.
func TestQuestionFollowsTheWindowInFront(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	main := h.main(t)
	h.a.settingsTab = tabDevices
	h.a.selectSettings()
	settings := h.settings(t)
	var answers []bool
	h.a.showQuestion(kit.Question{Danger: true, Title: "解除配对", Message: "解除这台 Mac 的配对？", Yes: "解除配对",
		Answer: func(yes bool) { answers = append(answers, yes) }})
	settings.Frame()
	main.Frame()
	if !hasLabel(settings, "取消") || hasLabel(main, "取消") {
		t.Fatalf("问题该只在设置窗口：设置 %q，主窗口 %q", settings.Texts(), main.Texts())
	}
	h.a.setSettingsFront(false)
	settings.Frame()
	main.Frame()
	if hasLabel(settings, "取消") || !hasLabel(main, "取消") {
		t.Fatalf("主窗口到前面后问题该挪过去：设置 %q，主窗口 %q", settings.Texts(), main.Texts())
	}
	mustClick(t, main, "取消")
	if !reflect.DeepEqual(answers, []bool{false}) {
		t.Fatalf("answers %v", answers)
	}
}

// TestEscapeShutsSettings: Escape shuts the Settings window; with a
// question open over it, Escape answers that and Settings stays.
func TestEscapeShutsSettings(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	h.a.settingsTab = tabDevices
	h.a.selectSettings()
	tt := h.settings(t)
	var answers []bool
	h.a.showQuestion(kit.Question{Danger: true, Title: "解除配对", Message: "解除这台 Mac 的配对？", Yes: "解除配对",
		Answer: func(yes bool) { answers = append(answers, yes) }})
	tt.Frame()
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if !reflect.DeepEqual(answers, []bool{false}) || !h.a.settingsOpen {
		t.Fatalf("Esc 该先关问题框、设置留着：answers %v open %v", answers, h.a.settingsOpen)
	}
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if h.a.settingsOpen {
		t.Fatal("Esc 没关掉设置窗口")
	}
}

//: ⌘⇧W on an open task's page is the Close button, asking the same
// question first, also while typing in the box.
func TestCloseTaskShortcut(t *testing.T) {
	task := heyaapi.Task{ID: 7, Title: "整理本周提交", Status: "running", CreatedAt: at(-30)}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "task loaded", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	asked := make(chan string, 2)
	h.a.confirm = func(_, message, _, yes string) bool { asked <- message + " " + yes; return true }
	focusBox(t, tt) // typing in the box does not take the key
	tt.Key(ui.Cmd|ui.Shift, ui.KeyW)
	select {
	case got := <-asked:
		if got != "关闭这个任务？ 关闭" {
			t.Fatalf("asked %q", got)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("⌘⇧W did not ask to close the task")
	}
	deadline := time.Now().Add(3 * time.Second)
	for {
		api.mu.Lock()
		closed := append([]int64(nil), api.closedTasks...)
		api.mu.Unlock()
		if reflect.DeepEqual(closed, []int64{7}) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("closed %v", closed)
		}
		time.Sleep(20 * time.Millisecond)
	}
}
