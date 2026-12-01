package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/flavor"
	heyaUI "heya/apps/desktop/internal/ui"
	"heya/apps/desktop/locales"
)

const (
	cardReminderAge            = 30 * time.Minute
	cardReminderRetention      = 7 * 24 * time.Hour
	cardReminderPoll           = 30 * time.Second
	returnIdleAge              = 15 * time.Minute
	reminderNotificationPrefix = "heya-card-reminder:"
	returnNotificationPrefix   = "heya-card-return:"
)

type cardReminders struct {
	file       string
	baseline   bool
	seen       map[string]bool
	saveErrors map[string]bool
	sent       map[string]int64
	inputAt    time.Time
	away       bool
	dirty      bool
}

func cardRemindersFile() string {
	if testing.Testing() {
		return ""
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir(), "card-reminders.json")
}

func loadCardReminders(file string) cardReminders {
	r := cardReminders{file: file}
	if file != "" {
		if data, err := os.ReadFile(file); err == nil {
			if json.Unmarshal(data, &r.sent) != nil {
				r.sent = nil
			}
		}
	}
	if r.sent == nil {
		r.sent = make(map[string]int64)
		r.baseline = true
	}
	return r
}

func (r *cardReminders) save() error {
	if r.file == "" {
		return nil
	}
	data, err := json.Marshal(r.sent)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(r.file), 0o700); err != nil {
		return err
	}
	tmp := r.file + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, r.file)
}

func (r *cardReminders) returned(now time.Time, idle float64, locked, ready bool) bool {
	if idle < 0 {
		return false
	}
	age := time.Duration(idle * float64(time.Second))
	input := now.Add(-age)
	// An input can land just after 15 minutes, between polls.
	r.away = r.away || age >= returnIdleAge || !r.inputAt.IsZero() && input.Sub(r.inputAt) >= returnIdleAge
	r.inputAt = input
	if !r.away || locked || age >= returnIdleAge || !ready {
		return false
	}
	r.away = false
	return true
}

func (r *cardReminders) markSent(key string, now time.Time) {
	r.sent[key] = now.UnixMilli()
	r.dirty = true
}

func (r *cardReminders) check(now time.Time, idle float64, locked, active bool, selected string,
	snapshot appstate.Snapshot, show func(string, mygo.NotificationOptions), selectCard func(appstate.Card)) error {
	ready := snapshot.PendingReady && snapshot.Connection.Online()
	returned := r.returned(now, idle, locked, ready)
	if !ready {
		return nil
	}
	cards := openCards(snapshot)
	open := make(map[string]bool, len(cards))
	var due []appstate.Card
	for _, card := range cards {
		key := card.Key()
		if card.ExpiresAt != 0 && card.ExpiresAt <= now.UnixMilli() {
			continue
		}
		open[key] = true
		if _, sent := r.sent[key]; sent || card.CreatedAt <= 0 || now.Sub(time.UnixMilli(card.CreatedAt)) < cardReminderAge {
			continue
		}
		if !r.baseline && !r.seen[key] {
			continue
		}
		r.markSent(key, now)
		if !r.baseline && (!active || selected != key) {
			due = append(due, card)
		}
	}
	r.seen = open
	if r.baseline {
		r.baseline = false
		r.dirty = true
	}
	for key, sent := range r.sent {
		if !open[key] && now.Sub(time.UnixMilli(sent)) >= cardReminderRetention {
			delete(r.sent, key)
			r.dirty = true
		}
	}
	saveErr := r.flush()
	switch len(due) {
	case 0:
	case 1:
		card := due[0]
		owner := cardNotificationOwner(card, snapshot.Tasks)
		show("card reminder", mygo.NotificationOptions{
			ID: reminderNotificationPrefix + card.Key(), Title: owner.title(),
			Body: locales.TrayApprovalOverdue(owner.detail(card, false)), Group: "heya-cards", Silent: true,
		})
	default:
		show("card reminder", mygo.NotificationOptions{
			ID: reminderNotificationPrefix + due[0].Key(), Title: locales.TrayCardsOverdue(len(due)),
			Group: "heya-cards", Silent: true,
		})
	}
	if returned && len(cards) > 0 {
		if active {
			selectCard(cards[0])
		} else {
			show("card return", mygo.NotificationOptions{
				ID:    fmt.Sprintf("%s%d", returnNotificationPrefix, now.UnixNano()),
				Title: locales.TrayCardsOnReturn(len(cards)), Group: "heya-cards", Silent: true,
			})
		}
	}
	return saveErr
}

// flush keeps failed writes pending and reports each distinct failure once
// until the file can be saved again.
func (r *cardReminders) flush() error {
	if !r.dirty {
		return nil
	}
	err := r.save()
	if err == nil {
		r.dirty = false
		r.saveErrors = nil
		return nil
	}
	message := err.Error()
	if r.saveErrors[message] {
		return nil
	}
	if r.saveErrors == nil {
		r.saveErrors = make(map[string]bool)
	}
	r.saveErrors[message] = true
	return err
}

func (a *App) selectFirstReminderCard(snapshot appstate.Snapshot) {
	if cards := openCards(snapshot); len(cards) > 0 && !a.signedOut.Load() {
		a.selectCard(cards[0])
	}
}

func (a *App) watchCardReminders(ctx context.Context) {
	ticker := time.NewTicker(cardReminderPoll)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if a.mainWindow() == nil {
				continue
			}
			now := a.now()
			idle, locked := heyaUI.InputIdle()
			a.uiUpdate(func() {
				if ctx.Err() != nil || a.signedOut.Load() {
					return
				}
				a.cardReminderMu.Lock()
				err := a.cardReminders.check(now, idle, locked, mygo.App.IsActive(), a.selCard, a.state.Snapshot(),
					func(kind string, options mygo.NotificationOptions) {
						if mygo.NotificationsSupported() {
							go func() { a.notificationResult(kind, mygo.NewNotification(options).ShowContext(ctx)) }()
						}
					}, a.selectCard)
				a.cardReminderMu.Unlock()
				if err != nil {
					a.log.Warn("could not save card reminders", "error", err)
				}
			})
		}
	}
}
