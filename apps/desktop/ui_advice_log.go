package main

import (
	"fmt"

	"heya/apps/desktop/internal/heyaapi"
)

// adviceNote writes to the log, once per report and state, why a task page
// whose last report leaves the owner something to decide shows no
// 「按建议做」, and that it shows once it does after all (: the owner
// saw none on several tasks and nothing said why). A report answered
// already is not news; one shown at once says nothing.
func (a *App) adviceNote(id int64, detail *heyaapi.TaskDetail, queued int, loading, shown bool) {
	if detail == nil || len(detail.Timeline) == 0 || a.answered(id, detail) {
		return
	}
	last := detail.Timeline[len(detail.Timeline)-1]
	if last.Kind != "report" && last.Kind != "review" || !detail.Task.Advice {
		return
	}
	state := "shown"
	if !shown {
		state = fmt.Sprintf("status=%s queued=%d loading=%v", detail.Task.Status, queued, loading)
	}
	if a.adviceLogged == nil {
		a.adviceLogged = map[string]string{}
	}
	key := fmt.Sprintf("%d:%d", id, last.At)
	was := a.adviceLogged[key]
	a.adviceLogged[key] = state
	if was == state || shown && was == "" {
		return
	}
	a.log.Info("advice button", "task", id, "report", last.At, "state", state, "was", was)
}
