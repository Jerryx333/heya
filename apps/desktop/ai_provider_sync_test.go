package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
)

func syncFixture() *testAPI {
	api := emptyProvidersFixture()
	api.accounts().list.Local = nil
	return api
}

func syncShot(t *testing.T, tt *ui.Tester, name string) {
	t.Helper()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, name+".png"))
	}
}

func TestAIProviderSyncStates(t *testing.T) {
	for _, tc := range []struct{ state, reason, want, shot, source string }{
		{"key-pending", "这台还没拿到密钥，要两台同时在线", "这台还没拿到密钥：要两台同时在线，另一台开机后自动补上", "ai-sync-key-pending-generic", ""},
		{"key-pending", "这台还没拿到密钥，要两台同时在线", "这台还没拿到密钥：书房 Mac 开机后自动补上", "ai-sync-key-pending", "书房 Mac"},
		{"key-pending", "对方忙，稍后自动重试", "对方忙，稍后自动重试", "ai-sync-peer-busy", "书房 Mac"},
		{"confirmation-pending", "待确认：旧版同步记录缺少凭据世代证明", "待确认：旧版同步记录缺少凭据世代证明", "ai-sync-confirmation-pending", ""},
		{"local-missing", "", "这台的配置缺少这家供应商，等待从另一台补回", "ai-sync-local-missing", ""},
		{"keychain", "钥匙串写入或撤回失败", "这台没存上密钥：钥匙串写入或撤回失败", "ai-sync-keychain", ""},
		{"config", "配置写入失败，等待重试", "这台没存上密钥：配置写入失败，等待重试", "ai-sync-config", ""},
		{"in-use", "待停用：正在使用，空闲后生效", "待停用：正在用，空闲后生效", "ai-sync-disable-pending", ""},
		{"in-use", "待删除：正在使用，空闲后生效", "待删除：正在用，空闲后生效", "ai-sync-delete-pending", ""},
		{"in-use", "待删除：请先让本机主聊天改用其他账号", "待删除：请先让本机主聊天改用其他账号", "ai-sync-main-reference", ""},
	} {
		t.Run(tc.shot, func(t *testing.T) {
			api := syncFixture()
			list := &api.providersData().list
			list.Sync.Pending = []heyaapi.ProviderSyncState{{UID: "remote-uid", ID: "local-id", Name: "示例供应商", State: tc.state, Source: tc.source, Reason: tc.reason, At: 1795410000000}}
			// key-pending has not entered the local provider list yet.
			if tc.state != "key-pending" {
				list.Providers = []heyaapi.AIProvider{{UID: "remote-uid", ID: "local-id", Name: "示例供应商", KeyMasked: "sk-…1234", AgentsAvailable: []string{"codex"}, Bound: []heyaapi.AIProviderBinding{{Agent: "codex", Account: "example-codex", InUse: tc.state == "in-use"}}}}
			}
			h, tt := aiAddSettings(t, api)
			mustFind(t, tt, tc.want)
			view := h.a.state.ProvidersView()
			if len(view.List.Sync.Pending) != 1 || view.List.Sync.Pending[0].At != 1795410000000 {
				t.Fatal("sync state lost in appstate")
			}
			rows := h.a.aiProviderRows(h.a.state.Snapshot(), h.a.state.AgentsView(), h.a.state.AccountsView(), view)
			if len(rows) != 1 {
				t.Fatalf("expected one row, got %d", len(rows))
			}
			if tc.state == "key-pending" && (hasLabel(tt, "启用 示例供应商") || hasLabel(tt, "详情 示例供应商") || !rows[0].hintOnly) {
				t.Fatal("pending-only provider must not have local controls")
			}
			if tc.state == "keychain" || tc.state == "config" {
				mustFind(t, tt, "重试")
				if tt.HasText("后台会自动重试，当前版本不支持手动重试") {
					t.Fatal("obsolete retry limitation")
				}
			}
			syncShot(t, tt, tc.shot)
			noFakeKey(t, tt)
		})
	}
}

