package main

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// The fake heya's accounts (GET /api/accounts) and what it was asked to do.
type fakeAccounts struct {
	mu      sync.Mutex
	list    heyaapi.AccountsResponse
	actions []string
	added   []heyaapi.NewAccount
	err     error
	readErr error         // GET /api/accounts fails
	gate    chan struct{} // the next read waits for it
	reads   int
}

var accountsOf sync.Map // *testAPI -> *fakeAccounts

func (f *testAPI) accounts() *fakeAccounts {
	v, _ := accountsOf.LoadOrStore(f, &fakeAccounts{list: heyaapi.AccountsResponse{Accounts: []heyaapi.Account{}}})
	return v.(*fakeAccounts)
}
func (f *testAPI) Accounts(context.Context) (heyaapi.AccountsResponse, error) {
	a := f.accounts()
	a.mu.Lock()
	a.reads++
	gate := a.gate
	a.gate = nil
	a.mu.Unlock()
	if gate != nil {
		<-gate
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.readErr != nil {
		return heyaapi.AccountsResponse{}, a.readErr
	}
	return a.list, nil
}
func (f *testAPI) AddAccount(_ context.Context, account heyaapi.NewAccount) (string, error) {
	a := f.accounts()
	a.mu.Lock()
	defer a.mu.Unlock()
	a.added = append(a.added, account)
	if a.err != nil {
		return "", a.err
	}
	if account.Local {
		a.list.Local = append([]heyaapi.LocalCLI(nil), a.list.Local...)
		for i := range a.list.Local {
			if a.list.Local[i].Kind == account.Kind {
				a.list.Local[i].Added = true
			}
		}
	}
	return account.Kind, nil
}
func (f *testAPI) AccountAction(_ context.Context, name, action string) error {
	a := f.accounts()
	a.mu.Lock()
	defer a.mu.Unlock()
	a.actions = append(a.actions, action+":"+name)
	return a.err
}

func (f *testAPI) RenameAccount(_ context.Context, name, label string) error {
	a := f.accounts()
	a.mu.Lock()
	defer a.mu.Unlock()
	a.actions = append(a.actions, "rename:"+name+"="+label)
	return nil
}

func (f *testAPI) InstallDispatch(context.Context) error {
	a := f.accounts()
	a.mu.Lock()
	defer a.mu.Unlock()
	a.actions = append(a.actions, "install")
	return nil
}

func (a *fakeAccounts) asked() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]string(nil), a.actions...)
}

// Account management lives under AI; adding a source retains the old flow.
func TestAccountsTabWithoutAccounts(t *testing.T) {
	api := &testAPI{}
	fillAgentsFromLegacy(api)
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.settingsTab = tabAIs
	h.a.aiManaging = true
	h.a.selectSettings()
	h.waitUntil(t, "账号列表", func(s appstate.Snapshot) bool {
		return h.a.state.AccountsView().List != nil && s.Team.AIs != nil && h.a.state.AgentsView().Page != nil
	})
	tt := h.settings(t)
	mustLabel(t, tt, "Agent")
	mustClick(t, tt, "看Agent") // 供应商 is the AI page's first segment now
	tt.Frame()
	mustLabel(t, tt, "＋ 添加账号")
	mustClick(t, tt, "＋ 添加账号")
	tt.Frame()
	mustClick(t, tt, "ChatGPT 订阅")
	tt.Frame()
	h.a.accountForm.chatgptName = "  工作号 "
	mustClick(t, tt, "登录")
	waitFor(t, func() bool {
		a := api.accounts()
		a.mu.Lock()
		defer a.mu.Unlock()
		return len(a.added) == 1 && a.added[0] == (heyaapi.NewAccount{Kind: "chatgpt", Label: "工作号"})
	})
	if label := freeAccountLabel(&heyaapi.AccountsResponse{Accounts: []heyaapi.Account{{Label: "Kimi"}, {Label: "Kimi 2"}}}, "Kimi"); label != "Kimi 3" {
		t.Fatal(label)
	}
}

