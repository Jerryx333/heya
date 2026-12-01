package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

func TestNotificationTitlesSaysWhatsWaiting(t *testing.T) {
	parent, child := int64(1400), int64(1426)
	tasks := []heyaapi.Task{{ID: parent, Title: "上级任务", ChildNeeds: []heyaapi.TaskChild{
		{ID: child, Title: "上线时同步更新手机构建目录"},
	}}}
	for _, tc := range []struct {
		caseName       string
		task, child    *int64
		summary, label string
		title, body    string
	}{
		{"child", &parent, &child, "删掉旧的构建产物", "程序里删除文件", "#1426 上线时同步更新手机构建目录", "等你批：删掉旧的构建产物"},
		{"task", &parent, nil, "删掉旧的构建产物", "", "#1400 上级任务", "等你批：删掉旧的构建产物"},
		{"main", nil, nil, "删掉旧的构建产物", "", "Heya", "等你批：删掉旧的构建产物"},
		{"label", &parent, &child, " ", "程序里删除文件", "#1426 上线时同步更新手机构建目录", "等你批：程序里删除文件"},
		{"missing child", &parent, new(int64(1427)), "删掉旧的构建产物", "", "#1427", "等你批：删掉旧的构建产物"},
		{"default", nil, nil, "", "", "Heya", "点开看看要批什么"},
	} {
		t.Run(tc.caseName, func(t *testing.T) {
			item := approvalItem()
			item.Task, item.Child, item.Approval.Task = tc.task, tc.child, tc.task
			item.Approval.Summary, item.Approval.Label = tc.summary, tc.label
			card := appstate.Card{PendingItem: item}
			note := cardNotificationOptions(card, cardNotificationOwner(card, tasks))
			if note.Title != tc.title || note.Body != tc.body || strings.Contains(note.Body, "rm -rf") || !note.Silent {
				t.Fatalf("notification: %+v", note)
			}
		})
	}
	for _, tc := range []struct {
		item heyaapi.PendingItem
		body string
	}{{questionItem(false), "时间"}, {planItem(), "点开看看这个计划"}} {
		tc.item.Task, tc.item.Child = &parent, &child
		card := appstate.Card{PendingItem: tc.item}
		note := cardNotificationOptions(card, cardNotificationOwner(card, tasks))
		if note.Title != "#1426 上线时同步更新手机构建目录" || note.Body != tc.body || !note.Silent {
			t.Fatalf("question or plan notification: %+v", note)
		}
	}
}

func TestLockedCardNotificationsKeepGenericText(t *testing.T) {
	id := int64(1426)
	card := reminderApproval(testNow.Add(-cardReminderAge))
	card.Task = &id
	snapshot := reminderSnapshot(card)
	snapshot.Tasks = []heyaapi.Task{{ID: id, Title: "敏感任务标题", Locked: &heyaapi.TaskLock{}}}
	note := cardNotificationOptions(card, cardNotificationOwner(card, snapshot.Tasks))
	if note.Title != locales.TrayTaskNeedsYou(int(id)) || note.Body != "点开看看" {
		t.Fatalf("locked task card notification: %+v", note)
	}
	r := loadCardReminders("")
	if err := r.check(testNow.Add(-time.Second), -1, false, false, "", snapshot, nil, nil); err != nil {
		t.Fatal(err)
	}
	count := 0
	if err := r.check(testNow, -1, false, false, "", snapshot, func(_ string, n mygo.NotificationOptions) {
		count++
		if n.Title != note.Title || n.Body != "等了 30 分钟：点开看看" {
			t.Fatalf("locked task card reminder: %+v", n)
		}
	}, nil); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("got %d locked card reminders, want one", count)
	}
}