func TestAIProviderElsewhereLogin(t *testing.T) {
	for _, tc := range []struct {
		kind, here, label string
		existing          bool
	}{
		{"claude", "missing", "Claude", false},
		{"chatgpt", "signed-out", "工作订阅", true},
		{"chatgpt", "missing", "工作订阅", false},
	} {
		t.Run(tc.kind+"-"+tc.here, func(t *testing.T) {
			api := syncFixture()
			api.providersData().list.Elsewhere = []heyaapi.ProviderElsewhere{{Computer: "书房 Mac", Kind: tc.kind, Label: tc.label, Here: tc.here}}
			no := false
			if tc.existing {
				api.accounts().list.Accounts = []heyaapi.Account{{Name: "local-chatgpt", Kind: "chatgpt", Label: tc.label, SignedIn: &no}}
			}
			h, tt := aiAddSettings(t, api)
			mustFind(t, tt, "在 书房 Mac 上登了，这台还没登录")
			rows := h.a.aiProviderRows(h.a.state.Snapshot(), h.a.state.AgentsView(), h.a.state.AccountsView(), h.a.state.ProvidersView())
			if len(rows) != 1 || !rows[0].hintOnly || rows[0].toggle != nil {
				t.Fatal("remote subscription is not a hint-only row")
			}
			name := tc.label
			if tc.kind == "claude" {
				name = "Claude 订阅"
			}
			if hasLabel(tt, "启用 "+name) || hasLabel(tt, "详情 "+name) {
				t.Fatal("remote subscription has local controls")
			}
			syncShot(t, tt, "ai-elsewhere-"+tc.kind+"-"+tc.here)
			asked := ""
			h.a.confirm = func(title, _, _, _ string) bool { asked = title; return true }
			mustClick(t, tt, "登录"+name)
			tt.Frame()
			switch {
			case tc.kind == "claude":
				if asked != "在终端里登录 Claude Code" {
					t.Fatalf("wrong Claude entry: %q", asked)
				}
			case tc.existing:
				if asked != "重新登录" || len(api.accounts().actions) != 1 || api.accounts().actions[0] != "login:local-chatgpt" {
					t.Fatal("existing ChatGPT must log in by its local account name")
				}
			default:
				if !h.a.accountForm.chatgpt || !h.a.agentsAdding || h.a.agentsSeg != agentSegAgents {
					t.Fatal("missing ChatGPT must open the existing add form")
				}
			}
			if len(api.accounts().added) != 0 {
				t.Fatal("remote hint must not create an account")
			}
		})
	}
}

func TestAIProviderSyncBlockedAndOldBackend(t *testing.T) {
	api := syncFixture()
	api.providersData().list.Sync.Blocked = []heyaapi.ProviderSyncBlocked{{Computer: "书房 Mac", Reason: "对方公钥已变化，需要重新确认"}}
	h, tt := aiAddSettings(t, api)
	mustFind(t, tt, "和 书房 Mac 的同步停了")
	mustFind(t, tt, "对方设备身份变了，需要重新确认")
	syncShot(t, tt, "ai-sync-identity-changed")
	showLanguage(t, tt, "en")
	mustFind(t, tt, "Sync with 书房 Mac has stopped")
	mustFind(t, tt, "its device identity changed and needs to be confirmed again")
	api.providersData().mu.Lock()
	api.providersData().list.Sync = heyaapi.ProviderSync{}
	api.providersData().mu.Unlock()
	h.a.state.RefreshProviders(context.Background())
	tt.Frame()
	if showsText(tt, "Sync with 书房 Mac has stopped: its device identity changed and needs to be confirmed again") {
		t.Fatal("old backend retained stale sync warning")
	}
	if len(h.a.state.ProvidersView().List.Elsewhere) != 0 {
		t.Fatal("old backend invented remote subscriptions")
	}
}

