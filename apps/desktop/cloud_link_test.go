package main

import (
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/cloud"
)

//: the account page adds GitHub; it is another account's, so Heya
// asks before the two become one; 合并 merges them on the node that offered,
// and the session follows the account it is now.
func TestCloudLinkGitHubOffersMerge(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	intl := newFakeNode(t, "intl", "email", "github")
	signInByEmail(t, h, intl)
	h.a.selectSettings()
	h.a.settingsTab = tabDevices
	tt := h.settings(t)
	tt.Frame()
	if !tt.HasText("登录方式") || !tt.HasText("添加 GitHub") {
		t.Fatalf("账号页没有登录方式：%v", tt.Texts())
	}
	if n := countText(tt.Texts(), "登录方式"); n != 1 {
		t.Fatalf("「登录方式」出现 %d 次", n)
	}
	intl.mu.Lock()
	intl.offer = true
	intl.mu.Unlock()
	mustClick(t, tt, "添加 GitHub")
	tt.Frame()
	if got := tt.OpenedURLs(); len(got) == 0 || got[len(got)-1] != "https://github.example/link?state=s" {
		t.Fatalf("打开了 %v", got)
	}
	h.a.oauthURL("heya://login?r=ok")
	tt.Frame()
	if h.a.cloud.merge == nil || !tt.HasText("合并成一个账号？") || !tt.HasText("那个账号里的设备：example-mac-a。") {
		t.Fatalf("没问要不要合并：%v", tt.Texts())
	}
	cloudShot(t, tt, "cloud-merge")
	mustClick(t, tt, "合并")
	tt.Frame()
	intl.mu.Lock()
	merged := append([]string(nil), intl.merged...)
	intl.mu.Unlock()
	if len(merged) != 1 || merged[0] != "m_f_link" || h.a.cloud.merge != nil {
		t.Fatalf("合并没发出去：%v", merged)
	}
	if h.a.cloud.session.Account != "u_old" {
		t.Fatalf("会话还记着旧账号 %s", h.a.cloud.session.Account)
	}
	saved, _ := cloud.LoadSession(h.a.cloud.blob)
	if saved == nil || saved.Account != "u_old" {
		t.Fatal("合并后的账号没存下")
	}
}

// Signing in with GitHub that vouches for another account's address asks
// too; 不合并 leaves both as they were.
func TestCloudSignInOffersMergeAndNoKeepsApart(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	intl := newFakeNode(t, "intl", "email", "github")
	intl.offer = true
	tt := signInByEmail(t, h, intl)
	tt.Frame()
	if h.a.cloud.merge == nil || !tt.HasText("那个账号里的设备：Ann 的 iPhone。") {
		t.Fatalf("登录后没问要不要合并：%v", tt.Texts())
	}
	mustClick(t, tt, "不合并")
	tt.Frame()
	intl.mu.Lock()
	defer intl.mu.Unlock()
	if h.a.cloud.merge != nil || len(intl.merged) != 0 || h.a.cloud.session.Account != "u_ann" {
		t.Fatalf("不合并却合并了：%v", intl.merged)
	}
}

// An email added with its code; no merge, the page says it is added.
func TestCloudLinkEmail(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	intl := newFakeNode(t, "intl", "email", "github")
	signInByEmail(t, h, intl)
	h.a.selectSettings()
	h.a.settingsTab = tabDevices
	tt := h.settings(t)
	tt.Frame()
	mustClick(t, tt, "添加邮箱")
	tt.Frame()
	h.a.cloud.link.email = "ann@corp.com"
	mustClick(t, tt, "发验证码")
	tt.Frame()
	h.a.cloud.link.code = "123456"
	mustClick(t, tt, "添加")
	tt.Frame()
	intl.mu.Lock()
	linked := append([]string(nil), intl.linked...)
	intl.mu.Unlock()
	if len(linked) != 1 || h.a.cloud.link != nil || !tt.HasText("已添加，以后用它登录也进这个账号。") {
		t.Fatalf("没加上：%v %v", linked, tt.Texts())
	}
}

func TestAccountLoginsFromOldNode(t *testing.T) {
	got := accountLogins(cloud.Account{Identities: []string{"a***@qq.com", "github: ann", "138****1234"}})
	if len(got) != 3 || got[0].Kind != "email" || got[1].Kind != "github" || got[1].Display != "ann" || got[2].Kind != "phone" {
		t.Fatalf("%+v", got)
	}
}

