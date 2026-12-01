package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// The column's groups fold ( 第 1 批): 需要你, 进行中, 做完了 and 稍后
// open at first, 在等别的 and 已关闭 folded; a click on a heading
// opens or folds it, the arrows skip what is folded, and the choice is kept
// for the next start.
func TestNavGroupsFold(t *testing.T) {
	running, done := "running", "done"
	tasks := []heyaapi.Task{
		{ID: 31, Title: "在跑的任务", Status: running, CreatedAt: at(-30)},
		{ID: 17, Title: "做完的任务", Status: "idle", DisplayState: done, CreatedAt: at(-60)},
	}
	h := newTestApp(t, &testAPI{tasks: tasks}, true)
	h.a.navFolds = map[string]bool{} // the App's own start, not the tests' open groups
	file := filepath.Join(t.TempDir(), "nav-folds.json")
	h.a.navFoldsFile = file
	h.waitReady(t)
	tt := h.main(t)
	tt.Frame()
	mustLabel(t, tt, "在跑的任务")
	mustLabel(t, tt, "做完了")
	if !hasLabel(tt, "做完的任务") || !slices.Contains(taskOrder(h), "task:17") {
		t.Fatal("做完了 folded at first, or its rows off the arrows' way")
	}
	if foldedFirst(foldLater) || !foldedFirst(foldWaiting) || !foldedFirst(foldClosed) {
		t.Fatal("稍后 should start open, 在等别的 and 已关闭 folded")
	}
	mustClick(t, tt, "做完了")
	tt.Frame()
	if hasLabel(tt, "做完的任务") || slices.Contains(taskOrder(h), "task:17") {
		t.Fatal("做完了 did not fold, or its rows stay on the arrows' way")
	}
	mustClick(t, tt, "进行中")
	tt.Frame()
	if hasLabel(tt, "在跑的任务") || slices.Contains(taskOrder(h), "task:31") {
		t.Fatal("进行中 did not fold")
	}
	if again := loadNavFolds(file); !again[foldDone] || !again[foldRunning] {
		t.Fatalf("folds not kept: %v", again)
	}
	if _, err := os.Stat(file); err != nil {
		t.Fatal(err)
	}
}

// The foot's dot on 设置 ( 第 1 批): green online, amber on the way, red
// cut off with its word beside the gear.
func TestConnectionLight(t *testing.T) {
	for _, tc := range []struct {
		s    appstate.Snapshot
		want linkLight
	}{
		{appstate.Snapshot{Connection: appstate.Connected}, lightOnline},
		{appstate.Snapshot{Connection: appstate.Connected, Session: appstate.Session{Rotating: true}}, lightOnTheWay},
		{appstate.Snapshot{Connection: appstate.Reconnecting}, lightOnTheWay},
		{appstate.Snapshot{Connection: appstate.Revoked}, lightCut},
		{appstate.Snapshot{Connection: appstate.Incompatible, Note: "后台版本太旧"}, lightCut},
	} {
		if got := connectionLight(tc.s); got != tc.want {
			t.Errorf("%v: %v want %v", tc.s.Connection, got, tc.want)
		}
	}
	a := newAppWith(appstate.Deps{})
	cut := appstate.Snapshot{Connection: appstate.Incompatible, Note: "后台版本太旧，先更新 Heya 后台"}
	tt := ui.NewTester(func(c *ui.Context) { a.connectionLine(c, cut) }, 320, 60)
	tt.Frame()
	mustLabel(t, tt, cut.Note)
	tt = ui.NewTester(func(c *ui.Context) { a.connectionLine(c, appstate.Snapshot{Connection: appstate.Connected}) }, 320, 60)
	tt.Frame()
	if hasLabel(tt, "在线") {
		t.Fatal("the word shows while online")
	}
}

// openAchievement goes 要事 → 成果 → its tab ( 第 1 批: the Review
// group's pages are 成果's now); no tab: 成果's first page.
func openAchievement(t *testing.T, tt *ui.Tester, tab string) {
	t.Helper()
	mustClick(t, tt, "要事")
	tt.Frame()
	mustClick(t, tt, "成果")
	tt.Frame()
	// 成果 with one page has no tabs: it is that page already (the page's
	// own checks fail if it is not).
	if tab != "" && slices.Contains(tt.Texts(), tab) {
		mustClick(t, tt, tab)
		tt.Frame()
	}
}