func TestAIProviderSyncEnglishAndUnknownReasons(t *testing.T) {
	api := syncFixture()
	api.providersData().list.Sync.Pending = []heyaapi.ProviderSyncState{
		{UID: "a", Name: "Example A", State: "config", Reason: "配置写入失败，等待重试"},
		{UID: "b", Name: "Example B", State: "in-use", Reason: "待删除：正在使用，空闲后生效"},
		{UID: "c", Name: "Example C", State: "future-state", Reason: "New backend reason"},
	}
	_, tt := aiAddSettings(t, api)
	showLanguage(t, tt, "en")
	mustFind(t, tt, "The key could not be saved on this Mac: Could not save settings; waiting to retry")
	mustFind(t, tt, "Deletion pending: in use; applies when idle")
	mustFind(t, tt, "New backend reason")
}

func (f *testAPI) RetryAIProviderSync(_ context.Context, id string) (heyaapi.ProviderSync, error) {
	return f.fakeProviderSyncAction(id, "sync-retry")
}

func (f *testAPI) fakeProviderSyncAction(id, action string) (heyaapi.ProviderSync, error) {
	d := f.providersData()
	d.mu.Lock()
	d.calls = append(d.calls, action+":"+id)
	hook := d.syncRetry
	d.mu.Unlock()
	if hook != nil {
		if err := hook(); err != nil {
			return heyaapi.ProviderSync{}, err
		}
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	var pending []heyaapi.ProviderSyncState
	for _, row := range d.list.Sync.Pending {
		if row.ID != id {
			pending = append(pending, row)
		}
	}
	d.list.Sync.Pending = pending
	return d.list.Sync, nil
}

func TestAIProviderSyncRetry(t *testing.T) {
	for _, state := range []string{"keychain", "config"} {
		t.Run(state, func(t *testing.T) {
			api := syncFixture()
			d := api.providersData()
			d.list.Sync.Pending = []heyaapi.ProviderSyncState{{UID: "remote", ID: "local", Name: "示例供应商", State: state, Reason: "存储失败"}}
			started, release, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
			released := false
			defer func() {
				if !released {
					close(release)
				}
			}()
			d.syncRetry = func() error { close(started); <-release; return nil }
			h, tt := aiAddSettings(t, api)
			h.a.dispatch = func(fn func()) { go func() { fn(); close(done) }() }
			mustClick(t, tt, "重试")
			select {
			case <-started:
			case <-time.After(5 * time.Second):
				t.Fatal("retry did not start")
			}
			tt.Frame()
			r := mustFind(t, tt, "正在重试…")
			tt.ClickAt(r.X+r.W/2, r.Y+r.H/2)
			tt.Frame()
			d.mu.Lock()
			calls := append([]string(nil), d.calls...)
			d.mu.Unlock()
			if len(calls) != 1 || calls[0] != "sync-retry:local" {
				t.Fatal("duplicate or wrong retry", calls)
			}
			close(release)
			released = true
			select {
			case <-done:
			case <-time.After(5 * time.Second):
				t.Fatal("retry did not finish")
			}
			tt.Frame()
			if tt.HasText("正在重试…") || h.a.state.ProvidersView().Working != "" || len(h.a.state.ProvidersView().List.Sync.Pending) != 0 {
				t.Fatal("successful retry did not refresh")
			}
		})
	}
}

func TestAIProviderSyncRetryFailure(t *testing.T) {
	api := syncFixture()
	d := api.providersData()
	d.list.Sync.Pending = []heyaapi.ProviderSyncState{{UID: "remote", ID: "local", Name: "示例供应商", State: "keychain", Reason: "钥匙串写入或撤回失败"}}
	d.syncRetry = func() error {
		return &heyaapi.AccountError{Code: "network", Message: "同步重试失败，请稍后重试"}
	}
	h, tt := aiAddSettings(t, api)
	mustClick(t, tt, "重试")
	tt.Frame()
	mustFind(t, tt, "同步重试失败，请稍后重试")
	mustFind(t, tt, "重试")
	if h.a.state.ProvidersView().Working != "" || len(h.a.state.ProvidersView().List.Sync.Pending) != 1 {
		t.Fatal("failure lost pending or remained busy")
	}
	d.syncRetry = nil
	mustClick(t, tt, "重试")
	tt.Frame()
	if tt.HasText("同步重试失败，请稍后重试") {
		t.Fatal("successful retry retained old failure")
	}
}

func TestAIProviderSyncWarningsAndLegacy(t *testing.T) {
	api := syncFixture()
	list := &api.providersData().list
	list.Sync.Warnings = []heyaapi.ProviderSyncWarning{{UID: "do-not-display-uid", Name: "示例供应商", Reason: "密钥已采用另一台的较新版本"}}
	list.Sync.Legacy = []heyaapi.ProviderSyncLegacy{
		{Account: "old-account", Reason: "这家要先在这台换一次密钥才能同步"},
		{Account: "pi-account", Reason: "Pi 的本机配置不同步"},
	}
	_, tt := aiAddSettings(t, api)
	mustFind(t, tt, "示例供应商：密钥已采用另一台的较新版本")
	mustFind(t, tt, "old-account · 这家要先在这台换一次密钥才能同步")
	mustFind(t, tt, "pi-account · Pi 的本机配置不同步")
	showLanguage(t, tt, "en")
	mustFind(t, tt, "pi-account · Pi’s local configuration is not synced")
	if tt.HasText("do-not-display-uid") {
		t.Fatal("内部 uid 不应显示")
	}
}

func TestAIProviderSyncConfirmationActions(t *testing.T) {
	for _, tc := range []struct {
		name, label string
		local       bool
	}{
		{"local", "删除这条", true},
		{"remote", "保留隔离", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			api := syncFixture()
			list := &api.providersData().list
			list.Sync.Pending = []heyaapi.ProviderSyncState{{UID: "pending-uid", ID: "pending-id", Name: "示例供应商", State: "confirmation-pending", Reason: "待确认", RemoteOnly: !tc.local, CanDelete: tc.local}}
			if tc.local {
				list.Providers = []heyaapi.AIProvider{{UID: "pending-uid", ID: "pending-id", Name: "示例供应商"}}
			}
			h, tt := aiAddSettings(t, api)
			mustFind(t, tt, tc.label)
			confirmed := false
			h.a.ask = func(_, _, detail, _ string) bool {
				confirmed = true
				if detail == "" {
					t.Fatal("missing delete impact")
				}
				return true
			}
			mustClick(t, tt, tc.label)
			tt.Frame()
			if confirmed != tc.local || len(h.a.state.ProvidersView().List.Sync.Pending) != 0 {
				t.Fatal("confirmation action did not resolve the row")
			}
			want := "sync-keep:pending-id"
			if tc.local {
				want = "sync-delete:pending-id"
			}
			if calls := api.providersData().calls; len(calls) != 1 || calls[0] != want {
				t.Fatal("wrong action", calls)
			}
		})
	}
}

