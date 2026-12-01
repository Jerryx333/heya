package main

import (
	_ "embed"
	"errors"
	"fmt"
	"log"
	"os/exec"
	"strconv"
	"strings"

	"github.com/egoist/mygo"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// notificationPrefix marks the notifications this App shows, so a click
// finds the card again.
const notificationPrefix = "heya-card:"

// createTray puts Heya in the menu bar: the icon, the count of things
// waiting, and the three things the menu does.
func (a *App) createTray() {
	tray, err := mygo.NewTray(mygo.TrayOptions{
		Icon:           trayIconPNG(),
		IconIsTemplate: true,
		ToolTip:        "Heya",
		Menu:           a.trayMenu(),
	})
	if err != nil {
		log.Println("tray:", err)
		return
	}
	a.mu.Lock()
	a.tray = tray
	a.mu.Unlock()
	a.updateTray()
}

// trayMenu is what the icon's menu does, said in the language shown; relabel
// makes it again when that changes.
func (a *App) trayMenu() *mygo.Menu {
	return mygo.NewMenu([]*mygo.MenuItem{
		{Label: locales.MenuOpenHeya(), Click: func(*mygo.MenuItem, *mygo.Window) { a.openMain() }},
		{Label: locales.MenuNewTask(), Click: func(*mygo.MenuItem, *mygo.Window) { a.openNewTask() }},
		{Label: locales.MenuNextNeeds(), Click: func(*mygo.MenuItem, *mygo.Window) { a.openNextNeeds() }},
		{Label: locales.MenuHighlights(), Click: func(*mygo.MenuItem, *mygo.Window) { a.openHighlights() }},
		mygo.Separator(),
		{Label: locales.TraySendTestNotification(), Click: func(*mygo.MenuItem, *mygo.Window) { a.sendTestNotification() }},
		mygo.Separator(),
		{Label: locales.TrayQuit(), Click: func(*mygo.MenuItem, *mygo.Window) { mygo.App.Quit() }},
	})
}

// relabel says again, in the language now shown, what was set once: the
// menu bar, the tray's menu and the titles of the windows that have one.
// The views are built anew each frame and need nothing. On the main thread
// (mygo.App.OnLocaleChanged).
func (a *App) relabel() {
	mygo.App.SetMenu(a.appMenu(a.updates))
	a.mu.Lock()
	tray, settings, guide := a.tray, a.settingsWin, a.guideWin
	a.mu.Unlock()
	if tray != nil {
		tray.SetMenu(a.trayMenu())
	}
	if settings != nil {
		settings.SetTitle(locales.SettingsWindowTitle())
	}
	if guide != nil {
		guide.SetTitle(locales.PermissionsGuideTitle())
	}
	a.invalidateWindows()
}

// updateTray shows the number of things waiting, and nothing at zero.
func (a *App) updateTray() {
	a.mu.Lock()
	tray := a.tray
	a.mu.Unlock()
	if tray == nil {
		return
	}
	// Needs you includes UI-owned retention; read it on the UI thread.
	a.uiUpdate(func() {
		title := a.needsTrayTitle(a.state.Snapshot())
		if a.signedOut.Load() {
			title = "" // signed out: nothing behind the sign-in page shows
		}
		a.mu.Lock()
		changed := a.trayTitle != title
		a.trayTitle = title
		a.mu.Unlock()
		if changed {
			tray.SetTitle(title)
		}
	})
}

// notify shows a desktop notification for a card that just appeared, when
// the App is not in front. macOS only shows notifications of a packaged
// app, which NotificationsSupported reports.
func (a *App) notify(notice appstate.Notice) {
	if !a.desktop || !mygo.NotificationsSupported() || mygo.App.IsActive() || a.signedOut.Load() {
		return
	}
	go playTaskSound(false)
	a.notificationResult("card", mygo.NewNotification(cardNotificationOptions(notice)).Show())
}

// cardNotificationOptions is a new card's notification. Like every other one but the menu's test, it is
// silent: Heya's only sounds are the task chime, which a card that waits on the owner also plays (// 「heya 经常会发出除了任务声音以外的声音」).
func cardNotificationOptions(notice appstate.Notice) mygo.NotificationOptions {
	title, body := notificationText(notice.Card)
	return mygo.NotificationOptions{ID: notificationPrefix + notice.Card.Key(), Title: title, Body: body,
		Group: "heya-cards", Silent: true}
}

// sessionNotificationPrefix marks a session's "done" notification:
// heya-session:<id>:<since>, one per turn.
const sessionNotificationPrefix = "heya-session:"

func notifiedSession(id string) (string, bool) {
	rest, ok := strings.CutPrefix(id, sessionNotificationPrefix)
	if !ok {
		return "", false
	}
	if i := strings.LastIndexByte(rest, ':'); i > 0 {
		return rest[:i], true
	}
	return "", false
}

// notifyDone tells the owner a session finished a turn (// 「完成后通知，然后点击可以进入对应的会话」), unless Heya is in front with
// that very session open. It names the directory and the session's title
// (the owner's own words), never the reply.
func (a *App) notifyDone(session heyaapi.OwnerSession) {
	if !a.desktop || !mygo.NotificationsSupported() || a.signedOut.Load() {
		return
	}
	// What is open is the view's to read, on its thread.
	a.uiUpdate(func() {
		if mygo.App.IsActive() && a.sel == sessionSel(session.ID) {
			return
		}
		a.notificationResult("session done", mygo.NewNotification(doneNotificationOptions(session)).Show())
	})
}

// doneNotificationOptions is a finished turn's notification, silent: nothing waits on the owner.
func doneNotificationOptions(session heyaapi.OwnerSession) mygo.NotificationOptions {
	title, body := doneNotificationText(session)
	return mygo.NotificationOptions{ID: fmt.Sprintf("%s%s:%d", sessionNotificationPrefix, session.ID, session.Since),
		Title: title, Body: body, Group: "heya-sessions", Silent: true}
}

const alertNotificationPrefix = "heya-alert:"
const chatNotificationPrefix = "heya-chat:"
const taskNotificationPrefix = "heya-task:"

func notifiedTask(id string) (int64, bool) {
	rest, ok := strings.CutPrefix(id, taskNotificationPrefix)
	if !ok {
		return 0, false
	}
	part, _, _ := strings.Cut(rest, ":")
	n, err := strconv.ParseInt(part, 10, 64)
	return n, err == nil && n > 0
}

func notificationVisible(active bool, selected, target string) bool {
	return !active || selected != target
}

func chatNotificationOptions(id int64) mygo.NotificationOptions {
	return mygo.NotificationOptions{ID: fmt.Sprintf("%s%d", chatNotificationPrefix, id), Title: locales.TrayReply(), Body: locales.TrayOpen(), Group: "heya-chat", Silent: true}
}

func (a *App) notifyChat(event heyaapi.Event) {
	a.notifyPage(selChat, "chat reply", chatNotificationOptions(event.ID))
}

func (a *App) notifyAlert(event heyaapi.Event) {
	title, body, _ := strings.Cut(event.Text, "\n")
	target, id := alertNotificationTarget(event)
	a.notifyPage(target, "alert", mygo.NotificationOptions{
		ID: id, Title: title, Body: strings.TrimSpace(body), Group: "heya-alerts", Silent: true,
	})
}

func alertNotificationTarget(event heyaapi.Event) (string, string) {
	if event.Task > 0 {
		return taskSel(event.Task), fmt.Sprintf("%s%d:alert:%d", taskNotificationPrefix, event.Task, event.ID)
	}
	return selHighlights, fmt.Sprintf("%s%d", alertNotificationPrefix, event.ID)
}

func (a *App) notifyClaude(alert heyaapi.Alert) {
	a.notifyPage(selHighlights, "alert", mygo.NotificationOptions{
		ID:    fmt.Sprintf("%s%s:%d", alertNotificationPrefix, alert.Key, alert.Since),
		Title: alert.Title, Body: alert.Fix, Group: "heya-alerts", Silent: true,
	})
}

func taskNotificationText(task heyaapi.Task) (string, string) {
	if task.Locked != nil {
		if taskChimes(task) {
			return locales.TrayTaskNeedsYou(int(task.ID)), locales.TrayOpen()
		}
		return locales.TrayTaskReport(int(task.ID)), locales.TrayOpen()
	}
	if task.Activity != nil && strings.TrimSpace(task.Activity.Why) != "" {
		return truncateNotificationTitle(task.Title), task.Activity.Why
	}
	title := locales.TrayTaskReport(int(task.ID))
	if task.DisplayState == "error" {
		title = locales.TrayTaskError(int(task.ID))
	}
	return title, truncateNotificationTitle(task.Title)
}

func truncateNotificationTitle(title string) string {
	if len([]rune(title)) <= 60 {
		return title
	}
	return truncateRunes(title, 59)
}

// notifyTask chimes only for a report the owner has to act on: one that asks, or a turn that errored (// 「不需要我处理的时候不要出声」, which narrows 「mac 任务做完给个声音通知」);
// a report only to read shows its notification without a sound. The notification itself is always silent,
// so the chime is not heard twice nor hangs on the system's sound setting.
func (a *App) notifyTask(task heyaapi.Task) {
	if a.desktop && taskChimes(task) && a.state.FirstChime(task.ID) {
		go playTaskSound(task.DisplayState == "error" || task.ColumnReason == "error")
	}
	title, body := taskNotificationText(task)
	a.notifyPage(taskSel(task.ID), "task "+task.DisplayState, mygo.NotificationOptions{
		ID:    fmt.Sprintf("%s%d:%s:%s", taskNotificationPrefix, task.ID, task.DisplayState, task.LatestReport),
		Title: title, Body: body, Group: "heya-tasks", Silent: true})
}

// taskChimes is whether a task's report is one for Needs you.
func taskChimes(task heyaapi.Task) bool {
	if task.Column != "" {
		return task.Column == "you" // only 等你 rings
	}
	return task.Decide || task.DisplayState == "error"
}

// taskSoundFile is the system sound for a task report: Glass when done, Basso when it errored.
func taskSoundFile(failed bool) string {
	if failed {
		return "/System/Library/Sounds/Basso.aiff"
	}
	return "/System/Library/Sounds/Glass.aiff"
}

// playTaskSound plays it through afplay, which ships with macOS; tests swap it.
var playTaskSound = func(failed bool) {
	_ = exec.Command("/usr/bin/afplay", taskSoundFile(failed)).Run()
}

func (a *App) notifyPage(target, kind string, options mygo.NotificationOptions) {
	if !a.desktop || !mygo.NotificationsSupported() || a.signedOut.Load() {
		return
	}
	a.uiUpdate(func() {
		if !notificationVisible(mygo.App.IsActive(), a.sel, target) {
			return
		}
		a.notificationResult(kind, mygo.NewNotification(options).Show())
	})
}

// testNotificationPrefix marks the menu's test notification; a click on it
// opens Heya.
const testNotificationPrefix = "heya-test:"

func testNotificationOptions(id int64) mygo.NotificationOptions {
	return mygo.NotificationOptions{ID: fmt.Sprintf("%s%d", testNotificationPrefix, id),
		Title: locales.TrayTest(), Body: locales.TrayTestBody(), Group: "heya-test"}
}

// sendTestNotification is the menu's "Send Test Notification": one shown at
// once, in front or not, so the owner can check notifications without
// waiting for heya. Off the main thread: the first one waits for the
// owner's answer to the permission prompt.
func (a *App) sendTestNotification() {
	if !a.desktop || !mygo.NotificationsSupported() {
		a.log.Warn("notification unsupported", "kind", "test")
		return
	}
	options := testNotificationOptions(a.now().UnixNano())
	go func() { a.notificationResult("test", mygo.NewNotification(options).Show()) }()
}

// notificationResult logs every notification shown or not, by its kind
// only, so heya.log tells whether one reached the system.
func (a *App) notificationResult(kind string, err error) {
	// Settings → Permissions shows how the last one went; any other
	// failure says nothing about the permission.
	state := ""
	switch {
	case err == nil:
		state = "granted"
	case errors.Is(err, mygo.ErrNotificationsDenied):
		state = "denied"
	}
	if state != "" {
		a.mu.Lock()
		changed := a.notifyState != state
		a.notifyState = state
		a.mu.Unlock()
		if changed {
			a.invalidateWindows()
		}
	}
	if err == nil {
		a.log.Info("notification shown", "kind", kind)
		return
	}
	a.notificationError(kind, err)
}

func (a *App) notificationError(kind string, err error) {
	// Keep notification text out of the log. mygo returns the platform error.
	message := "notification failed"
	if errors.Is(err, mygo.ErrNotificationsDenied) {
		message = "系统没给通知权限" // l10n:content 日志，不是界面文字
	}
	a.log.Error(message, "kind", kind, "err", err)
}

func doneNotificationText(session heyaapi.OwnerSession) (string, string) {
	title := locales.TrayDone(agentName(session.Agent))
	if session.Repo != "" {
		title = locales.TrayDoneRepo(agentName(session.Agent), session.Repo)
	}
	body := locales.TrayResult()
	if words := strings.TrimSpace(session.Title); words != "" {
		body = truncateRunes(words, 60)
	}
	return title, body
}

// notificationText is a title and one short line. It never carries the
// command or the question's whole text.
func notificationText(card appstate.Card) (string, string) {
	if card.Target == "approval" {
		body := locales.TrayApprovalBody()
		if card.Approval != nil {
			if label := strings.TrimSpace(card.Approval.Label); label != "" {
				body = truncateRunes(label, 60)
			} else if summary := strings.TrimSpace(card.Approval.Summary); summary != "" {
				body = truncateRunes(summary, 60)
			}
		}
		return locales.TrayApproval(), body
	}
	if card.Question != nil && card.Question.Kind == "plan" {
		return locales.TrayPlan(), locales.TrayPlanBody()
	}
	body := locales.TrayQuestionBody()
	if card.Question != nil {
		if header := strings.TrimSpace(card.Question.Item.Header); header != "" {
			body = truncateRunes(header, 60)
		} else if question := strings.TrimSpace(card.Question.Item.Question); question != "" {
			body = truncateRunes(question, 60)
		}
	}
	return locales.TrayQuestion(), body
}

func truncateRunes(text string, limit int) string {
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit]) + "…"
}

// trayIconPNG is や, black on transparent, so macOS tints it for the
// menu bar, which shows it 18 points tall.
func trayIconPNG() []byte { return trayPNG }

//go:embed resources/tray.png
var trayPNG []byte

// notifyCircle also delivers while English is open: that is when peers are present.
func (a *App) notifyCircle(title, body string) {
	if !a.desktop || !mygo.NotificationsSupported() || a.signedOut.Load() {
		return
	}
	go func() {
		a.notificationResult("circle", mygo.NewNotification(circleNotificationOptions(a.now().UnixNano(), title, body)).Show())
	}()
}

// circleNotificationOptions is a peer's notification, silent.
func circleNotificationOptions(id int64, title, body string) mygo.NotificationOptions {
	return mygo.NotificationOptions{ID: fmt.Sprintf("circle:%d", id), Title: title, Body: body, Group: "circle", Silent: true}
}
