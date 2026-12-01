package appstate

import (
	"heya/apps/desktop/internal/heyaapi"
)

type taskAttention struct {
	task   int64
	reason string
}

func (s *State) setAlerts(alerts []heyaapi.Alert) {
	s.mu.Lock()
	s.alerts = alerts
	if s.claudeNoticed == nil {
		s.claudeNoticed = make(map[string]int64)
	}
	var notices []heyaapi.Alert
	for _, alert := range alerts {
		if alert.Key != "claude-auth" && alert.Key != "claude-quota" {
			continue
		}
		since, seen := s.claudeNoticed[alert.Key]
		if s.claudeAlertsReady && (!seen || since != alert.Since) {
			notices = append(notices, alert)
		}
		s.claudeNoticed[alert.Key] = alert.Since
	}
	s.claudeAlertsReady = true
	s.mu.Unlock()
	if s.deps.NotifyClaude != nil {
		for _, alert := range notices {
			s.deps.NotifyClaude(alert)
		}
	}
}

func taskNoticeKey(task heyaapi.Task) string {
	switch {
	// heya's groups: news is a task coming into 等你, or a report done
	// and unread; one under way or waiting on something else is not.
	case task.Column == "you":
		return "you:" + task.ColumnReason + ":" + task.LatestReport
	case task.Column == "done" && task.Unseen && task.LatestReport != "":
		return "report:" + task.LatestReport
	case task.Column != "":
		return ""
	case task.DisplayState == "error":
		return "error:" + task.LatestReport
	// An idle task whose plan is not all ticked is waiting, not done; its
	// new report is still news.
	case (task.DisplayState == "done" || task.DisplayState == "waiting" && task.Incomplete) && task.Unseen && task.LatestReport != "":
		return "report:" + task.LatestReport
	}
	return ""
}