func (f *testAPI) ResolveAIProviderSync(_ context.Context, id string, keep bool) (heyaapi.ProviderSync, error) {
	if keep {
		return f.fakeProviderSyncAction(id, "sync-keep")
	}
	return f.fakeProviderSyncAction(id, "sync-delete")
}

func TestAIProviderSyncArchivesUnboundDeletionAcrossRestart(t *testing.T) {
	api := syncFixture()
	list := &api.providersData().list
	list.Providers = []heyaapi.AIProvider{{UID: "active-uid", ID: "local-id", Name: "本机供应商"}}
	list.Sync.Pending = []heyaapi.ProviderSyncState{{
		UID: "original-deletion-uid", ID: "archive-id", State: "confirmation-pending", ArchiveOnly: true,
	}}
	_, tt := aiAddSettings(t, api)
	mustFind(t, tt, "旧删除条目 original-deletion-uid 无法确认对应的本机凭据世代。")
	if tt.HasText("删除这条") {
		t.Fatal("unbound deletion offered a destructive action")
	}
	mustClick(t, tt, "保留本机账户并归档这条旧删除")
	tt.Frame()
	if calls := api.providersData().calls; len(calls) != 1 || calls[0] != "sync-keep:archive-id" {
		t.Fatal("wrong action", calls)
	}

	// A fresh app state loads the backend fixture's persisted result.
	_, reopened := aiAddSettings(t, api)
	mustFind(t, reopened, "本机供应商")
	if reopened.HasText("保留本机账户并归档这条旧删除") {
		t.Fatal("archived entry returned after reopening settings")
	}
}
