package main

import (
	"fmt"
	"os"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo/ui"
)

func TestNeedsHeadingCountsOnlyAsks(t *testing.T) {
	for _, tc := range []struct{ asks, reports int }{{1, 9}, {0, 11}, {2, 3}, {1, 0}} {
		t.Run(fmt.Sprintf("%d-asks-%d-reports", tc.asks, tc.reports), func(t *testing.T) {
			h := newTestApp(t, &testAPI{}, true)
			h.waitReady(t)
			s := appstate.Snapshot{TaskUnread: map[int64]bool{}}
			for i := 0; i < tc.asks+tc.reports; i++ {
				task := heyaapi.Task{ID: int64(i + 1), Title: fmt.Sprintf("新回报任务 %c", 'A'+i), Status: "idle", DisplayState: "done", Column: "done", LatestReport: fmt.Sprint(i + 1), Unseen: true, CreatedAt: at(-60 - i)}
				if i < tc.asks {
					task.Title = fmt.Sprintf("要你定 %c", 'A'+i)
					task.Column = "you"
					task.ColumnReason = "decide"
					task.Decide = true
				}
				s.Tasks = append(s.Tasks, task)
				s.TaskUnread[task.ID] = true
			}
			h.a.needsOpen = true
			tt := ui.NewTester(func(c *ui.Context) { h.a.needsGroup(c, s) }, 360, 1000)
			tt.Frame()
			if dir := os.Getenv("HEYA_SHOT"); dir != "" {
				saveShot(t, tt, filepath.Join(dir, fmt.Sprintf("needs-%d-asks-%d-reports.png", tc.asks, tc.reports)))
			}
			if tc.asks > 0 {
				mustLabel(t, tt, fmt.Sprint(tc.asks))
			} else if countLabel(tt, fmt.Sprint(tc.reports)) > 0 || countLabel(tt, "0") > 0 {
				t.Error("没有要你回的时仍显示件数")
			}
			if tc.reports > 0 {
				mustLabel(t, tt, fmt.Sprintf("%d 条新回报", tc.reports))
			}
			// The solid accent is reserved for asks, including when the group folds.
			for _, folded := range []bool{false, true} {
				h.a.navFolds[foldNeeds] = folded
				tt.Frame()
				if tc.reports > 0 {
					mustLabel(t, tt, fmt.Sprintf("%d 条新回报", tc.reports))
					if tc.asks > 0 && countLabel(tt, fmt.Sprint(tc.asks+tc.reports)) > 0 {
						t.Errorf("folded=%v: 仍显示旧合计件数 %d", folded, tc.asks+tc.reports)
					}
				}
				accentPixels := 0
				img, accent := tt.Image(), kit.Colors(false).Accent
				for y := 0; y < 40; y++ {
					for x := 0; x < 360; x++ {
						pixel := img.RGBAAt(x, y)
						if pixel.R == accent.R && pixel.G == accent.G && pixel.B == accent.B {
							accentPixels++
						}
					}
				}
				if (accentPixels > 0) != (tc.asks > 0) {
					t.Fatalf("accent pixels = %d, asks = %d", accentPixels, tc.asks)
				}
			}
			h.a.navFolds[foldNeeds] = false
			tt.Frame()
			for _, task := range s.Tasks {
				mustLabel(t, tt, task.Title)
			}
			showLanguage(t, tt, "en")
			if tc.reports > 0 {
				mustLabel(t, tt, fmt.Sprintf("%d new reports", tc.reports))
			}
		})
	}
}

func TestNeedsHeadingEnglishSingularReport(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	s := appstate.Snapshot{
		Tasks:      []heyaapi.Task{{ID: 1, Title: "新回报任务", Status: "idle", DisplayState: "done", Column: "done", LatestReport: "完成", Unseen: true, CreatedAt: at(-60)}},
		TaskUnread: map[int64]bool{1: true},
	}
	tt := ui.NewTester(func(c *ui.Context) { h.a.needsGroup(c, s) }, 360, 300)
	tt.Frame()
	showLanguage(t, tt, "en")
	mustLabel(t, tt, "1 new report")
	if countLabel(tt, "1 new reports") > 0 {
		t.Error("单条新回报使用了英文复数")
	}
}
