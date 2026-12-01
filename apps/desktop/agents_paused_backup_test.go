package main

import (
	"context"
	"testing"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

//  a paused backup already in a lane is shown as paused on its own row, and choosing another
// first choice is not refused because of it.
func TestAgentsPausedBackupIsTaggedOnItsRow(t *testing.T) {
	api := agentsFixture()
	paused := heyaapi.AgentPick{Agent: "codex", Account: "sub", Model: "paused", Effort: "low"}
	plan := api.agentsData().page.Team.Hand["change"]
	plan.Backups = append(plan.Backups, paused)
	api.agentsData().page.Team.Hand["change"] = plan
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegDivision)
	tt.Frame()
	tags := 0
	for _, text := range tt.Texts() {
		if text == "暂停了" {
			tags++
		}
	}
	// Three backups (资料模型, 示例模型 · 低, 暂停模型 · 低): only the paused one says so.
	if tags != 1 {
		t.Fatal(tags, tt.Texts())
	}
}

// A refusal shows the backend's words above the lanes; the next first choice that saves clears them, and the
// tier chosen goes out and reads back as chosen.
func TestAgentsRefusalClearsAndTierSaves(t *testing.T) {
	api := agentsFixture()
	d := api.agentsData()
	refusal := "改东西的「示例模型」现在暂停了，恢复后再用，或换一个"
	d.putErr = &heyaapi.Error{Status: 422, Code: refusal}
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegDivision)
	mustClick(t, tt, "更换改东西首选")
	tt.Frame()
	pickSteps3(t, tt, "示例模型", "低")
	waitAgents(t, h)
	tt.Frame()
	mustLabel(t, tt, refusal)

	d.mu.Lock()
	d.putErr = nil
	d.mu.Unlock()
	mustClick(t, tt, "更换改东西首选")
	tt.Frame()
	pickSteps3(t, tt, "示例模型", "低")
	waitAgents(t, h)
	tt.Frame()
	if hasLabel(tt, refusal) {
		t.Fatal("the refusal stays after a save went through", tt.Texts())
	}
	mustLabel(t, tt, "接口工具 · 接口账号 · 接口模型 · 低")
	d.mu.Lock()
	defer d.mu.Unlock()
	low := heyaapi.AgentPick{Agent: "codex", Account: "sub", Model: "model", Effort: "low"}
	last := d.bodies[len(d.bodies)-1]
	if len(d.bodies) != 2 || last.Main != nil || last.Lanes["change"].Primary.Pick == nil || *last.Lanes["change"].Primary.Pick != low {
		t.Fatal(d.bodies)
	}
	// 示例模型 · 低 was a backup: promoting it leaves the other backup only.
	if backups := last.Lanes["change"].Backups; len(backups) != 1 || backups[0].Agent != "other" {
		t.Fatal(backups)
	}
}

//: with 「换一家公司检查」 on, 做完把关 entries the backend lists as 改东西's maker  say they are skipped when
// their turn comes (the first choice and a backup); with it off, nothing says so.
func TestAgentsCheckSameMakerNote(t *testing.T) {
	api := agentsFixture()
	d := api.agentsData()
	other := heyaapi.AgentPick{Agent: "other", Account: "free", Model: "lookup"}
	low := heyaapi.AgentPick{Agent: "codex", Account: "sub", Model: "model", Effort: "low"}
	d.page.Team.Hand["check"] = heyaapi.AgentLane{Primary: heyaapi.AgentAssignment{Kind: "pick", Pick: &other}, Backups: []heyaapi.AgentPick{low}}
	d.page.CheckSameMaker = []string{other.Key(), low.Key()}
	api.teamData().policy.Guards["cross-vendor-review"] = true
	h, tt := readyAgents(t, api)
	h.a.state.RefreshTeam(context.Background())
	showAgentSegment(h.a, tt, agentSegDivision)
	tt.Frame()
	// 改东西 is a model here, so the note names it: the dispatch compares with who wrote.
	note := "和改东西的「接口工具 · 接口账号 · 接口模型 · 高」同一家，开着「换一家公司检查」时轮到它会跳过"
	count := func() int {
		n := 0
		for _, text := range tt.Texts() {
			if text == note {
				n++
			}
		}
		return n
	}
	if count() != 2 {
		t.Fatal(count(), tt.Texts())
	}
	sw, ok := tt.AccessByRole(ui.RoleSwitch, "换一家公司检查")
	if !ok || !sw.Checked {
		t.Fatalf("%v %+v", ok, sw)
	}
	tt.ClickAt(sw.Bounds.X+sw.Bounds.W/2, sw.Bounds.Y+sw.Bounds.H/2)
	h.waitUntil(t, "换一家检查关掉", func(s appstate.Snapshot) bool {
		return !s.Team.Busy && s.Team.Policy != nil && !s.Team.Policy.Guards["cross-vendor-review"]
	})
	tt.Frame()
	if count() != 0 {
		t.Fatal("the note stays with the switch off", tt.Texts())
	}
}

//: main doing 改东西 itself, the note says main.
func TestAgentsCheckSameMakerNoteMainWrites(t *testing.T) {
	page := agentsFixture().agentsData().page
	page.Team.Hand["change"] = heyaapi.AgentLane{Primary: heyaapi.AgentAssignment{Kind: "self"}}
	if got := checkSameMakerNote(page); got != "和主 Agent 同一家（改东西由它自己做），开着「换一家公司检查」时轮到它会跳过" {
		t.Fatal(got)
	}
}
