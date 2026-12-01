package main

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/cloud"
	"heya/apps/desktop/internal/heyaapi"
	"testing"
)

func TestM1CloudSignInEnglish(t *testing.T) {
	a := &App{cloud: newCloudStateFor(nil, &cloud.MemoryBlob{}, "cn")}
	a.cloud.methods = []string{"github", "google", "email"}
	tt := ui.NewTester(a.cloudSignIn, 640, 760)
	showLanguage(t, tt, "en")
	for _, text := range []string{"Sign in with GitHub", "Sign in with Google", "Email address", "Send code"} {
		mustLabel(t, tt, text)
	}
	for _, text := range []string{"用 GitHub 登录", "用 Google 登录", "邮箱地址", "发验证码"} {
		if hasLabel(tt, text) {
			t.Errorf("Chinese remained in English: %s", text)
		}
	}
	a.cloud.err = keepM1Text("cloudAccountInvalidEmail", nil)
	tt.Frame()
	mustLabel(t, tt, "That email address doesn’t look right")
	showLanguage(t, tt, "zh-Hans")
	mustLabel(t, tt, "邮箱地址看着不对")
}

// The add panel's own words are English too; its title is the Agent list's
// ＋ 添加账号 button since  (TestAgentsEnglishAndShots).
func TestM1AccountsEnglish(t *testing.T) {
	a := &App{}
	tt := ui.NewTester(func(c *ui.Context) {
		a.accountAdd(c, appstate.AccountsView{List: &heyaapi.AccountsResponse{}}, false, false)
	}, 720, 600)
	showLanguage(t, tt, "en")
	for _, text := range []string{"ChatGPT subscription", "Claude subscription", "API key"} {
		mustLabel(t, tt, text)
	}
	for _, text := range []string{"ChatGPT 订阅", "Claude 订阅", "API 密钥"} {
		if hasLabel(tt, text) {
			t.Errorf("Chinese remained in English: %s", text)
		}
	}
}

func TestM1RetainedNoticesAndDurationsFollowLanguage(t *testing.T) {
	tt := ui.NewTester(func(c *ui.Context) {}, 300, 200)
	notice := keepM1Text("pinsMarkFailed", map[string]any{"task": "#2", "action": keepM1Text("pinsPinFailed", nil), "error": "offline"})
	showLanguage(t, tt, "en")
	if got := sayM1Text(notice); got != "#2 Couldn’t pin: offline" {
		t.Fatalf("notice: %q", got)
	}
	if got := m1Duration(61000, true); got != "1 minute 1 second" {
		t.Fatalf("duration: %q", got)
	}
	showLanguage(t, tt, "zh-Hans")
	if got := sayM1Text(notice); got != "#2 没置顶成：offline" {
		t.Fatalf("notice: %q", got)
	}
	if got := m1Duration(61000, true); got != "1 分 1 秒" {
		t.Fatalf("duration: %q", got)
	}
}