func TestCardDoesNotAlsoSendTaskNotification(t *testing.T) {
	card := appstate.Card{PendingItem: approvalItem()}
	var notes []mygo.NotificationOptions
	show := func(n mygo.NotificationOptions) { notes = append(notes, n) }
	show(cardNotificationOptions(card, cardNoticeOwner{id: 1426, name: "上线时同步更新手机构建目录"}))
	task := heyaapi.Task{ID: 1400, Column: "you", Activity: &heyaapi.TaskActivity{Reason: "card"}}
	deliverTaskNotification(task, show)
	task.Activity, task.ColumnReason = nil, "card"
	deliverTaskNotification(task, show)
	if len(notes) != 1 || notes[0].ID != notificationPrefix+card.Key() {
		t.Fatalf("expected one notification for the card, got %+v", notes)
	}
	for _, reason := range []string{"error", "decide", "do"} {
		task.ColumnReason = reason
		deliverTaskNotification(task, show)
	}
	deliverTaskNotification(heyaapi.Task{ID: 1401, Column: "done", LatestReport: "new"}, show)
	if len(notes) != 5 {
		t.Fatalf("expected separate task notices to still go through, got %+v", notes)
	}
}

func TestQuestionCardDoesNotAlsoSendProjectedDecision(t *testing.T) {
	parent, child := int64(1400), int64(1426)
	item := questionItem(false)
	item.Task, item.Child = &parent, &child
	card := appstate.Card{PendingItem: item}
	task := heyaapi.Task{ID: parent, Column: "you", ColumnReason: "card",
		Activity:   &heyaapi.TaskActivity{Reason: "decide", Who: &heyaapi.TaskActivityWho{ID: child}, ReportRef: "report:previous"},
		WaitReason: &heyaapi.WaitReason{Kind: "question"},
		ChildNeeds: []heyaapi.TaskChild{{ID: child, Reason: "card"}},
	}
	count := 0
	show := func(mygo.NotificationOptions) { count++ }
	show(cardNotificationOptions(card, cardNoticeOwner{id: child, name: "上线时同步更新手机构建目录"}))
	deliverTaskNotification(task, show)
	if count != 1 {
		t.Fatalf("question card sent %d notifications", count)
	}
	task.Activity.Who.ID = 1500
	task.ChildNeeds = append(task.ChildNeeds, heyaapi.TaskChild{ID: 1500, Reason: "decide"})
	deliverTaskNotification(task, show)
	if count != 2 {
		t.Fatalf("separate child decision was suppressed, got %d notifications", count)
	}
}

func reminderSnapshot(cards ...appstate.Card) appstate.Snapshot {
	return appstate.Snapshot{Pending: cards, PendingReady: true, Connection: appstate.Connected}
}

func reminderApproval(now time.Time) appstate.Card {
	item := approvalItem()
	item.CreatedAt, item.ExpiresAt = now.UnixMilli(), 0
	return appstate.Card{PendingItem: item}
}

func TestCardReminderDelayAndPersistence(t *testing.T) {
	card := reminderApproval(testNow)
	task := int64(1426)
	card.Task, card.Approval.Task = &task, &task
	snapshot := reminderSnapshot(card)
	snapshot.Tasks = []heyaapi.Task{{ID: task, Title: "上线时同步更新手机构建目录"}}
	file := filepath.Join(t.TempDir(), "reminders.json")
	r := loadCardReminders(file)
	var notes []mygo.NotificationOptions
	show := func(_ string, n mygo.NotificationOptions) { notes = append(notes, n) }
	check := func(after time.Duration) {
		t.Helper()
		if err := r.check(testNow.Add(after), -1, false, false, "", snapshot, show, nil); err != nil {
			t.Fatal(err)
		}
	}
	check(29 * time.Minute)
	if len(notes) != 0 {
		t.Fatal("reminded before 30 minutes")
	}
	check(30 * time.Minute)
	check(31 * time.Minute)
	r = loadCardReminders(file)
	check(32 * time.Minute)
	check(cardReminderRetention + time.Hour)
	if len(notes) != 1 {
		t.Fatalf("expected exactly one reminder across restart: %+v", notes)
	}
	note := notes[0]
	if note.ID != reminderNotificationPrefix+card.Key() || note.Title != "#1426 上线时同步更新手机构建目录" ||
		note.Body != "等了 30 分钟：删掉旧的构建产物" || !note.Silent {
		t.Fatalf("reminder: %+v", note)
	}
	snapshot = reminderSnapshot()
	check(cardReminderRetention + time.Hour)
	if len(loadCardReminders(file).sent) != 0 {
		t.Fatal("obsolete key was kept")
	}
}

