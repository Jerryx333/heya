package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
)

// A banner must take space from the page, rather than push its footer out.
func TestTaskComposerFitsBelowAlerts(t *testing.T) {
	for _, height := range []int{600, 860} {
		t.Run(fmt.Sprint(height), func(t *testing.T) {
			task := heyaapi.Task{ID: 7, Title: "底部留白", Status: "idle", Dir: "/tmp/tasks", CreatedAt: at(-60)}
			tasks := []heyaapi.Task{task}
			for i := range 20 {
				tasks = append(tasks, heyaapi.Task{ID: int64(20 + i), Title: fmt.Sprintf("进行中的任务 %d", i), Status: "running", CreatedAt: at(-20)})
			}
			h := newTestApp(t, &testAPI{tasks: tasks, task: heyaapi.TaskDetail{Task: task}}, true)
			h.waitReady(t)
			h.a.selectTask(7)
			h.a.state.OpenTask(context.Background(), 7)
			tt := ui.NewTester(h.a.mainView, 1280, height)
			for _, count := range []int{0, 1, 2, 0} {
				alerts := make([]heyaapi.Alert, count)
				for i := range alerts {
					alerts[i] = heyaapi.Alert{Key: fmt.Sprint(i), Level: "error", Title: "额度已用完", Fix: "等待额度重置，期间使用备用模型"}
				}
				data, err := json.Marshal(map[string]any{"alerts": alerts})
				if err != nil {
					t.Fatal(err)
				}
				h.a.state.HandleFrame(context.Background(), "alerts", data)
				for range 3 {
					tt.Frame()
				}
				if dir := os.Getenv("HEYA_SHOT"); dir != "" {
					saveShot(t, tt, filepath.Join(dir, fmt.Sprintf("composer-%d-alerts-%d.png", height, count)))
				}
				send, ok := tt.Find("发送")
				if !ok {
					t.Fatalf("找不到发送按钮：%v", tt.Texts())
				}
				if gap := float32(height) - send.Y - send.H; gap < 24 {
					t.Errorf("%d 条提示时输入框溢出：按钮距窗口底部 %.0f", count, gap)
				}
			}
		})
	}
}
