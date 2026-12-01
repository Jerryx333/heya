package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// The division's backups: always shown, numbered,
// up / down / delete as named icon buttons, and 添加备用 said once per lane even with none yet.
// HEYA_SHOT=<dir> saves none / one / many, light and dark.
func TestAgentsBackupChain(t *testing.T) {
	codex := heyaapi.AgentPick{Agent: "codex", Account: "chatgpt", Model: "gpt-6.1", Effort: "high"}
	deep := heyaapi.AgentPick{Agent: "pi", Account: "deepseek", Model: "deepseek-v4-1", Effort: "high"}
	xhz := heyaapi.AgentPick{Agent: "pi", Account: "xhz", Model: "sn-sensenova-6-8-flash", Effort: "high"}
	for _, v := range []struct {
		name         string
		main, change []heyaapi.AgentPick
	}{
		{"none", nil, nil},
		{"one", []heyaapi.AgentPick{codex}, nil},
		{"many", []heyaapi.AgentPick{codex, deep, xhz}, []heyaapi.AgentPick{codex, deep}},
	} {
		for _, dark := range []bool{false, true} {
			api := agentsShotFixture()
			d := api.agentsData()
			d.page.Team.MainBackups = v.main
			change := d.page.Team.Hand["change"]
			change.Backups = v.change
			d.page.Team.Hand["change"] = change
			h, _ := readyAgents(t, api)
			h.a.now = func() time.Time { return time.Date(2026, 11, 17, 9, 0, 0, 0, time.FixedZone("WIB", 7*3600)) }
			h.a.settingsTab, h.a.aiManaging = tabAIs, false
			h.a.agentsSeg, h.a.agentsTool = agentSegDivision, ""
			tt := ui.NewTester(h.a.settingsView, 1200, 1000)
			tt.SetDark(dark)
			tt.Frame()
			if dir := os.Getenv("HEYA_SHOT"); dir != "" {
				if err := os.MkdirAll(dir, 0755); err != nil {
					t.Fatal(err)
				}
				saveShot(t, tt, filepath.Join(dir, "division-"+v.name+"-"+map[bool]string{false: "light", true: "dark"}[dark]+".png"))
			}
			// One 添加备用 per lane that takes backups (主 Agent, 改东西), none on the lanes the main agent does itself.
			adds := 0
			for _, text := range tt.Texts() {
				if text == locales.AgentsAddBackup() {
					adds++
				}
			}
			if adds != 2 {
				t.Errorf("%s: 添加备用 shown %d times, want 2: %q", v.name, adds, tt.Texts())
			}
			for lane, picks := range map[string][]heyaapi.AgentPick{locales.AgentsMain(): v.main, locales.AgentsChange(): v.change} {
				for i := range picks {
					mustLabel(t, tt, locales.AgentsBackupAction(lane, i+1, locales.CommonDelete()))
					// Reordered by dragging: no up / down buttons on the row.
					for _, action := range []string{locales.AgentsUp(), locales.AgentsDown()} {
						if hasLabel(tt, locales.AgentsBackupAction(lane, i+1, action)) {
							t.Errorf("%s: %s still a button", v.name, locales.AgentsBackupAction(lane, i+1, action))
						}
					}
				}
				mustLabel(t, tt, locales.AgentsShowBackups(lane))
				if len(picks) > 0 {
					mustLabel(t, tt, locales.AgentsBackups(len(picks)))
				}
			}
		}
	}
}

// The add-a-backup menu opens under its button and within the window, in a window as small as the
// owner's (: it flew up over the lane and was cut off at the top).
func TestAgentsBackupMenuFitsBelow(t *testing.T) {
	api := agentsShotFixture()
	d := api.agentsData()
	d.page.Team.MainBackups = []heyaapi.AgentPick{
		{Agent: "codex", Account: "chatgpt", Model: "gpt-6.1", Effort: "high"},
		{Agent: "pi", Account: "deepseek", Model: "deepseek-v4-1", Effort: "high"},
	}
	h, _ := readyAgents(t, api)
	h.a.now = func() time.Time { return time.Date(2026, 11, 17, 9, 0, 0, 0, time.FixedZone("WIB", 7*3600)) }
	h.a.settingsTab, h.a.aiManaging = tabAIs, false
	h.a.agentsSeg, h.a.agentsTool = agentSegDivision, ""
	const height = 690
	tt := ui.NewTester(h.a.settingsView, 980, height)
	tt.Frame()
	// Each lane's add button, the lowest one too: opened by a click, under its button, all of it in the window.
	for _, lane := range []string{locales.AgentsMain(), locales.AgentsChange()} {
		tt = ui.NewTester(h.a.settingsView, 980, height)
		tt.Frame()
		mustClick(t, tt, locales.AgentsShowBackups(lane))
		for i := 0; i < 4; i++ {
			tt.Frame()
		}
		menuFitsUnder(t, tt, lane, height)
		if lane == locales.AgentsChange() {
			if dir := os.Getenv("HEYA_SHOT"); dir != "" {
				saveShot(t, tt, filepath.Join(dir, "division-add-menu-low.png"))
			}
		}
		tt.Key(0, ui.KeyEscape)
		tt.Frame()
	}
	tt = ui.NewTester(h.a.settingsView, 980, height)
	tt.Frame()
	mustClick(t, tt, locales.AgentsShowBackups(locales.AgentsMain()))
	tt.Frame()
	tt.Frame()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "division-add-menu.png"))
	}
}

