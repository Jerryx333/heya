package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
)

func (f *testAPI) MigrateAIProviders(context.Context) error {
	d := f.providersData()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.calls = append(d.calls, "migrate")
	if d.migrationError != nil {
		return d.migrationError
	}
	d.list.Migration.Failed = nil
	return nil
}

func TestAIProviderMigrationRetry(t *testing.T) {
	api := providersFixture(t)
	api.providersData().list.Migration.Failed = []heyaapi.ProviderMigrationFailure{
		{ID: "relay", Name: "示例供应商", Reason: "这家没有 API 密钥", ReasonCode: "missing-key", At: "2026-11-23T00:00:00Z"},
	}
	h, tt := aiAddSettings(t, api)
	tt.Frame()
	mustFind(t, tt, "示例供应商 没迁成")
	mustFind(t, tt, "这家没有 API 密钥")
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "ai-provider-migration.png"))
	}
	mustClick(t, tt, "重试")
	tt.Frame()
	if showsText(tt, "示例供应商 没迁成：这家没有 API 密钥") {
		t.Fatal("successful retry must clear the banner")
	}
	if len(api.providersData().calls) != 1 || api.providersData().calls[0] != "migrate" {
		t.Fatal("retry did not reach the API")
	}
	if h.a.state.ProvidersView().Working != "" {
		t.Fatal("retry remained busy")
	}
}

func TestAIProviderMigrationEnglishAndRetryFailure(t *testing.T) {
	api := providersFixture(t)
	d := api.providersData()
	d.list.Migration.Failed = []heyaapi.ProviderMigrationFailure{{ID: "relay", Name: "Example", Reason: "这家没有 API 密钥", ReasonCode: "missing-key"}}
	d.migrationError = &heyaapi.AccountError{Code: "network", Message: "Try again later"}
	_, tt := aiAddSettings(t, api)
	showLanguage(t, tt, "en")
	mustFind(t, tt, "This provider has no API key")
	if tt.HasText("这家没有 API 密钥") {
		t.Fatal("English migration banner leaked backend prose")
	}
	mustClick(t, tt, "Retry")
	tt.Frame()
	mustFind(t, tt, "Try again later")
	d.migrationError = nil
	mustClick(t, tt, "Retry")
	tt.Frame()
	if tt.HasText("Try again later") || tt.HasText("This provider has no API key") {
		t.Fatal("successful retry retained migration errors")
	}
}

func TestAIProviderMigrationReasons(t *testing.T) {
	_, tt := aiAddSettings(t, providersFixture(t))
	showLanguage(t, tt, "en")
	for _, tc := range []struct{ code, reason, want string }{
		{"missing-data", "", "Connection tool data was not found"},
		{"missing-key", "", "This provider has no API key"},
		{"", "没找到 magpie 的数据", "Connection tool data was not found"},
		{"", "这家没有 key", "This provider has no API key"},
		{"", "数据读不懂", "Could not read the data"},
		{"future", "新的中文错误", "Migration failed. Try again"},
	} {
		if got := aiMigrationReason(heyaapi.ProviderMigrationFailure{ReasonCode: tc.code, Reason: tc.reason}); got != tc.want {
			t.Errorf("%s/%s: got %q, want %q", tc.code, tc.reason, got, tc.want)
		}
	}
}

func TestAIUsageUnsupported(t *testing.T) {
	usage := usageFixture()
	usage.Balances[1].Error = "unsupported"
	h, _ := readyUsage(t, usage, false, 1280, 800)
	h.a.settingsTab = tabAIs
	tt := ui.NewTester(h.a.settingsView, 1280, 800)
	tt.Frame()
	mustFind(t, tt, "这家查不了余额")
	if tt.HasText("读不到余额") {
		t.Fatal("unsupported must not be a read failure")
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "ai-usage-unsupported.png"))
	}
}

func TestAIAddNeedsNoMagpie(t *testing.T) {
	api := emptyProvidersFixture()
	_, tt := aiAddSettings(t, api)
	mustClick(t, tt, "＋ 添加供应商")
	tt.Frame()
	pickPreset(t, tt, "xAI")
	typeUnder(t, tt, "API 密钥", newKey(t))
	if tt.HasText("先装 magpie") || tt.HasText("安装 magpie") {
		t.Fatal("obsolete installation gate")
	}
	mustClick(t, tt, "试一下并添加")
	tt.Frame()
	if len(api.providerAdd().added()) != 1 {
		t.Fatal("provider must be addable without magpie")
	}
}
