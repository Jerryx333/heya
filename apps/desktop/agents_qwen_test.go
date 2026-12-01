package main

import (
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

// Qwen Code in the add panel walks the friend through install → sign in → 添加 ( 第 2 步);
// an added copy whose version has no verified read-only run says it can only take change jobs.
func TestAgentsConnectQwenStates(t *testing.T) {
	api := agentsFixture()
	yes, no := true, false
	qwen := heyaapi.AgentRow{ID: "qwen-code", Label: "Qwen Code", Installed: &no,
		InstallHint: "npm install -g @qwen-code/qwen-code", LoginHint: "在终端运行 qwen，按提示登录"}
	set := func(change func(*heyaapi.AgentRow)) {
		d := api.agentsData()
		d.mu.Lock()
		defer d.mu.Unlock()
		row := qwen
		change(&row)
		d.page.Connectable = []heyaapi.AgentRow{row}
	}
	set(func(*heyaapi.AgentRow) {})
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegAgents)
	open := func() {
		h.a.state.RefreshAgents(h.a.context())
		h.a.agentsAdding = true
		tt.Frame()
		tt.Frame()
	}
	open()
	mustLabel(t, tt, "npm install -g @qwen-code/qwen-code")
	saveConnectShot(t, tt, "mac-qwen-install")

	set(func(r *heyaapi.AgentRow) { r.Installed = &yes; r.Version = "0.28.6"; r.SignedIn = &no })
	open()
	mustLabel(t, tt, "在终端运行 qwen，按提示登录")
	saveConnectShot(t, tt, "mac-qwen-signin")

	set(func(r *heyaapi.AgentRow) {
		r.Installed = &yes
		r.Version = "1.0.0"
		r.VersionError = "unsupported-version"
		r.SignedIn = &yes
	})
	open()
	mustLabel(t, tt, "Qwen Code 需要 0.28.0 或以上、低于 1.0.0 的正式版。")

	set(func(r *heyaapi.AgentRow) {
		r.Installed = &yes
		r.Version = "0.28.6"
		r.SignedIn = &yes
		r.ReadOnlyOK = true
	})
	open()
	saveConnectShot(t, tt, "mac-qwen-ready")
	mustClick(t, tt, "添加")
	waitFor(t, func() bool {
		a := api.accounts()
		a.mu.Lock()
		defer a.mu.Unlock()
		return len(a.added) == 1
	})
	if got := api.accounts().added[0]; got.Kind != "tool" || got.Tool != "qwen-code" {
		t.Fatalf("added %+v", got)
	}

	// Added, but this version's read-only run is not verified: the card says so.
	set(func(r *heyaapi.AgentRow) {})
	d := api.agentsData()
	d.mu.Lock()
	d.page.Connectable = nil
	d.page.Agents = append(d.page.Agents, heyaapi.AgentRow{ID: "qwen-code", Label: "Qwen Code", On: true, Installed: &yes,
		Accounts: []heyaapi.AgentAccount{{ID: "local", ToolAccount: "local", Label: "Qwen Code", Cost: "free", On: true,
			Models: []heyaapi.AgentModel{{ID: "@default", Label: "工具默认", On: true}}}}})
	d.mu.Unlock()
	h.a.agentsAdding = false
	h.a.state.RefreshAgents(h.a.context())
	tt.Frame()
	h.a.agentsTool = "qwen-code"
	tt.Frame()
	tt.Frame()
	mustLabel(t, tt, "这个版本还没核实只读跑法，只能派活，不能做把关或查资料。")
	saveConnectShot(t, tt, "mac-qwen-dispatch-only")
}

func TestAgentsConnectOpenCode(t *testing.T) {
	api := agentsFixture()
	yes := true
	d := api.agentsData()
	d.mu.Lock()
	d.page.Connectable = []heyaapi.AgentRow{{
		ID: "opencode", Label: "OpenCode", Installed: &yes, SignedIn: &yes,
		InstallHint: "npm install -g opencode-ai", LoginHint: "免费模型不用登录",
		DispatchRange: ">=1.19.0 <2.0.0", VersionError: "too-old",
	}}
	d.mu.Unlock()
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegAgents)
	h.a.agentsAdding = true
	tt.Frame()
	tt.Frame()
	mustLabel(t, tt, "OpenCode 需要 1.19.0 或以上、低于 2.0.0 的正式版。")

	d.mu.Lock()
	d.page.Connectable[0].VersionError = ""
	d.page.Connectable[0].Version = "1.19.5"
	d.mu.Unlock()
	h.a.state.RefreshAgents(h.a.context())
	tt.Frame()
	tt.Frame()
	mustClick(t, tt, "添加")
	a := api.accounts()
	waitFor(t, func() bool {
		a.mu.Lock()
		defer a.mu.Unlock()
		return len(a.added) == 1
	})
	a.mu.Lock()
	defer a.mu.Unlock()
	if got := a.added[0]; got.Kind != "tool" || got.Tool != "opencode" {
		t.Fatalf("added %+v", got)
	}
}

// The App kinds ( 第 3 步): not installed says install and sign in; installed shows 添加, which
// runs a test task first; 豆包 says it only writes text; a failed test says why.
func TestAgentsConnectApps(t *testing.T) {
	api := agentsFixture()
	yes, no := true, false
	rows := []heyaapi.AgentRow{
		{ID: "workbuddy", Label: "WorkBuddy", Kind: "app", InstallHint: "安装 WorkBuddy AI 并登录", Installed: &yes, Version: "5.9.4", ReadOnlyOK: true},
		{ID: "qoder", Label: "Qoder", Kind: "app", InstallHint: "安装 Qoder 并登录", Installed: &yes, Version: "0.6.0"},
		{ID: "doubao", Label: "豆包", Kind: "app", InstallHint: "安装豆包并登录", Installed: &no},
		// On Windows the backend marks the tools it does not support; they are listed with nothing to add.
		{ID: "opencode", Label: "OpenCode", Unsupported: true, InstallHint: "npm install -g opencode-ai"},
	}
	d := api.agentsData()
	d.mu.Lock()
	d.page.Connectable = rows
	d.mu.Unlock()
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegAgents)
	h.a.state.RefreshAgents(h.a.context())
	h.a.agentsAdding = true
	tt.Frame()
	tt.Frame()
	for _, text := range []string{"WorkBuddy", "Qoder", "这个版本还没核实只读，只能派活", "只出文字，不看仓库", "先安装 豆包 并登录", "OpenCode · Windows 上暂不支持"} {
		mustLabel(t, tt, text)
	}
	saveConnectShot(t, tt, "mac-apps-connect")
	api.accounts().err = &heyaapi.AccountError{Code: "login_required", Message: "请先在 App 登录。"}
	mustClick(t, tt, "WorkBuddy")
	waitFor(t, func() bool {
		a := api.accounts()
		a.mu.Lock()
		defer a.mu.Unlock()
		return len(a.added) == 1
	})
	if got := api.accounts().added[0]; got.Kind != "tool" || got.Tool != "workbuddy" {
		t.Fatalf("added %+v", got)
	}
	waitFor(t, func() bool { tt.Frame(); return h.a.state.AccountsView().Working == "" })
	tt.Frame()
	mustLabel(t, tt, "请先在 App 登录。")
	saveConnectShot(t, tt, "mac-apps-failed")
}