//  评审：GitHub 的邮箱带来的合并，点「合并」先往那个邮箱发码，输对码才合并。
func TestCloudMergeNeedsMailedCode(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	intl := newFakeNode(t, "intl", "email", "github")
	intl.offer, intl.offerCode = true, true
	tt := signInByEmail(t, h, intl)
	tt.Frame()
	if !tt.HasText("合并前还要确认 a***@corp.com 现在是你的：点「合并」会往这个邮箱发一个验证码。") {
		t.Fatalf("没说要验证码：%v", tt.Texts())
	}
	mustClick(t, tt, "合并")
	tt.Frame()
	intl.mu.Lock()
	mails, merged := intl.mergeMails, len(intl.merged)
	intl.mu.Unlock()
	if mails != 1 || merged != 0 || !tt.HasText("验证码已发到 a***@corp.com，输入它就合并。") || !tt.HasText("合并") {
		t.Fatalf("没发码：%d %d %v", mails, merged, tt.Texts())
	}
	cloudShot(t, tt, "cloud-merge-code")
	h.a.cloud.mergeCode = "000000"
	mustClick(t, tt, "合并")
	tt.Frame()
	if h.a.cloud.merge == nil || !tt.HasText("验证码不对，再看一眼邮件。") {
		t.Fatalf("错码也合并了：%v", tt.Texts())
	}
	h.a.cloud.mergeCode = "123456"
	mustClick(t, tt, "合并")
	tt.Frame()
	intl.mu.Lock()
	defer intl.mu.Unlock()
	if len(intl.merged) != 1 || h.a.cloud.merge != nil || h.a.cloud.session.Account != "u_old" {
		t.Fatalf("没合并：%v", intl.merged)
	}
}

// GitHub 的邮箱没人用：不自动加，账号页建议添加，点了就往那个邮箱发验证码。
func TestCloudSuggestedEmail(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	intl := newFakeNode(t, "intl", "email", "github")
	intl.suggest = "ann@corp.com"
	signInByEmail(t, h, intl)
	h.a.selectSettings()
	h.a.settingsTab = tabDevices
	tt := h.settings(t)
	tt.Frame()
	if !tt.HasText("GitHub 说你的主邮箱是 ann@corp.com。添加它以后，用邮箱验证码登录也进这个账号。") {
		t.Fatalf("没建议添加邮箱：%v", tt.Texts())
	}
	requireSameButtonHeight(t, tt, "先不用", "添加这个邮箱")
	cloudShot(t, tt, "cloud-suggest-email")
	mustClick(t, tt, "添加这个邮箱")
	tt.Frame()
	l := h.a.cloud.link
	if l == nil || l.flow == nil || l.flow.To != "ann@corp.com" || h.a.cloud.suggestEmail != "" {
		t.Fatalf("没发验证码：%+v", l)
	}
}

// A node from before  answers the email code finish with 204: added.
func TestCloudLinkEmailOldNode(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	intl := newFakeNode(t, "intl", "email", "github")
	intl.old = true
	signInByEmail(t, h, intl)
	h.a.selectSettings()
	h.a.settingsTab = tabDevices
	tt := h.settings(t)
	tt.Frame()
	mustClick(t, tt, "添加邮箱")
	tt.Frame()
	h.a.cloud.link.email = "ann@corp.com"
	mustClick(t, tt, "发验证码")
	tt.Frame()
	h.a.cloud.link.code = "123456"
	mustClick(t, tt, "添加")
	tt.Frame()
	if h.a.cloud.link != nil || !tt.HasText("已添加，以后用它登录也进这个账号。") {
		t.Fatalf("旧节点的 204 没当成已添加：%v", tt.Texts())
	}
}

//  复审 A：新 GitHub 账号要邀请码而它的主邮箱已有账号：说先用这个邮箱登录、再添加 GitHub。
func TestCloudSignInUseEmail(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	cn := newFakeNode(t, "cn", "email")
	cn.useEmail = true
	h.a.cloud = newCloudStateFor([]cloud.Node{cn.node()}, &cloud.MemoryBlob{}, "cn")
	h.a.loadMethods()
	tt := ui.NewTester(h.a.mainView, 1120, 760)
	tt.Frame()
	h.a.cloud.email = "ann@qq.com"
	mustClick(t, tt, "发验证码")
	tt.Frame()
	h.a.cloud.code = "123456"
	mustClick(t, tt, "登录")
	tt.Frame()
	if h.a.cloud.session != nil || !showsText(tt, "这个 GitHub 的主邮箱已经有 Heya 账号了：先用这个邮箱登录，再到账号页添加 GitHub。") {
		t.Fatalf("没说先用邮箱登录：%v", tt.Texts())
	}
}

//  复审 D：节点上的提议没了（flow-gone），Mac 也把它丢掉，和 iPhone 一样。
func TestCloudMergeGoneDropsTheOffer(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	intl := newFakeNode(t, "intl", "email", "github")
	intl.offer, intl.mergeGone = true, true
	tt := signInByEmail(t, h, intl)
	tt.Frame()
	mustClick(t, tt, "合并")
	tt.Frame()
	if h.a.cloud.merge != nil || h.a.cloud.mergeOpen || tt.HasText("合并成一个账号？") {
		t.Fatalf("提议没了还在问：%v", tt.Texts())
	}
	if h.a.cloud.note != keepM1Text("cloudMergeExpired", nil) {
		t.Fatalf("没说过期了：%q", h.a.cloud.note)
	}
}

func countText(texts []string, want string) int {
	n := 0
	for _, text := range texts {
		if text == want {
			n++
		}
	}
	return n
}
