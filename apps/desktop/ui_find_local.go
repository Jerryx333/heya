package main

import (
	"fmt"
	"strings"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// What Find (ui_find.go) searches in the conversation shown, as loaded:
// the main chat, the task, the session. Moved out of ui_find.go to keep it
// under the line limit.

// Search fills tasks outside the live list/detail; local state always wins.
func (a *App) findTaskInfo(s appstate.Snapshot) map[int64]heyaapi.Task {
	tasks := map[int64]heyaapi.Task{}
	if s.Find.Query != "" && s.Find.Query == strings.TrimSpace(a.findText) {
		for _, hit := range s.Find.Hits {
			if hit.Kind != "task" {
				continue
			}
			task := tasks[hit.Task]
			task.ID, task.Title, task.Status, task.Dir = hit.Task, hit.Title, hit.Status, hit.Dir
			if hit.Who == "title" {
				task.CreatedAt = hit.At
			}
			tasks[hit.Task] = task
		}
	}
	for _, task := range s.Tasks {
		tasks[task.ID] = task
	}
	if s.Task != nil {
		tasks[s.Task.Task.ID] = s.Task.Task
	}
	return tasks
}

func findTaskClosed(status string) bool { return status == "closed" || status == "stopped" }

// The synthetic task number matches a whole query term; title/folder stay substring searches.
func findTaskMatches(id int64, text string, terms []string) bool {
	if len(terms) == 0 {
		return false
	}
	number := fmt.Sprint(id)
	for _, term := range terms {
		if term != number && term != "#"+number && !findMatches(text, []string{term}) {
			return false
		}
	}
	return true
}

// findHere are the hits in the conversation shown.
func (a *App) findHere(s appstate.Snapshot, terms []string) []findHit {
	switch {
	case a.sel == selChat:
		return a.findChat(s, terms, locales.FindLocalMainChat())
	case a.selectedTask() != 0:
		return a.findTask(s, terms)
	case strings.HasPrefix(a.sel, "session:"):
		return a.findSession(s, terms)
	}
	return nil
}

// findChat searches the main chat as loaded: the owner's words and heya's.
func (a *App) findChat(s appstate.Snapshot, terms []string, place string) []findHit {
	rows := a.chatRows(s)
	var hits []findHit
	for i := len(rows) - 1; i >= 0; i-- {
		row := rows[i]
		who := ""
		switch row.kind {
		case chatOwner:
			who = locales.FindLocalYou()
		case chatHeya:
			who = assistantNameText()
		default:
			continue
		}
		if !findMatches(row.event.Text, terms) {
			continue
		}
		id, folded := row.event.ID, row.event.Excerpt != ""
		hits = append(hits, findHit{key: fmt.Sprintf("chat:%d", id), place: place, who: who, at: row.event.CreatedAt, snippet: findSnippet(row.event.Text, terms), long: findLong(row.event.Text, terms), open: func() {
			if folded {
				a.previewOpen[fmt.Sprintf("reply/%d", id)] = true // the match may be past the start shown
			}
			a.showChatEvent(id)
		}})
	}
	return hits
}

// findTask searches the task shown, its whole timeline.
func (a *App) findTask(s appstate.Snapshot, terms []string) []findHit {
	id := a.selectedTask()
	if s.Task == nil || s.TaskID != id {
		return nil
	}
	var hits []findHit
	task := a.findTaskInfo(s)[id]
	shut := findTaskClosed(task.Status)
	timeline := s.Task.Timeline
	for i := len(timeline) - 1; i >= 0; i-- {
		entry := timeline[i]
		if !findMatches(entry.Text, terms) {
			continue
		}
		hits = append(hits, findHit{key: fmt.Sprintf("task:%d:%d:%s", id, entry.At, entry.Kind), task: id, place: s.Task.Task.Title, who: timelineWho(entry.Kind), at: entry.At, snippet: findSnippet(entry.Text, terms), long: findLong(entry.Text, terms), shut: shut, dir: task.Dir, open: func() {
			a.findSpot = findSpot{sel: taskSel(id), at: entry.At, kind: entry.Kind}
		}})
	}
	return hits
}

func timelineWho(kind string) string {
	switch kind {
	case "owner":
		return locales.FindLocalYou()
	case "heya":
		return assistantNameText()
	case "report":
		return locales.FindLocalReport()
	case "review":
		return locales.FindLocalReview()
	}
	return kind
}

// findSession searches the session shown, its conversation as read; its
// thinking stays folded and out of it.
func (a *App) findSession(s appstate.Snapshot, terms []string) []findHit {
	id := strings.TrimPrefix(a.sel, "session:")
	if s.Terminal.ID != id {
		return nil
	}
	agent := ""
	for _, session := range s.OwnerSessions {
		if session.ID == id {
			agent = agentName(session.Agent)
		}
	}
	var hits []findHit
	messages := s.Terminal.Messages
	for i := len(messages) - 1; i >= 0; i-- {
		message := messages[i]
		if message.Role == "thinking" || !findMatches(message.Text, terms) {
			continue
		}
		hits = append(hits, findHit{who: sessionWho(message.Role, agent), at: message.At, snippet: findSnippet(message.Text, terms), long: findLong(message.Text, terms), open: func() {
			a.findSpot = findSpot{sel: sessionSel(id), at: message.At, seq: message.Seq}
		}})
	}
	return hits
}

func sessionWho(role, agent string) string {
	switch role {
	case "owner":
		return locales.FindLocalYou()
	case "agent":
		return kit.Fallback(agent, locales.FindLocalAgent())
	case "command":
		return locales.FindLocalCommand()
	case "note":
		return locales.FindLocalNote()
	}
	return role
}

// mainChatOut leaves the main chat's words out of All unless 主会话 is on,
// counting them for its button.
func (a *App) mainChatOut(hits []findHit) []findHit {
	if a.findMain {
		return hits
	}
	var kept []findHit
	for _, hit := range hits {
		if strings.HasPrefix(hit.key, "chat:") {
			a.findMainHidden++
			continue
		}
		kept = append(kept, hit)
	}
	return kept
}

// onePerTask keeps each task's first hit, where it was (its title if that
// matched, else its newest words), and keeps the rest under it (findHit.more); the chat's
// and sessions' all stay.
// This conversation still lists every match in the task shown.
func onePerTask(hits []findHit) []findHit {
	first := map[int64]int{}
	var kept []findHit
	for _, hit := range hits {
		if hit.task == 0 {
			kept = append(kept, hit)
			continue
		}
		if i, ok := first[hit.task]; ok {
			kept[i].more = append(kept[i].more, hit)
			continue
		}
		first[hit.task] = len(kept)
		kept = append(kept, hit)
	}
	return kept
}