func TestAccountsTabCardsAndChanges(t *testing.T) {
	api := &testAPI{}
	yes := true
	api.accounts().list = heyaapi.AccountsResponse{Configured: true, Accounts: []heyaapi.Account{
		{Name: "work", Kind: "chatgpt", Label: "工作", SignedIn: &yes, Seats: []heyaapi.AccountSeat{{Name: "cx", Label: "示例模型"}}, Main: true},
		{Name: "personal", Kind: "chatgpt", Label: "个人"},
	}}
	fillAgentsFromLegacy(api)
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.settingsTab = tabAIs
	h.a.aiManaging = true
	h.a.selectSettings()
	h.waitUntil(t, "账号列表", func(s appstate.Snapshot) bool {
		return h.a.state.AccountsView().List != nil && s.Team.AIs != nil && h.a.state.AgentsView().Page != nil
	})
	tt := h.settings(t)
	tt.Frame()
	var mu sync.Mutex
	var asked []string
	answer := false
	h.a.confirm = func(title, _, _, _ string) bool {
		mu.Lock()
		defer mu.Unlock()
		asked = append(asked, title)
		return answer
	}
	h.a.ask = h.a.confirm
	askedCount := func() int {
		mu.Lock()
		defer mu.Unlock()
		return len(asked)
	}
	// The account a tool runs with cannot be deleted; its card says why.
	openAgentTool(t, h.a, tt, "工作")
	if hasLabel(tt, "还有 Agent 在用这个来源，不能删除。") {
		t.Fatal("delete reason should live in menu tooltip")
	}
	mustClick(t, tt, "工作 的操作")
	tt.Frame()
	_ = tt.Click("删除 工作")
	time.Sleep(20 * time.Millisecond)
	if askedCount() != 0 {
		t.Fatal("正在用的来源仍可删除")
	}
	openAgentTool(t, h.a, tt, "个人")
	mustClick(t, tt, "个人 的操作")
	tt.Frame()
	mustClick(t, tt, "删除 个人")
	waitFor(t, func() bool { return askedCount() == 1 })
	if len(api.accounts().asked()) != 0 {
		t.Fatal("取消删除仍发请求")
	}
	mu.Lock()
	answer = true
	mu.Unlock()
	// The menu closed with that click; signing in again is one more visit to it.
	*h.a.agentMenu("card:account:personal") = false
	tt.Frame()
	mustClick(t, tt, "个人 的操作")
	tt.Frame()
	mustClick(t, tt, "重新登录 个人")
	waitFor(t, func() bool { return strings.Join(api.accounts().asked(), ",") == "login:personal" })
	api.accounts().mu.Lock()
	api.accounts().list.Login = &heyaapi.AccountLogin{Name: "personal", State: "running"}
	api.accounts().mu.Unlock()
	h.a.state.RefreshAccounts(context.Background())
	tt.Frame()
	mustClick(t, tt, "个人 的操作")
	tt.Frame()
	_ = tt.Click("删除 个人")
	// Another account's sign-in waits while one is in the browser.
	openAgentTool(t, h.a, tt, "工作")
	mustClick(t, tt, "工作 的操作")
	tt.Frame()
	_ = tt.Click("重新登录 工作")
	time.Sleep(20 * time.Millisecond)
	if got := strings.Join(api.accounts().asked(), ","); got != "login:personal" {
		t.Fatal(got)
	}
	api.accounts().mu.Lock()
	api.accounts().list.Login.State = "done"
	api.accounts().mu.Unlock()
	h.a.state.RefreshAccounts(context.Background())
	openAgentTool(t, h.a, tt, "个人")
	*h.a.agentMenu("card:account:personal") = false
	tt.Frame()
	mustClick(t, tt, "个人 的操作")
	tt.Frame()
	mustClick(t, tt, "改名 个人")
	tt.Frame()
	h.a.accountForm.renameText = "个人号"
	mustClick(t, tt, "保存名字")
	waitFor(t, func() bool {
		return strings.Contains(strings.Join(api.accounts().asked(), ","), "rename:personal=个人号")
	})
	tt.Frame()
	*h.a.agentMenu("card:account:personal") = false
	tt.Frame()
	mustClick(t, tt, "个人 的操作")
	tt.Frame()
	mustClick(t, tt, "删除 个人")
	waitFor(t, func() bool { return strings.Contains(strings.Join(api.accounts().asked(), ","), "remove:personal") })
	// Secret field stays masked in the reused add-account panel.
	h.a.accountForm.api = guideAPIForm{open: true, agent: "claude", provider: "kimi", key: "sk-fake-private"}
	h.a.agentsTool, h.a.agentsAdding = "", true
	tt.Frame()
	for _, text := range tt.Texts() {
		if strings.Contains(text, "sk-fake-private") {
			t.Fatal("密钥出现在界面")
		}
	}
}

func TestAccountsTabAsksForTheDispatchComponent(t *testing.T) {
	api := &testAPI{}
	api.accounts().list = heyaapi.AccountsResponse{Configured: true, Dispatch: &heyaapi.AccountDispatch{Needed: true, State: "failed", Error: "下载组件失败，检查网络后重试"}}
	fillAgentsFromLegacy(api)
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.settingsTab = tabAIs
	h.a.aiManaging = true
	h.a.selectSettings()
	h.waitUntil(t, "账号", func(s appstate.Snapshot) bool { return h.a.state.AccountsView().List != nil && s.Team.AIs != nil })
	tt := h.settings(t)
	mustClick(t, tt, "看Agent") // 供应商 is the AI page's first segment now
	tt.Frame()
	scrollTo(tt, "让 Agent 之间互相交活")
	mustLabel(t, tt, "让 Agent 之间互相交活")
	mustLabel(t, tt, "下载组件失败，检查网络后重试")
	mustClick(t, tt, "重试")
	waitFor(t, func() bool { return strings.Join(api.accounts().asked(), ",") == "install" })
}

func TestAccountsTabHidesUnsupportedDispatch(t *testing.T) {
	api := &testAPI{}
	// Even a stale Needed flag must not offer the download when the server says unsupported.
	api.accounts().list = heyaapi.AccountsResponse{Configured: true, Dispatch: &heyaapi.AccountDispatch{Needed: true, State: "unsupported"}}
	fillAgentsFromLegacy(api)
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.settingsTab = tabAIs
	h.a.aiManaging = true
	h.a.selectSettings()
	h.waitUntil(t, "账号", func(s appstate.Snapshot) bool { return h.a.state.AccountsView().List != nil && s.Team.AIs != nil })
	tt := h.settings(t)
	mustClick(t, tt, "看Agent")
	tt.Frame()
	if hasLabel(tt, "让 Agent 之间互相交活") {
		t.Fatal("不支持派单时仍显示安装卡")
	}
	if len(api.accounts().asked()) != 0 {
		t.Fatal("不支持派单时仍请求安装")
	}
}
