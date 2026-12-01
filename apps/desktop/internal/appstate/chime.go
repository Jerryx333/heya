package appstate

import "heya/apps/desktop/internal/heyaapi"

// FirstChime is whether a task in Needs you may ring now: the first time only,
// until the owner opens it or it leaves Needs you. A
// second report or a new reason while it waits there shows its notification
// without a sound.
func (s *State) FirstChime(id int64) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.taskRung[id] {
		return false
	}
	if s.taskRung == nil {
		s.taskRung = make(map[int64]bool)
	}
	s.taskRung[id] = true
	return true
}

// forgetChimes drops the tasks no longer in Needs you, so coming back rings;
// called with s.mu held. One missing from the list keeps its mark.
func (s *State) forgetChimes(tasks []heyaapi.Task) {
	for _, task := range tasks {
		if !needsOwner(task) {
			delete(s.taskRung, task.ID)
		}
	}
}

// needsOwner is the task in Needs you: heya's column, or before heya sent one,
// a report that asks or a turn that errored (the app's taskChimes).
func needsOwner(task heyaapi.Task) bool {
	if task.Column != "" {
		return task.Column == "you"
	}
	return task.Decide || task.DisplayState == "error"
}
