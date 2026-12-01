package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
	"strings"
	"testing"

	"github.com/egoist/mygo"
)

func TestNotificationPagesAndPrivacy(t *testing.T) {
	chat := chatNotificationOptions(12)
	if chat.Title != "Heya 回复了" || chat.Body != "点开看看" || chat.ID != "heya-chat:12" || chat.Group != "heya-chat" {
		t.Fatalf("chat: %+v", chat)
	}
	for _, target := range []string{selChat, taskSel(3)} {
		if notificationVisible(true, target, target) {
			t.Fatal("open page notified")
		}
		if !notificationVisible(false, target, target) || !notificationVisible(true, selNew, target) {
			t.Fatal("hidden page suppressed")
		}
	}
	task := heyaapi.Task{ID: 3, Title: strings.Repeat("字", 80), LatestReport: "PRIVATE REPORT", DisplayState: "done"}
	title, body := taskNotificationText(task)
	if title != "任务 #3 有回报" || len([]rune(body)) > 60 || strings.Contains(body, "PRIVATE") {
		t.Fatalf("text: %q %q", title, body)
	}
	task.DisplayState = "error"
	if title, _ := taskNotificationText(task); title != "任务 #3 出错了" {
		t.Fatal(title)
	}
	task.Title = "上线验收"
	task.Activity = &heyaapi.TaskActivity{Why: "子任务 #9 等你登录"}
	if title, body := taskNotificationText(task); title != task.Title || body != task.Activity.Why {
		t.Fatalf("needs you: %q %q", title, body)
	}
	task.Locked = &heyaapi.TaskLock{}
	task.Column = "you"
	if title, body := taskNotificationText(task); title != "任务 #3 需要你处理" || body != "点开看看" {
		t.Fatalf("locked task notification: %q %q", title, body)
	}
	id, ok := notifiedTask("heya-task:3:done:report")
	if !ok || id != 3 {
		t.Fatal("task target")
	}
	if _, ok := notifiedTask("heya-chat:3"); ok {
		t.Fatal("chat parsed as task")
	}
}

func TestChatAndTaskNotificationOpensPage(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Frame()
	h.a.notificationClicked("heya-chat:12")
	tt.Frame()
	if h.a.sel != selChat {
		t.Fatalf("chat: %q", h.a.sel)
	}
	// Same navigation used after a real desktop click; the headless app has no desktop.
	h.a.state.RefreshTasks(context.Background())
	h.a.notificationClicked("heya-task:3:done:report")
	tt.Frame()
	if h.a.sel != taskSel(3) {
		t.Fatalf("task: %q", h.a.sel)
	}
}

func TestNotificationFailureLoggedWithCategoryAndPermission(t *testing.T) {
	var output bytes.Buffer
	a := &App{log: slog.New(slog.NewTextHandler(&output, nil))}
	a.notificationError("chat reply", fmt.Errorf("show: %w", mygo.ErrNotificationsDenied))
	if !strings.Contains(output.String(), "系统没给通知权限") || !strings.Contains(output.String(), "chat reply") {
		t.Fatal(output.String())
	}
	output.Reset()
	a.notificationError("task error", errors.New("delivery failed"))
	if !strings.Contains(output.String(), "task error") || !strings.Contains(output.String(), "delivery failed") {
		t.Fatal(output.String())
	}
}

func TestTestNotificationAndShownLogged(t *testing.T) {
	note := testNotificationOptions(42)
	if note.ID != "heya-test:42" || note.Title != "Heya 测试通知" || note.Body == "" || note.Group != "heya-test" {
		t.Fatalf("test notification: %+v", note)
	}
	var output bytes.Buffer
	a := &App{log: slog.New(slog.NewTextHandler(&output, nil))}
	a.notificationResult("test", nil)
	if !strings.Contains(output.String(), "notification shown") || !strings.Contains(output.String(), "kind=test") ||
		strings.Contains(output.String(), note.Title) {
		t.Fatal(output.String())
	}
	output.Reset()
	a.notificationResult("card", fmt.Errorf("show: %w", mygo.ErrNotificationsDenied))
	if !strings.Contains(output.String(), "系统没给通知权限") {
		t.Fatal(output.String())
	}
	// Headless: no desktop, so the menu item logs and shows nothing.
	output.Reset()
	a.sendTestNotification()
	if !strings.Contains(output.String(), "notification unsupported") {
		t.Fatal(output.String())
	}
}

func TestTaskSoundFilesExist(t *testing.T) {
	for _, failed := range []bool{false, true} {
		if _, err := os.Stat(taskSoundFile(failed)); err != nil {
			t.Fatal(err)
		}
	}
	if taskSoundFile(false) == taskSoundFile(true) {
		t.Fatal("done and error share a sound")
	}
}

// Every notification but the menu's test is silent: the task chime is Heya's only sound.
func TestNotificationsAreSilent(t *testing.T) {
	for name, options := range map[string]mygo.NotificationOptions{
		"card":   cardNotificationOptions(appstate.Card{}, cardNoticeOwner{}),
		"done":   doneNotificationOptions(heyaapi.OwnerSession{ID: "s"}),
		"chat":   chatNotificationOptions(1),
		"circle": circleNotificationOptions(1, "t", "b"),
	} {
		if !options.Silent {
			t.Errorf("%s notification has a sound", name)
		}
	}
	if testNotificationOptions(1).Silent {
		t.Error("test notification silent")
	}
}

func TestLinkedAlertNotificationOpensTask(t *testing.T) {
	target, id := alertNotificationTarget(heyaapi.Event{ID: 17, Task: 42})
	task, ok := notifiedTask(id)
	if target != taskSel(42) || !ok || task != 42 {
		t.Fatalf("告警应打开任务 #42：%q %q", target, id)
	}
	title, body := taskNotificationText(heyaapi.Task{ID: 42, Title: "敏感标题", Locked: &heyaapi.TaskLock{},
		Activity: &heyaapi.TaskActivity{Why: "敏感说明"}})
	if title != locales.TrayTaskReport(42) || body != locales.TrayOpen() {
		t.Fatalf("锁定任务通知应只显示通用文案：%q %q", title, body)
	}
}