// menuFitsUnder checks the open menu starts under the lane's add button and ends inside the window.
func menuFitsUnder(t *testing.T, tt *ui.Tester, lane string, height float32) {
	t.Helper()
	button, ok := tt.Find(locales.AgentsShowBackups(lane))
	if !ok {
		t.Fatal(tt.Texts())
	}
	first, ok := tt.Find(locales.ModelPickerFind())
	if !ok {
		t.Fatal(tt.Texts())
	}
	last, ok := tt.Find(locales.AiConnectLocal())
	if !ok {
		t.Fatal(tt.Texts())
	}
	if first.Y < button.Y+button.H || last.Y+last.H > height {
		t.Errorf("%s: menu from %.0f to %.0f, button ends at %.0f, window %.0f tall", lane, first.Y, last.Y+last.H, button.Y+button.H, height)
	}
}

// backupName is what a lane's backup row says, read from the page shown.
func backupName(t *testing.T, a *App, lane string, i int) string {
	t.Helper()
	page := a.state.AgentsView().Page
	return agentPickLabel(*page, agentLanePlan(*page, lane).Backups[i])
}

// dragBackup presses a backup row by its name and drags it rows down (up when negative), in steps.
func dragBackup(t *testing.T, tt *ui.Tester, name string, rows int) {
	t.Helper()
	at, ok := tt.Find(name)
	if !ok {
		t.Fatalf("no row %q: %q", name, tt.Texts())
	}
	x, y := at.X+at.W/2, at.Y+at.H/2
	tt.Press(x, y)
	tt.Frame()
	const step = 8
	for moved := float32(0); moved < float32(abs(rows))*41; moved += step {
		if rows > 0 {
			y += step
		} else {
			y -= step
		}
		tt.Move(x, y)
		tt.Frame()
	}
	tt.Release(x, y)
	tt.Frame()
}

func abs(n int) int {
	if n < 0 {
		return -n
	}
	return n
}

// moveBackupByMenu chooses item from a backup row's right-click menu.
func moveBackupByMenu(t *testing.T, tt *ui.Tester, name, item string) {
	t.Helper()
	if err := tt.RightClick(name); err != nil {
		t.Fatalf("right click %q: %v", name, err)
	}
	if err := tt.ChooseMenuItem(item); err != nil {
		t.Fatalf("menu %q: %v, has %q", item, err, tt.Menu())
	}
	tt.Frame()
}

// Dragging the first of three backups two rows down saves it last; mid-drag the others make room.
func TestAgentsBackupDragTwoRows(t *testing.T) {
	api := agentsShotFixture()
	codex := heyaapi.AgentPick{Agent: "codex", Account: "chatgpt", Model: "gpt-6.1", Effort: "high"}
	deep := heyaapi.AgentPick{Agent: "pi", Account: "deepseek", Model: "deepseek-v4-1", Effort: "high"}
	xhz := heyaapi.AgentPick{Agent: "pi", Account: "xhz", Model: "sn-sensenova-6-8-flash", Effort: "high"}
	api.agentsData().page.Team.MainBackups = []heyaapi.AgentPick{codex, deep, xhz}
	h, _ := readyAgents(t, api)
	h.a.settingsTab, h.a.aiManaging = tabAIs, false
	h.a.agentsSeg, h.a.agentsTool = agentSegDivision, ""
	tt := ui.NewTester(h.a.settingsView, 1200, 1000)
	tt.Frame()
	name := backupName(t, h.a, "main", 0)
	at, _ := tt.Find(name)
	x, y := at.X+at.W/2, at.Y+at.H/2
	tt.Press(x, y)
	tt.Frame()
	for i := 0; i < 11; i++ {
		y += 6
		tt.Move(x, y)
		tt.Frame()
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "division-dragging.png"))
	}
	if h.a.backupDrag == nil || h.a.backupDrag.target(3) != 2 {
		t.Fatalf("mid-drag: %+v", h.a.backupDrag)
	}
	tt.Release(x, y)
	tt.Frame()
	waitAgents(t, h)
	tt.Frame()
	d := api.agentsData()
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.bodies) != 1 || d.bodies[0].MainBackups == nil || !slices.Equal(*d.bodies[0].MainBackups, []heyaapi.AgentPick{deep, xhz, codex}) {
		t.Fatalf("saved %+v", d.bodies)
	}
}