// The row chosen from elsewhere opens its folded group and Earlier only
// while it is chosen, saving nothing; a click on that heading still folds
// it, and the arrows go on from it.
func TestChosenRowOpensItsGroupOnlyWhileChosen(t *testing.T) {
	tasks := []heyaapi.Task{
		{ID: 31, Title: "在跑的任务", Status: "running", CreatedAt: at(-30)},
		{ID: 17, Title: "做完的任务", Status: "idle", DisplayState: "done", CreatedAt: at(-60)},
		{ID: 18, Title: "另一个做完的", Status: "idle", DisplayState: "done", CreatedAt: at(-70)},
	}
	h := newTestApp(t, &testAPI{tasks: tasks}, true)
	h.a.navFolds = map[string]bool{}
	file := filepath.Join(t.TempDir(), "nav-folds.json")
	h.a.navFoldsFile = file
	h.waitReady(t)
	tt := h.main(t)
	tt.Frame()
	h.a.selectTask(17)
	tt.Frame()
	if !hasLabel(tt, "做完的任务") {
		t.Fatal("the chosen task's group stayed folded")
	}
	if _, err := os.Stat(file); err == nil {
		t.Fatal("a group opened for the chosen row was saved")
	}
	mustClick(t, tt, "做完了")
	tt.Frame()
	if hasLabel(tt, "做完的任务") {
		t.Fatal("the heading did not fold the group of the chosen row")
	}
	tt.Key(0, ui.KeyUp)
	if h.a.sel != taskSel(31) {
		t.Fatalf("up from a folded row went to %q", h.a.sel)
	}
	h.a.selectTask(17)
	tt.Frame()
	mustClick(t, tt, "做完了")
	tt.Frame()
	tt.Key(0, ui.KeyDown) // nothing shown below 做完了: the last row
	if order := h.a.navOrder(h.a.state.Snapshot()); h.a.sel != order[len(order)-1] && h.a.navCurrent() != order[len(order)-1] {
		t.Fatalf("down from a folded row went to %q", h.a.sel)
	}
	h.a.selectTask(18)
	tt.Frame()
	if !hasLabel(tt, "另一个做完的") {
		t.Fatal("a newly chosen row's group stayed folded")
	}
}

// A file that gave ⌘2 to something else keeps all its keys; 今天 moves to ⌘⌥2.
func TestOldShortcutsKeepTheirTwo(t *testing.T) {
	values, err := decodeShortcuts([]byte(`{"english":"CmdOrCtrl+2"}`))
	if err != nil || values["english"] != "CmdOrCtrl+2" || values["today"] != "CmdOrCtrl+Alt+2" {
		t.Fatalf("values %v, err %v", values, err)
	}
	values, err = decodeShortcuts([]byte(`{"english":"CmdOrCtrl+2","search":"CmdOrCtrl+Alt+2","settings":"CmdOrCtrl+Shift+2"}`))
	if err != nil || values["search"] != "CmdOrCtrl+Alt+2" || values["today"] != "CmdOrCtrl+Alt+Shift+2" {
		t.Fatalf("three taken: values %v, err %v", values, err)
	}
	values, err = decodeShortcuts([]byte(`{"english":"CmdOrCtrl+2","search":"CmdOrCtrl+Alt+2","settings":"CmdOrCtrl+Shift+2","highlights":"CmdOrCtrl+Alt+Shift+2"}`))
	if err != nil || values["today"] != "Ctrl+Alt+2" {
		t.Fatalf("four taken: values %v, err %v", values, err)
	}
	if got := shortcutSymbols("CmdOrCtrl+2"); got != "⌘2" {
		t.Fatalf("chip %q", got)
	}
}

// A folded heading and an open one keep their icon in the same place, the
// chevron at the end either way, and the heading lights up under the pointer
//. HEYA_SHOT=<dir>
// keeps nav-fold-light, nav-fold-dark and nav-fold-hover.
func TestNavFoldHeadingsAlign(t *testing.T) {
	tasks := []heyaapi.Task{
		{ID: 31, Title: "在跑的任务", Status: "running", CreatedAt: at(-30)},
		{ID: 17, Title: "做完的任务", Status: "idle", DisplayState: "done", CreatedAt: at(-60)},
		{ID: 23, Title: "等别人的任务", Status: "idle", Column: "waiting", ColumnReason: "scheduled", CreatedAt: at(-50)},
		{ID: 9, Title: "关掉的任务", Status: "closed", CreatedAt: at(-90)},
	}
	h := newTestApp(t, &testAPI{tasks: tasks}, true)
	h.a.navFolds = map[string]bool{}
	h.waitReady(t)
	tt := ui.NewTester(h.a.mainView, 1100, 760)
	tt.Frame()
	tt.Frame()
	running, waiting, closed := mustFind(t, tt, "进行中"), mustFind(t, tt, "在等别的"), mustFind(t, tt, "已关闭")
	if running.X != waiting.X || running.X != closed.X {
		t.Fatalf("headings not aligned: 进行中 x=%v, 在等别的 x=%v, 已关闭 x=%v", running.X, waiting.X, closed.X)
	}
	t.Logf("heading titles at x=%v (open and folded)", running.X)
	dir := os.Getenv("HEYA_SHOT")
	if dir != "" {
		saveShot(t, tt, filepath.Join(dir, "nav-fold-light.png"))
		tt.SetDark(true)
		tt.Frame()
		saveShot(t, tt, filepath.Join(dir, "nav-fold-dark.png"))
		tt.SetDark(false)
		tt.Frame()
	}
	tt.Move(closed.X+closed.W+60, closed.Y+closed.H/2)
	tt.Frame()
	tt.Frame()
	if tt.Cursor() != ui.CursorPointer {
		t.Fatalf("pointer over a fold heading is %v, want the hand", tt.Cursor())
	}
	if dir != "" {
		saveShot(t, tt, filepath.Join(dir, "nav-fold-hover.png"))
	}
	tt.ClickAt(closed.X+closed.W+60, closed.Y+closed.H/2)
	tt.Frame()
	mustLabel(t, tt, "关掉的任务")
	if again := mustFind(t, tt, "已关闭"); again.X != running.X {
		t.Fatalf("opened 已关闭 moved to x=%v", again.X)
	}
}
