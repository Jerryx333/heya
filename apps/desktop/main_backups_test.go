package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
)

// Main's backups ( ④c1): the 主 Agent row adds, reorders and removes backups as a lane does, and each
// change goes out as PUT /app/agents/team with mainBackups alone.
func TestAgentsMainBackupsAddOrderRemove(t *testing.T) {
	api := agentsFixture()
	h, tt := readyAgents(t, api)
	now := time.Date(2026, 11, 21, 9, 0, 0, 0, time.UTC)
	h.a.now = func() time.Time { return now }
	showAgentSegment(h.a, tt, agentSegDivision)
	openBackupMenu(h.a, tt, "main")
	pickSteps3(t, tt, "其他", "资料模型")
	waitAgents(t, h)
	tt.Frame()
	// They take effect at once: said so, for a few seconds only.
	mustLabel(t, tt, "已保存，主 Agent 掉线时按这个顺序换")
	now = now.Add(mainBackupsSavedFor)
	tt.Frame()
	if hasLabel(tt, "已保存，主 Agent 掉线时按这个顺序换") {
		t.Fatal("the saved note stays")
	}
	mustClick(t, tt, "添加备用")
	tt.Frame()
	// Main itself (示例模型 · 高) is not offered.
	pickSteps3(t, tt, "OpenAI", "示例模型") // 高 is main, max is paused: 低 is the one tier left, picked at once
	waitAgents(t, h)
	tt.Frame()
	dragBackup(t, tt, backupName(t, h.a, "main", 1), -1)
	waitAgents(t, h)
	tt.Frame()
	mustClick(t, tt, "主 Agent备用 2：删除")
	waitAgents(t, h)
	tt.Frame()
	d := api.agentsData()
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.bodies) != 4 {
		t.Fatal(d.bodies)
	}
	other := heyaapi.AgentPick{Agent: "other", Account: "free", Model: "lookup"}
	low := heyaapi.AgentPick{Agent: "codex", Account: "sub", Model: "model", Effort: "low"}
	want := [][]heyaapi.AgentPick{{other}, {other, low}, {low, other}, {low}}
	for i, body := range d.bodies {
		if body.Main != nil || body.Lanes != nil || body.MainBackups == nil || len(*body.MainBackups) != len(want[i]) {
			t.Fatal(i, body)
		}
		for j, pick := range want[i] {
			if (*body.MainBackups)[j] != pick {
				t.Fatal(i, *body.MainBackups)
			}
		}
	}
}

// openBackupMenu opens a lane's add menu (every lane that takes backups says 添加备用, so clicking the words is ambiguous).
func openBackupMenu(a *App, tt *ui.Tester, lane string) {
	*a.agentMenu("backup:" + lane) = true
	tt.Frame()
}

// A main Agent picked from its backups leaves them, the rest in order.
func TestAgentsMainFromBackupLeavesBackups(t *testing.T) {
	api := agentsFixture()
	other := heyaapi.AgentPick{Agent: "other", Account: "free", Model: "lookup"}
	low := heyaapi.AgentPick{Agent: "codex", Account: "sub", Model: "model", Effort: "low"}
	api.agentsData().page.Team.MainBackups = []heyaapi.AgentPick{low, other}
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegDivision)
	mustClick(t, tt, "更换主 Agent首选")
	tt.Frame()
	pickSteps3(t, tt, "示例模型", "低")
	waitAgents(t, h)
	d := api.agentsData()
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.bodies) != 1 || d.bodies[0].Main == nil || *d.bodies[0].Main != low || d.bodies[0].MainBackups == nil || len(*d.bodies[0].MainBackups) != 1 || (*d.bodies[0].MainBackups)[0] != other {
		t.Fatal(d.bodies)
	}
}

// A metered pick in main's backup menu says Heya asks before it takes over; a lane's menu does not.
func TestAgentsMainBackupMeteredNote(t *testing.T) {
	api := agentsFixture()
	api.agentsData().page.Agents[1].Accounts[0].Cost = "metered"
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegDivision)
	note := "按量付费，接手前会问你"
	shows := func() bool {
		for _, text := range tt.Texts() {
			if strings.Contains(text, note) {
				return true
			}
		}
		return false
	}
	openBackupMenu(h.a, tt, "change")
	mustClick(t, tt, "其他")
	tt.Frame()
	if shows() {
		t.Fatal("a lane's backup menu says it", tt.Texts())
	}
	*h.a.agentMenu("backup:change") = false
	openBackupMenu(h.a, tt, "main")
	mustClick(t, tt, "其他")
	tt.Frame()
	if !shows() {
		t.Fatal(tt.Texts())
	}
}

// A pick whose account is not private says, in main's backup menu only, that it never takes over by itself
// ( ④c2); a private one does not.
func TestAgentsMainBackupNotPrivateNote(t *testing.T) {
	api := agentsFixture()
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegDivision)
	note := "不是私密的，掉线时不会自动接手"
	shows := func() bool {
		for _, text := range tt.Texts() {
			if strings.Contains(text, note) {
				return true
			}
		}
		return false
	}
	openBackupMenu(h.a, tt, "change")
	mustClick(t, tt, "其他")
	tt.Frame()
	if shows() {
		t.Fatal("a lane's backup menu says it", tt.Texts())
	}
	*h.a.agentMenu("backup:change") = false
	openBackupMenu(h.a, tt, "main")
	mustClick(t, tt, "其他") // 资料工具's free account is not private
	tt.Frame()
	if !shows() {
		t.Fatal(tt.Texts())
	}
	private := agentsFixture()
	private.agentsData().page.Agents[1].Accounts[0].Private = true
	h, tt = readyAgents(t, private)
	showAgentSegment(h.a, tt, agentSegDivision)
	openBackupMenu(h.a, tt, "main")
	mustClick(t, tt, "其他")
	tt.Frame()
	if shows() {
		t.Fatal("a private one says it", tt.Texts())
	}
}

// The 分工 segment, light, with main's two backups showing (one metered); HEYA_SHOT names the folder.
func TestAgentsMainBackupsShot(t *testing.T) {
	api := agentsShotFixture()
	d := api.agentsData()
	d.page.Team.MainBackups = []heyaapi.AgentPick{
		{Agent: "codex", Account: "chatgpt", Model: "gpt-6.1", Effort: "high"},
		{Agent: "claude-code", Account: "api", Model: "claude-opus-5-5", Effort: "medium"},
	}
	h, _ := readyAgents(t, api)
	h.a.settingsTab = tabAIs
	h.a.agentsSeg, h.a.agentsTool = agentSegDivision, ""
	h.a.aiManaging = false
	tt := ui.NewTester(h.a.settingsView, 1200, 1000)
	tt.SetDark(false)
	tt.Frame()
	mustLabel(t, tt, "主 Agent备用 2：删除")
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		if err := os.MkdirAll(dir, 0755); err != nil {
			t.Fatal(err)
		}
		saveShot(t, tt, filepath.Join(dir, "agents-division-main-backups-zh-Hans-light.png"))
	}
}
