package main

import (
	"slices"
	"testing"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
)

// mustSwitch finds a switch by its name and fails when there is none.
func mustSwitch(t *testing.T, tt *ui.Tester, name string) ui.AccessInfo {
	t.Helper()
	sw, ok := tt.AccessByRole(ui.RoleSwitch, name)
	if !ok {
		t.Fatalf("no switch %q: %q", name, tt.Texts())
	}
	return sw
}

func clickSwitch(tt *ui.Tester, sw ui.AccessInfo) {
	tt.ClickAt(sw.Bounds.X+sw.Bounds.W/2, sw.Bounds.Y+sw.Bounds.H/2)
	tt.Frame()
}

// TestRuleSwitchesOnDivision: 分工 has the 通用规则 card ( ④a, 需求屏 8)
// with the review guard and the connected computer's two switches, above the
// owner's 规则 block; entering 分工 reads the switches, and flipping one
// writes POST /api/settings/switches.
func TestRuleSwitchesOnDivision(t *testing.T) {
	api := divisionFixture()
	api.switchesValue = heyaapi.SettingsSwitches{Machine: "Test Mac"}
	h := readyTeam(t, api)
	h.a.switches = switchesForm{} // only 分工 reads them here, not 通用
	tt := teamTester(h)
	showAgentSegment(h.a, tt, agentSegDivision)
	tt.Frame()
	card, rules := mustFind(t, tt, "通用规则"), mustFind(t, tt, "规则")
	if rules.Y <= card.Y {
		t.Fatalf("the switches card comes before the rules: %v %v", card, rules)
	}
	for _, text := range []string{"默认都关。", "这台电脑：Test Mac（仅影响当前连接的电脑）"} {
		mustFind(t, tt, text)
	}
	guard, handsoff, privacy := mustSwitch(t, tt, "换一家公司检查"), mustSwitch(t, tt, "主导不动手"), mustSwitch(t, tt, "隐私遮罩")
	if !(guard.Bounds.Y < handsoff.Bounds.Y && handsoff.Bounds.Y < privacy.Bounds.Y) || !guard.Checked || handsoff.Checked || privacy.Checked {
		t.Fatalf("rows: %+v %+v %+v", guard, handsoff, privacy)
	}
	if handsoff.Disabled || privacy.Disabled {
		t.Fatal("loaded switches should take input")
	}
	clickSwitch(tt, handsoff)
	clickSwitch(tt, mustSwitch(t, tt, "隐私遮罩"))
	api.mu.Lock()
	saves := slices.Clone(api.switchesSaves)
	api.mu.Unlock()
	if !slices.Equal(saves, []string{`{"handsoff":true}`, `{"privacyMask":true}`}) {
		t.Fatalf("writes %v", saves)
	}
	if !mustSwitch(t, tt, "主导不动手").Checked || !mustSwitch(t, tt, "隐私遮罩").Checked {
		t.Fatal("switches did not take the answer")
	}
	// No guard call went out for the machine switches.
	d := api.teamData()
	d.mu.Lock()
	calls := slices.Clone(d.calls)
	d.mu.Unlock()
	if len(calls) != 0 {
		t.Fatalf("team calls %v", calls)
	}
}

// TestRuleSwitchesFailedRead: when the switches cannot be read the two rows
// are grey, the card says so and 重试 reads them again.
func TestRuleSwitchesFailedRead(t *testing.T) {
	api := divisionFixture()
	api.switchesValue = heyaapi.SettingsSwitches{Machine: "Test Mac", Handsoff: true}
	api.switchesFail = true
	h := readyTeam(t, api)
	h.a.switches = switchesForm{}
	tt := teamTester(h)
	showAgentSegment(h.a, tt, agentSegDivision)
	tt.Frame()
	if !h.a.switches.failed {
		t.Fatal("the read should have failed")
	}
	for _, name := range []string{"主导不动手", "隐私遮罩"} {
		if !mustSwitch(t, tt, name).Disabled {
			t.Fatalf("%s should be grey", name)
		}
	}
	if mustSwitch(t, tt, "换一家公司检查").Disabled {
		t.Fatal("the guard comes from the team answer and still works")
	}
	mustFind(t, tt, "读取或保存失败，请重试。")
	api.mu.Lock()
	api.switchesFail = false
	api.mu.Unlock()
	mustClick(t, tt, "重试")
	tt.Frame()
	sw := mustSwitch(t, tt, "主导不动手")
	if sw.Disabled || !sw.Checked || tt.HasText("读取或保存失败，请重试。") {
		t.Fatalf("retry did not read: %+v %q", sw, tt.Texts())
	}
	mustFind(t, tt, "这台电脑：Test Mac（仅影响当前连接的电脑）")
}
