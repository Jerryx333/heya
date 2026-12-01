package todos

import "testing"

func TestTodoGroup(t *testing.T) {
	for origin, want := range map[string]string{"mac-a 工作记录 2026-10-24": "mac-a", "heya 任务 #15 报告": "heya", "2026-10-26 老板": "Other", "": "Other", "  ": "Other"} {
		if got := todoGroup(origin); got != want {
			t.Errorf("%q: %q", origin, got)
		}
	}
}
