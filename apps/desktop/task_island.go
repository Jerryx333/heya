package main

import (
	"slices"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

const (
	taskIslandRetention = 10 * time.Minute
)

type taskIslandKind uint8

const (
	islandRunning taskIslandKind = iota
	islandDone
	islandNeedsYou
)

type taskIslandEntry struct {
	task  heyaapi.Task
	kind  taskIslandKind
	until time.Time // zero while running
}

// islandResult uses the sidebar's owner-action classification and the
// server's Done group, with the same idle fallback for older servers.
func islandResult(task heyaapi.Task) (taskIslandKind, bool) {
	if taskAsks(task) {
		return islandNeedsYou, true
	}
	return islandDone, task.Column == "done" ||
		!columnKnown(task) && task.Status == "idle" && !task.Incomplete &&
			(task.DisplayState == "" || task.DisplayState == "done")
}

// updateTaskIsland leaves its inputs untouched. Recent entries come first
// so a newly finished task is visible even when several others are running.
func updateTaskIsland(previous, running, tasks []heyaapi.Task, recent []taskIslandEntry, now time.Time) ([]taskIslandEntry, int64) {
	if len(recent) == 0 && (len(previous) == 0 || slices.EqualFunc(previous, running, sameIslandTask)) {
		return nil, 0
	}
	current := make(map[int64]heyaapi.Task, len(tasks))
	for _, task := range tasks {
		current[task.ID] = task
	}
	active := make(map[int64]bool, len(running))
	for _, task := range running {
		active[task.ID] = true
	}
	next := make([]taskIslandEntry, 0, len(recent))
	var newest int64
	for _, old := range previous {
		task, listed := current[old.ID]
		kind, ended := islandResult(task)
		if listed && !active[old.ID] && ended {
			next = append(next, taskIslandEntry{task, kind, now.Add(taskIslandRetention)})
			if newest == 0 {
				newest = task.ID
			}
		}
	}
	for _, entry := range recent {
		if active[entry.task.ID] || !now.Before(entry.until) {
			continue
		}
		if task, listed := current[entry.task.ID]; listed {
			if kind, ended := islandResult(task); ended {
				entry.task, entry.kind = task, kind
			}
		}
		next = append(next, entry)
	}
	return next, newest
}

func sameIslandTask(before, after heyaapi.Task) bool { return before.ID == after.ID }

func forgetTaskIslandEntry(recent []taskIslandEntry, id int64) []taskIslandEntry {
	i := slices.IndexFunc(recent, func(entry taskIslandEntry) bool { return entry.task.ID == id })
	if i < 0 {
		return recent
	}
	return slices.Delete(slices.Clone(recent), i, i+1)
}

func taskIslandEntries(recent []taskIslandEntry, running []heyaapi.Task) []taskIslandEntry {
	entries := make([]taskIslandEntry, 0, len(recent)+len(running))
	entries = append(entries, recent...)
	for _, task := range running {
		entries = append(entries, taskIslandEntry{task: task})
	}
	return entries
}

func islandProgress(plan *heyaapi.TaskPlan) (float32, bool) {
	if plan == nil || plan.Total <= 0 {
		return 0, false
	}
	return float32(max(0, min(plan.Done, plan.Total))) / float32(plan.Total), true
}

func islandPlanStep(plan *heyaapi.TaskPlan) string {
	if plan != nil {
		for _, step := range plan.Steps {
			if !step.Done && !step.Dropped {
				return step.Text
			}
		}
	}
	return ""
}

// taskIslandRow carries the exact sidebar destination, or a task detail ID.
// Card and session data stay untranslated until the view draws them.
type taskIslandRow struct {
	taskIslandEntry
	navID   string
	card    *appstate.Card
	session *heyaapi.OwnerSession
}

func (row taskIslandRow) needsYou() bool { return row.navID != "" }

func (row taskIslandRow) destination() (taskID int64, navID string) {
	if row.task.ID != 0 {
		return row.task.ID, ""
	}
	return 0, row.navID
}

func (row taskIslandRow) offersAdvice() bool {
	return row.needsYou() && taskAsks(row.task) && row.task.Advice && row.task.Status == "idle"
}

func taskIslandNeeds(order []string, snapshot appstate.Snapshot) []taskIslandRow {
	if len(order) == 0 {
		return nil
	}
	rows := make(map[string]taskIslandRow, len(order))
	for _, card := range snapshot.Pending {
		id := cardSel(card)
		rows[id] = taskIslandRow{navID: id, card: &card}
	}
	for _, session := range snapshot.OwnerSessions {
		id := waitingSessionSel(session.ID)
		rows[id] = taskIslandRow{navID: id, session: &session}
	}
	for _, task := range snapshot.Tasks {
		id := reportSel(task.ID)
		rows[id] = taskIslandRow{navID: id, taskIslandEntry: taskIslandEntry{task: task, kind: islandNeedsYou}}
	}
	needs := make([]taskIslandRow, 0, len(order))
	for _, id := range order {
		if row, ok := rows[id]; ok {
			needs = append(needs, row)
		}
	}
	return needs
}

// An action that stops asking must leave the island even if its temporary
// notification has time remaining. A task that changes to Done can still
// surface again when a subsequent run finishes.
func keepIslandRecent(recent []taskIslandEntry, previous, needs []taskIslandRow) []taskIslandEntry {
	asking := make(map[int64]bool, len(needs))
	for _, row := range needs {
		asking[row.task.ID] = true
	}
	resolved := make(map[int64]bool, len(previous))
	for _, row := range previous {
		if row.task.ID != 0 && !asking[row.task.ID] {
			resolved[row.task.ID] = true
		}
	}
	return slices.DeleteFunc(slices.Clone(recent), func(entry taskIslandEntry) bool {
		return resolved[entry.task.ID] || entry.kind == islandNeedsYou && !asking[entry.task.ID]
	})
}

func taskIslandRows(needs []taskIslandRow, recent []taskIslandEntry, running []heyaapi.Task) []taskIslandRow {
	rows := make([]taskIslandRow, 0, len(needs)+len(recent)+len(running))
	rows = append(rows, needs...)
	asking := make(map[int64]bool, len(needs))
	for _, row := range needs {
		asking[row.task.ID] = true
	}
	for _, entry := range taskIslandEntries(recent, running) {
		if !asking[entry.task.ID] {
			rows = append(rows, taskIslandRow{taskIslandEntry: entry})
		}
	}
	return rows
}

func firstIslandTask(rows []taskIslandRow) int {
	return slices.IndexFunc(rows, func(row taskIslandRow) bool { return row.task.ID != 0 })
}

func islandHasSteps(plan *heyaapi.TaskPlan) bool {
	return plan != nil && slices.ContainsFunc(plan.Steps, func(step heyaapi.PlanStep) bool { return !step.Dropped })
}
