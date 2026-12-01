package main

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"log"
	"os/exec"
	"strconv"
	"strings"
	"time"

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
		{Label: locales.MenuNewTask(), Click: a.trialMenuAction(a.openNewTask)},
		{Label: locales.MenuNextNeeds(), Click: a.trialMenuAction(a.openNextNeeds)},
		{Label: locales.MenuHighlights(), Click: a.trialMenuAction(a.openHighlights)},
		mygo.Separator(),
		{Label: locales.TraySendTestNotification(), Click: a.trialMenuAction(a.sendTestNotification)},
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
		if a.signedOut.Load() || a.trialLocked.Load() {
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
	if !a.desktop || !mygo.NotificationsSupported() || mygo.App.IsActive() || (a.signedOut.Load() || a.trialLocked.Load()) {
		return
	}
	card := notice.Card
	owner := cardNotificationOwner(card, a.state.Snapshot().Tasks)
	// Pending and tasks refresh independently. A new child may not be in
	// ChildNeeds yet, so read its own task without opening the page.
	if owner.id > 0 && owner.name == "" && !owner.locked {
		ctx, cancel := context.WithTimeout(a.context(), 3*time.Second)
		detail, err := a.state.PeekTask(ctx, owner.id)
		cancel()
		if err == nil {
			owner.name = strings.TrimSpace(detail.Task.Title)
			owner.locked = detail.Task.Locked != nil
		}
	}
	if mygo.App.IsActive() || a.signedOut.Load() {
		return
	}
	go playTaskSound(false)
	a.sendNewCardNotification(card, owner, func(options mygo.NotificationOptions) {
		a.notificationResult("card", mygo.NewNotification(options).Show())
	})
}

func (a *App) sendNewCardNotification(card appstate.Card, owner cardNoticeOwner, show func(mygo.NotificationOptions)) {
	now := a.now()
	if card.CreatedAt > 0 && now.Sub(time.UnixMilli(card.CreatedAt)) >= cardReminderAge {
		a.cardReminderMu.Lock()
		a.cardReminders.markSent(card.Key(), now)
		err := a.cardReminders.flush()
		a.cardReminderMu.Unlock()
		if err != nil {
			a.log.Warn("could not save card reminders", "error", err)
		}
	}
	show(cardNotificationOptions(card, owner))
}

// cardNotificationOptions keeps the card's existing click target and sound policy.
func cardNotificationOptions(card appstate.Card, owner cardNoticeOwner) mygo.NotificationOptions {
	return mygo.NotificationOptions{ID: notificationPrefix + card.Key(), Title: owner.title(),
		Body: owner.detail(card, true), Group: "heya-cards", Silent: true}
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
	if !a.desktop || !mygo.NotificationsSupported() || (a.signedOut.Load() || a.trialLocked.Load()) {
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
	deliverTaskNotification(task, func(options mygo.NotificationOptions) {
		if a.desktop && taskChimes(task) && a.state.FirstChime(task.ID) {
			go playTaskSound(task.DisplayState == "error" || task.ColumnReason == "error")
		}
		a.notifyPage(taskSel(task.ID), "task "+task.DisplayState, options)
	})
}

func deliverTaskNotification(task heyaapi.Task, show func(mygo.NotificationOptions)) {
	if taskAttentionIsCard(task) {
		return
	}
	title, body := taskNotificationText(task)
	show(mygo.NotificationOptions{
		ID:    fmt.Sprintf("%s%d:%s:%s", taskNotificationPrefix, task.ID, task.DisplayState, task.LatestReport),
		Title: title, Body: body, Group: "heya-tasks", Silent: true})
}

// The server projects a question card as "decide" in Activity while its
// column still says "card". A real decision from another source stays a task notice.
func taskAttentionIsCard(task heyaapi.Task) bool {
	if task.Column != "you" {
		return false
	}
	if task.WaitReason != nil && (task.WaitReason.Kind == "auth" || task.WaitReason.Kind == "stuck") {
		return false
	}
	if task.Activity == nil || task.Activity.Reason == "" {
		return task.ColumnReason == "card"
	}
	switch task.Activity.Reason {
	case "card":
		return task.ColumnReason == "" || task.ColumnReason == "card"
	case "decide":
		if task.ColumnReason != "card" {
			return false
		}
		if who := task.Activity.Who; who != nil && who.ID != task.ID {
			for _, child := range task.ChildNeeds {
				if child.ID == who.ID {
					return child.Reason == "card"
				}
			}
		} else if task.Decide {
			return false
		}
		return true
	default:
		return false
	}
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
	if !a.desktop || !mygo.NotificationsSupported() || (a.signedOut.Load() || a.trialLocked.Load()) {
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

type cardNoticeOwner struct {
	id     int64
	name   string
	locked bool
}

func cardNotificationOwner(card appstate.Card, tasks []heyaapi.Task) cardNoticeOwner {
	id := cardTask(card)
	parent := id
	if card.Task != nil && *card.Task > 0 {
		parent = *card.Task
	}
	if card.Child != nil && *card.Child > 0 {
		id = *card.Child
	}
	if id == 0 {
		id = parent
	}
	owner := cardNoticeOwner{id: id}
	if id == 0 {
		return owner
	}
	for _, task := range tasks {
		if (task.ID == id || task.ID == parent) && task.Locked != nil {
			owner.locked = true
		}
		if task.ID == id {
			owner.name = strings.TrimSpace(task.Title)
		}
	}
	if id != parent && owner.name == "" {
		owner.name = strings.TrimSpace(childNeedTitle(tasks, parent, id))
	}
	return owner
}

func (owner cardNoticeOwner) title() string {
	if owner.id == 0 {
		return "Heya"
	}
	if owner.locked {
		return locales.TrayTaskNeedsYou(int(owner.id))
	}
	return truncateNotificationTitle(strings.TrimSpace(fmt.Sprintf("#%d %s", owner.id, owner.name)))
}

func (owner cardNoticeOwner) detail(card appstate.Card, newCard bool) string {
	// Locked tasks use generic text so their contents stay out of system notifications.
	if owner.locked {
		return locales.TrayOpen()
	}
	return cardNotificationDetail(card, newCard)
}

func cardNotificationDetail(card appstate.Card, newCard bool) string {
	if card.Target == "approval" {
		if card.Approval != nil {
			detail := strings.TrimSpace(card.Approval.Summary)
			if detail == "" {
				detail = strings.TrimSpace(card.Approval.Label)
			}
			if detail != "" {
				detail = truncateRunes(detail, 60)
				if newCard {
					return locales.TrayApprovalRequest(detail)
				}
				return detail
			}
		}
		return locales.TrayApprovalBody()
	}
	if card.Question != nil && card.Question.Kind == "plan" {
		return locales.TrayPlanBody()
	}
	if card.Question != nil {
		if header := strings.TrimSpace(card.Question.Item.Header); header != "" {
			return truncateRunes(header, 60)
		}
		if question := strings.TrimSpace(card.Question.Item.Question); question != "" {
			return truncateRunes(question, 60)
		}
	}
	return locales.TrayQuestionBody()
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
	if !a.desktop || !mygo.NotificationsSupported() || (a.signedOut.Load() || a.trialLocked.Load()) {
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
