package main

import (
	"encoding/json"
	"os"
	"pal/apps/mac/internal/flavor"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

// The words left in the boxes outlive the App: update-local.sh quits it
// mid-typing to put a new build in place (老板 2026-10-30「我希望在这里输入的
// 消息，不应该因为重启了就消失」). Each frame keeps what the boxes hold,
// written off the main thread when it changed; quitting writes the last of
// it before the App goes. Attachments are not kept, only words.

// draftsSaved is what drafts.json holds: only boxes with words in them.
type draftsSaved struct {
	Chat     string            `json:"chat,omitempty"`
	New      string            `json:"new,omitempty"`
	Tasks    map[string]string `json:"tasks,omitempty"` // by task ID
	Sessions map[string]string `json:"sessions,omitempty"`
	Cards    map[string]string `json:"cards,omitempty"` // a question's Other answer, a plan's change
}

// draftFile writes drafts.json; the newest words win, whichever goroutine
// gets there first.
type draftFile struct {
	path string
	last []byte // what the main thread handed over last

	mu   sync.Mutex
	next []byte // waiting to be written
	wmu  sync.Mutex
}

// defaultDraftsFile is ~/.config/heya/drafts.json, next to the theme.
func defaultDraftsFile() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir(), "drafts.json")
}

// loadDrafts puts back the words the boxes held when the App last went;
// a file missing or unreadable is boxes left empty.
func (a *App) loadDrafts() {
	if a.drafts == nil || a.drafts.path == "" {
		return
	}
	data, err := os.ReadFile(a.drafts.path)
	if err != nil {
		return
	}
	var saved draftsSaved
	if json.Unmarshal(data, &saved) != nil {
		return
	}
	a.chatDraft, a.newDraft = saved.Chat, saved.New
	for key, text := range saved.Tasks {
		id, err := strconv.ParseInt(key, 10, 64)
		if err != nil || text == "" {
			continue
		}
		a.taskDrafts[id] = &text
	}
	for id, text := range saved.Sessions {
		if text != "" {
			a.sessionDrafts[id] = &text
		}
	}
	for key, text := range saved.Cards {
		if text != "" {
			a.cardDraft[key] = text
		}
	}
	a.drafts.last, _ = json.Marshal(a.savedDrafts())
}

// savedDrafts is what the boxes hold now.
func (a *App) savedDrafts() draftsSaved {
	saved := draftsSaved{}
	if strings.TrimSpace(a.chatDraft) != "" {
		saved.Chat = a.chatDraft
	}
	if strings.TrimSpace(a.newDraft) != "" {
		saved.New = a.newDraft
	}
	for id, text := range a.taskDrafts {
		if text != nil && strings.TrimSpace(*text) != "" {
			if saved.Tasks == nil {
				saved.Tasks = map[string]string{}
			}
			saved.Tasks[strconv.FormatInt(id, 10)] = *text
		}
	}
	for id, text := range a.sessionDrafts {
		if text != nil && strings.TrimSpace(*text) != "" {
			if saved.Sessions == nil {
				saved.Sessions = map[string]string{}
			}
			saved.Sessions[id] = *text
		}
	}
	for key, text := range a.cardDraft {
		if strings.TrimSpace(text) != "" {
			if saved.Cards == nil {
				saved.Cards = map[string]string{}
			}
			saved.Cards[key] = text
		}
	}
	return saved
}

// keepDrafts runs after each frame of the main window, on the main thread:
// words changed since the last frame are written in the background.
func (a *App) keepDrafts() {
	if a.drafts == nil || a.drafts.path == "" {
		return
	}
	data, err := json.Marshal(a.savedDrafts())
	if err != nil || string(data) == string(a.drafts.last) {
		return
	}
	a.drafts.last = data
	a.drafts.mu.Lock()
	a.drafts.next = data
	a.drafts.mu.Unlock()
	go a.drafts.flush()
}

// flush writes the words waiting, if any. Quitting calls it on the main
// thread, so the last words are on disk before the App goes.
func (d *draftFile) flush() {
	if d == nil || d.path == "" {
		return
	}
	d.wmu.Lock()
	defer d.wmu.Unlock()
	d.mu.Lock()
	data := d.next
	d.next = nil
	d.mu.Unlock()
	if data == nil {
		return
	}
	if err := os.MkdirAll(filepath.Dir(d.path), 0o700); err != nil {
		return
	}
	tmp := d.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return
	}
	if err := os.Rename(tmp, d.path); err != nil {
		_ = os.Remove(tmp)
	}
}