func TestCardReminderSkipsClosedOrSelectedCards(t *testing.T) {
	created := testNow.Add(-cardReminderAge)
	selected := reminderApproval(created)
	approved, rejected, withdrawn, expired := reminderApproval(created), reminderApproval(created), reminderApproval(created), reminderApproval(created)
	approved.ID, approved.Status = "approved", "approved"
	rejected.ID, rejected.Status = "rejected", "rejected"
	withdrawn.ID, withdrawn.Status = "voided", "voided"
	expired.ID, expired.ExpiresAt = "expired", testNow.UnixMilli()
	answered := questionItem(false)
	answered.CreatedAt, answered.Answered = created.UnixMilli(), true
	snapshot := reminderSnapshot(selected, approved, rejected, withdrawn, expired, appstate.Card{PendingItem: answered})
	file := filepath.Join(t.TempDir(), "reminders.json")
	r := loadCardReminders(file)
	show := func(_ string, n mygo.NotificationOptions) { t.Fatalf("unexpected reminder: %+v", n) }
	if err := r.check(testNow, -1, false, true, selected.Key(), snapshot, show, nil); err != nil {
		t.Fatal(err)
	}
	r = loadCardReminders(file)
	if _, seen := r.sent[selected.Key()]; !seen || len(r.sent) != 1 {
		t.Fatalf("expected to record only the selected card: %v", r.sent)
	}
	if err := r.check(testNow.Add(time.Minute), -1, false, false, "", snapshot, show, nil); err != nil {
		t.Fatal(err)
	}
}

func TestQuestionCardReminderWhileAnotherCardIsSelected(t *testing.T) {
	item := questionItem(false)
	item.CreatedAt = testNow.Add(-cardReminderAge).UnixMilli()
	card := appstate.Card{PendingItem: item}
	r := loadCardReminders("")
	if err := r.check(testNow.Add(-time.Second), -1, false, true, "a:other", reminderSnapshot(card), nil, nil); err != nil {
		t.Fatal(err)
	}
	count := 0
	show := func(_ string, n mygo.NotificationOptions) {
		count++
		if n.Title != "Heya" || n.Body != "等了 30 分钟：时间" || !n.Silent {
			t.Fatalf("question reminder: %+v", n)
		}
	}
	if err := r.check(testNow, -1, false, true, "a:other", reminderSnapshot(card), show, nil); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("got %d question reminders, want one", count)
	}
}

func TestCardReturnReminder(t *testing.T) {
	first := appstate.Card{PendingItem: questionItem(false)}
	first.ExpiresAt = testNow.UnixMilli()
	second := reminderApproval(testNow)
	for _, tc := range []struct {
		name              string
		active, hasCards  bool
		notes, selections int
	}{
		{"background", false, true, 1, 0},
		{"foreground", true, true, 0, 1},
		{"no cards", false, false, 0, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			snapshot := reminderSnapshot()
			if tc.hasCards {
				snapshot.Pending = []appstate.Card{first, second}
			}
			r := loadCardReminders("")
			var notes []mygo.NotificationOptions
			var selected []string
			show := func(_ string, n mygo.NotificationOptions) { notes = append(notes, n) }
			selectCard := func(card appstate.Card) { selected = append(selected, card.Key()) }
			for _, sample := range []struct{ delta, idle int }{{0, 900}, {30, 1}, {60, 2}} {
				if err := r.check(testNow.Add(time.Duration(sample.delta)*time.Second), float64(sample.idle), false, tc.active, "", snapshot, show, selectCard); err != nil {
					t.Fatal(err)
				}
			}
			if len(notes) != tc.notes || len(selected) != tc.selections {
				t.Fatalf("notifications=%+v selected=%v", notes, selected)
			}
			if len(notes) > 0 && (!notes[0].Silent || notes[0].Title != "有 2 张卡等你批" || !strings.HasPrefix(notes[0].ID, returnNotificationPrefix)) {
				t.Fatalf("return notification: %+v", notes[0])
			}
			if len(selected) > 0 && selected[0] != first.Key() {
				t.Fatalf("selected %v, want first in Needs you", selected)
			}
		})
	}
}

func TestCardReturnDetectsIdleThresholdBetweenPolls(t *testing.T) {
	r := loadCardReminders("")
	if r.returned(testNow, 890, false, true) || !r.returned(testNow.Add(30*time.Second), 5, false, true) ||
		r.returned(testNow.Add(time.Minute), 3, false, true) {
		t.Fatal("expected one return after crossing the idle threshold")
	}
}

