package main

import (
	"fmt"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"heya/apps/desktop/internal/appstate"
)

const completionLimit = 2000

// The daemon guesses from four characters on (SUGGEST_MIN_CHARS).
const suggestMinChars = 4

type completionMessage struct {
	text string
	at   int64
}

// History is memory-only and bounded. Each snapshot replaces its source, so
// redraws and repeated transcript reads never inflate a message's frequency.
type completionHistory struct {
	sources map[string][]completionMessage
	order   []string
}

func (h *completionHistory) replace(source string, messages []completionMessage) {
	if h.sources == nil {
		h.sources = make(map[string][]completionMessage)
	}
	if _, exists := h.sources[source]; !exists {
		h.order = append(h.order, source)
		if len(h.order) > 32 {
			delete(h.sources, h.order[0])
			h.order = h.order[1:]
		}
	}
	sort.SliceStable(messages, func(i, j int) bool { return messages[i].at > messages[j].at })
	if len(messages) > completionLimit {
		messages = messages[:completionLimit]
	}
	h.sources[source] = messages
}

func completionEligible(s string) bool {
	return strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= 4096
}

func (h *completionHistory) observe(s appstate.Snapshot) {
	if s.Connection == appstate.Unpaired || s.Connection == appstate.Revoked {
		*h = completionHistory{}
		return
	}
	var messages []completionMessage
	withdrawn := map[int64]bool{}
	for _, event := range s.Events {
		if event.Kind == "withdrawn" {
			withdrawn[event.EventID] = true
		}
	}
	for _, event := range s.Events {
		if event.Kind == "in" && (event.Via == "app" || event.Via == "discord") && !withdrawn[event.ID] && completionEligible(event.Text) {
			messages = append(messages, completionMessage{event.Text, event.CreatedAt})
		}
	}
	h.replace("chat", messages)
	if s.Task != nil && s.Task.Task.Locked == nil { // a locked task's words stay out
		messages = nil
		for _, entry := range s.Task.Timeline {
			if entry.Kind == "owner" && completionEligible(entry.Text) {
				messages = append(messages, completionMessage{entry.Text, entry.At})
			}
		}
		h.replace(fmt.Sprintf("task:%d", s.Task.Task.ID), messages)
	}
	if s.Terminal.ID != "" && s.Terminal.MessagesLoaded {
		messages = nil
		for _, entry := range s.Terminal.Messages {
			if entry.Role == "owner" && completionEligible(entry.Text) {
				messages = append(messages, completionMessage{entry.Text, entry.At})
			}
		}
		h.replace("session:"+s.Terminal.ID, messages)
	}
}

func (h *completionHistory) suggest(prefix string, now time.Time) string {
	if strings.TrimSpace(prefix) == "" {
		return ""
	}
	type rank struct {
		count int
		last  int64
	}
	ranks := map[string]rank{}
	cutoff := now.Add(-30 * 24 * time.Hour).UnixMilli()
	for _, messages := range h.sources {
		for _, message := range messages {
			if message.at < cutoff || message.at > now.UnixMilli() || message.text == prefix || !strings.HasPrefix(message.text, prefix) {
				continue
			}
			if strings.HasPrefix(strings.TrimPrefix(message.text, prefix), "\n") {
				continue
			}
			r := ranks[message.text]
			r.count++
			r.last = max(r.last, message.at)
			ranks[message.text] = r
		}
	}
	best := ""
	var score rank
	for text, r := range ranks {
		if r.count > score.count || r.count == score.count && (r.last > score.last || r.last == score.last && text < best) {
			best, score = text, r
		}
	}
	return strings.TrimPrefix(best, prefix)
}

// State belongs to a draft, never to the whole window. Offsets count runes,
// matching TextArea; the rendering boundary converts to UTF-16 separately.
type completionState struct {
	text      string
	dismissed bool
	suffix    string
	caret     int
	accepted  bool
	// open: the caret is at the end of an idle field, where grey text may show.
	open bool
	// The draft the model was last asked about, and its guess for guessFor,
	// which stays while the owner types along it.
	asked    string
	guessFor string
	guess    string
}

func (s *completionState) update(h *completionHistory, text string, start, end int, composing, enabled bool, now time.Time) {
	if text != s.text {
		s.dismissed = false
	}
	s.text, s.suffix = text, ""
	s.open = !s.dismissed && !composing && enabled && start == end && end == utf8.RuneCountInString(text)
	if s.open {
		s.suffix = h.suggest(text, now)
	}
	if s.open && s.suffix == "" {
		s.suffix = s.guessAfter(text)
	}
}

// guessAfter is what is left of the model's guess once the owner typed part
// of it; nothing when they typed something else.
func (s *completionState) guessAfter(text string) string {
	if s.guess == "" || !strings.HasPrefix(text, s.guessFor) {
		return ""
	}
	typed := text[len(s.guessFor):]
	if !strings.HasPrefix(s.guess, typed) {
		return ""
	}
	return s.guess[len(typed):]
}

// wantsGuess: no grey text yet for a draft long enough to guess from, and the
// model has not been asked about it.
func (s *completionState) wantsGuess() bool {
	return s.open && s.suffix == "" && s.text != s.asked && utf8.RuneCountInString(strings.TrimSpace(s.text)) >= suggestMinChars
}

func (s *completionState) accept(text string) (string, bool) {
	// A callback may see native input before the next frame. Never accept a
	// suggestion for a different prefix or with a stale selection.
	if s.suffix == "" || text != s.text {
		return text, false
	}
	text += s.suffix
	s.caret, s.accepted, s.suffix = utf8.RuneCountInString(text), true, ""
	return text, true
}