func TestCardReturnSelectsWithoutOpeningAndClickUsesCurrentFirstCard(t *testing.T) {
	first, second := questionItem(false), approvalItem()
	api := &testAPI{pending: []heyaapi.PendingItem{first, second}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	r := loadCardReminders("")
	snapshot := h.a.state.Snapshot()
	if err := r.check(testNow, 900, false, true, "", snapshot, nil, h.a.selectCard); err != nil {
		t.Fatal(err)
	}
	if err := r.check(testNow.Add(30*time.Second), 1, false, true, "", snapshot, nil, h.a.selectCard); err != nil {
		t.Fatal(err)
	}
	if h.a.selCard != (appstate.Card{PendingItem: first}).Key() || h.a.mainWindow() != nil {
		t.Fatalf("foreground selection changed window or chose the wrong card: %q", h.a.selCard)
	}
	api.mu.Lock()
	api.pending = []heyaapi.PendingItem{second}
	api.mu.Unlock()
	h.a.state.RefreshPending(context.Background())
	h.a.notificationClicked(returnNotificationPrefix + "1")
	if h.a.selCard != (appstate.Card{PendingItem: second}).Key() {
		t.Fatalf("click did not select the first remaining card: %q", h.a.selCard)
	}
}

func TestCardReminderBaselinesOldCards(t *testing.T) {
	for _, corrupt := range []bool{false, true} {
		t.Run(fmt.Sprintf("corrupt=%t", corrupt), func(t *testing.T) {
			file := filepath.Join(t.TempDir(), "reminders.json")
			if corrupt {
				if err := os.WriteFile(file, []byte("{broken"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			var cards []appstate.Card
			for i := range 20 {
				card := reminderApproval(testNow.Add(-2 * time.Hour))
				card.ID = fmt.Sprint(i)
				cards = append(cards, card)
			}
			show := func(_ string, n mygo.NotificationOptions) { t.Fatalf("unexpected notification: %+v", n) }
			r := loadCardReminders(file)
			for _, now := range []time.Time{testNow, testNow.Add(cardReminderPoll)} {
				if err := r.check(now, -1, false, false, "", reminderSnapshot(cards...), show, nil); err != nil {
					t.Fatal(err)
				}
			}
			if got := len(loadCardReminders(file).sent); got != len(cards) {
				t.Fatalf("persisted %d baseline cards, want %d", got, len(cards))
			}
		})
	}
}

func TestCardRemindersDueTogetherOpenFirstCard(t *testing.T) {
	first, second := reminderApproval(testNow), reminderApproval(testNow)
	second.ID, second.EventID = "approval-2", first.EventID+1
	h := newTestApp(t, &testAPI{pending: []heyaapi.PendingItem{first.PendingItem, second.PendingItem}}, true)
	h.waitReady(t)
	r := loadCardReminders("")
	var notes []mygo.NotificationOptions
	show := func(_ string, n mygo.NotificationOptions) { notes = append(notes, n) }
	for _, delta := range []time.Duration{0, cardReminderAge, cardReminderAge + cardReminderPoll} {
		if err := r.check(testNow.Add(delta), -1, false, false, "", h.a.state.Snapshot(), show, nil); err != nil {
			t.Fatal(err)
		}
	}
	if len(notes) != 1 || notes[0].Title != "有 2 张卡等了 30 分钟" || !notes[0].Silent {
		t.Fatalf("expected one silent summary, got %+v", notes)
	}
	h.a.notificationClicked(notes[0].ID)
	if h.a.selCard != first.Key() {
		t.Fatalf("selected %q, want %q", h.a.selCard, first.Key())
	}
}

func TestCardReturnWaitsForUnlockedOnlineReadyCheck(t *testing.T) {
	r := loadCardReminders("")
	snapshot := reminderSnapshot(reminderApproval(testNow))
	count := 0
	show := func(_ string, n mygo.NotificationOptions) { count++ }
	for i, sample := range []struct {
		idle          float64
		locked, ready bool
		connection    appstate.Connection
		want          int
	}{
		{890, false, true, appstate.Connected, 0},
		{5, true, true, appstate.Connected, 0},
		{1, false, true, appstate.Reconnecting, 0},
		{1, true, true, appstate.Connected, 0},
		{1, false, false, appstate.Connected, 0},
		{1, false, true, appstate.Connected, 1},
		{1, false, true, appstate.Connected, 1},
	} {
		snapshot.PendingReady, snapshot.Connection = sample.ready, sample.connection
		if err := r.check(testNow.Add(time.Duration(i)*cardReminderPoll), sample.idle, sample.locked, false, "", snapshot, show, nil); err != nil {
			t.Fatal(err)
		}
		if count != sample.want {
			t.Fatalf("check %d sent %d notifications, want %d", i, count, sample.want)
		}
	}
}

func TestNewCardNotificationStillRemindsAtThirtyMinutes(t *testing.T) {
	now := testNow.Add(29 * time.Minute)
	a := newAppWith(appstate.Deps{Now: func() time.Time { return now }})
	card := reminderApproval(testNow)
	var notes []mygo.NotificationOptions
	check := func(snapshot appstate.Snapshot) {
		t.Helper()
		if err := a.cardReminders.check(now, -1, false, false, "", snapshot,
			func(_ string, n mygo.NotificationOptions) { notes = append(notes, n) }, nil); err != nil {
			t.Fatal(err)
		}
	}
	check(reminderSnapshot())
	a.sendNewCardNotification(card, cardNoticeOwner{}, func(n mygo.NotificationOptions) { notes = append(notes, n) })
	snapshot := reminderSnapshot(card)
	check(snapshot)
	if len(notes) != 1 || notes[0].ID != notificationPrefix+card.Key() {
		t.Fatalf("expected only the new card notification before 30 minutes, got %+v", notes)
	}
	now = testNow.Add(30 * time.Minute)
	check(snapshot)
	if len(notes) != 2 || notes[1].ID != reminderNotificationPrefix+card.Key() {
		t.Fatalf("expected an overdue reminder at 30 minutes, got %+v", notes)
	}
	now = now.Add(cardReminderPoll)
	check(snapshot)
	if len(notes) != 2 {
		t.Fatalf("expected exactly one overdue reminder, got %+v", notes)
	}
}

func TestOldNewCardNotificationSuppressesOverdueReminder(t *testing.T) {
	a := newAppWith(appstate.Deps{Now: func() time.Time { return testNow }})
	card := reminderApproval(testNow.Add(-cardReminderAge))
	var notes []mygo.NotificationOptions
	if err := a.cardReminders.check(testNow, -1, false, false, "", reminderSnapshot(), nil, nil); err != nil {
		t.Fatal(err)
	}
	for i := range 3 {
		if i == 1 {
			a.sendNewCardNotification(card, cardNoticeOwner{}, func(n mygo.NotificationOptions) { notes = append(notes, n) })
		}
		if err := a.cardReminders.check(testNow.Add(time.Duration(i)*cardReminderPoll), -1,
			false, false, "", reminderSnapshot(card), func(_ string, n mygo.NotificationOptions) {
				notes = append(notes, n)
			}, nil); err != nil {
			t.Fatal(err)
		}
	}
	if len(notes) != 1 || notes[0].ID != notificationPrefix+card.Key() {
		t.Fatalf("expected only the new card notification, got %+v", notes)
	}
}

func TestCardReminderSaveFailureReportedOnceUntilRecovery(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "blocked")
	block := func() {
		t.Helper()
		if err := os.WriteFile(dir, nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	block()
	r := loadCardReminders(filepath.Join(dir, "reminders.json"))
	r.markSent("a:1", testNow)
	if err := r.flush(); err == nil {
		t.Fatal("expected initial save error")
	}
	if err := r.flush(); err != nil || !r.dirty {
		t.Fatalf("duplicate error = %v, retry pending = %v", err, r.dirty)
	}
	if err := os.Remove(dir); err != nil {
		t.Fatal(err)
	}
	if err := r.flush(); err != nil || r.dirty {
		t.Fatalf("save after recovery = %v, retry pending = %v", err, r.dirty)
	}
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	block()
	r.markSent("a:2", testNow)
	if err := r.flush(); err == nil {
		t.Fatal("expected the error to be reported again after recovery")
	}
}
