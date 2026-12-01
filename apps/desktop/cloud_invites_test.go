package main

import (
	"slices"
	"strings"
	"testing"
	"time"

	"heya/apps/desktop/internal/cloud"
	"heya/apps/desktop/internal/heyaapi"
)

// usersPage signs in on node and opens 所有用户 (heya has the page).
func usersPage(t *testing.T, node *fakeNode) (*testApp, *testAPI) {
	t.Helper()
	api := &testAPI{cloudUsers: &heyaapi.CloudUsers{At: testNow.UnixMilli(), Accounts: []heyaapi.CloudUser{
		{ID: "u_ann", Created: testNow.Add(-48 * time.Hour), Identities: []string{"a***@qq.com"}},
		{ID: "u_zed", Created: testNow.Add(-24 * time.Hour), Identities: []string{"google: z***@gmail.com"}},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	signInByEmail(t, h, node)
	return h, api
}

func hasPart(texts []string, want string) bool {
	return slices.ContainsFunc(texts, func(s string) bool { return strings.Contains(s, want) })
}

// An account the node does not count as an admin never sees 邀请码.
func TestInvitesHiddenForOthers(t *testing.T) {
	cn := newFakeNode(t, "cn", "email")
	h, _ := usersPage(t, cn)
	h.a.selectSettings()
	tt := h.settings(t)
	tt.Frame()
	mustClick(t, tt, "所有用户")
	tt.Frame()
	tt.Frame()
	if !slices.Contains(cn.called(), "GET /v1/admin/invites") {
		t.Fatalf("没问节点能不能看邀请码：%v", cn.called())
	}
	if tt.HasText("邀请码") || tt.HasText("生成邀请码") || tt.HasText("正在读邀请码…") {
		t.Fatalf("不是管理员也看到了邀请码：%v", tt.Texts())
	}
	if !tt.HasText("a***@qq.com") {
		t.Fatalf("所有用户本身没出来：%v", tt.Texts())
	}
}

// The owner makes a code for someone: it shows, is copied, and the list
// says who used which code (named as 所有用户 names them), which expired
// and which still wait.
func TestInvitesMakeAndList(t *testing.T) {
	cn := newFakeNode(t, "cn", "email")
	cn.admin = true
	cn.invites = []cloud.Invite{
		{Note: "小张", Expires: testNow.Add(10 * 24 * time.Hour).Unix(), Added: testNow.Add(-4 * 24 * time.Hour).UnixMilli(), UsedBy: "u_zed", UsedAt: testNow.Add(-24 * time.Hour).UnixMilli()},
		{Note: "", Expires: testNow.Add(-24 * time.Hour).Unix(), Added: testNow.Add(-15 * 24 * time.Hour).UnixMilli()},
		{Note: "老李", Expires: testNow.Add(3 * 24 * time.Hour).Unix(), Added: testNow.Add(-11 * 24 * time.Hour).UnixMilli()},
	}
	h, _ := usersPage(t, cn)
	h.a.now = func() time.Time { return testNow }
	var copied []string
	h.a.copyText = func(s string) { copied = append(copied, s) }
	h.a.selectSettings()
	tt := h.settings(t)
	tt.Frame()
	mustClick(t, tt, "所有用户")
	tt.Frame()
	tt.Frame()
	texts := tt.Texts()
	day := func(d time.Duration) string { return testNow.Add(d).Format("01-02") }
	for _, want := range []string{"邀请码", "生成邀请码", "z***@gmail.com 已注册 · " + day(-24*time.Hour), "没写给谁", "没用就过期了 · " + day(-24*time.Hour), "老李", "还没用 · " + day(3*24*time.Hour) + " 前有效", "a***@qq.com"} {
		if !hasPart(texts, want) {
			t.Fatalf("少了「%s」：%v", want, texts)
		}
	}
	cloudShot(t, tt, "invites")

	h.a.invites.forWhom = " 小王 "
	mustClick(t, tt, "生成邀请码")
	tt.Frame()
	tt.Frame()
	if cn.madeNote != "小王" || cn.madeDays != 14 {
		t.Fatalf("发给节点的是 %q %d 天", cn.madeNote, cn.madeDays)
	}
	if len(copied) != 1 || copied[0] != "ABCDE-00004" {
		t.Fatalf("新码没复制：%v", copied)
	}
	texts = tt.Texts()
	for _, want := range []string{"ABCDE-00004", "给 小王 · " + day(14*24*time.Hour) + " 前有效", "已复制", "码只在这里显示"} {
		if !hasPart(texts, want) {
			t.Fatalf("生成后少了「%s」：%v", want, texts)
		}
	}
	if h.a.invites.forWhom != "" {
		t.Fatalf("「给谁」没清空：%q", h.a.invites.forWhom)
	}
	if n := slices.Index(texts, "小王"); n < 0 || n > slices.Index(texts, "老李") {
		t.Fatalf("新码没排在列表最前：%v", texts)
	}
	cloudShot(t, tt, "invites-made")

	// A second code without a name; 复制 on the first copies it again.
	mustClick(t, tt, "生成邀请码")
	tt.Frame()
	if len(copied) != 2 || copied[1] != "ABCDE-00005" || !tt.HasText(day(14*24*time.Hour)+" 前有效") {
		t.Fatalf("第二个码：%v %v", copied, tt.Texts())
	}
	mustClick(t, tt, "复制")
	if copied[len(copied)-1] != "ABCDE-00004" {
		t.Fatalf("复制的不是第一个码：%v", copied)
	}

	h.a.invites.forWhom = strings.Repeat("长", 61)
	mustClick(t, tt, "生成邀请码")
	tt.Frame()
	if !tt.HasText("「给谁」最多 60 个字。") || cn.madeNote != "" {
		t.Fatalf("超长备注没挡下：%v", tt.Texts())
	}
}

// Signed in to another account, the last one's codes and list go and the
// node is asked again for this one.
func TestInvitesFollowTheAccount(t *testing.T) {
	cn := newFakeNode(t, "cn", "email")
	cn.admin = true
	h, _ := usersPage(t, cn)
	var copied []string
	h.a.copyText = func(s string) { copied = append(copied, s) }
	h.a.selectSettings()
	tt := h.settings(t)
	tt.Frame()
	mustClick(t, tt, "所有用户")
	tt.Frame()
	mustClick(t, tt, "生成邀请码")
	tt.Frame()
	if !tt.HasText("ABCDE-00001") {
		t.Fatalf("没生成：%v", tt.Texts())
	}
	cn.mu.Lock()
	cn.admin = false
	cn.mu.Unlock()
	h.a.cloud.session.Account = "u_other"
	tt.Frame()
	tt.Frame()
	if tt.HasText("ABCDE-00001") || tt.HasText("生成邀请码") || tt.HasText("邀请码") {
		t.Fatalf("换了账号还显示上一个账号的邀请码：%v", tt.Texts())
	}
	if n := strings.Count(strings.Join(cn.called(), "\n"), "GET /v1/admin/invites"); n < 2 {
		t.Fatalf("换账号后没重新问节点：%v", cn.called())
	}
}

// A read that fails says so with 重试, and does not ask again every frame.
func TestInvitesReadFails(t *testing.T) {
	cn := newFakeNode(t, "cn", "email")
	cn.admin = true
	h, _ := usersPage(t, cn)
	cn.srv.Close()
	h.a.selectSettings()
	tt := h.settings(t)
	tt.Frame()
	mustClick(t, tt, "所有用户")
	for range 5 {
		tt.Frame()
	}
	if !hasPart(tt.Texts(), "邀请码没读到") || !tt.HasText("重试") {
		t.Fatalf("读失败没说：%v", tt.Texts())
	}
}

// held keeps the App's background work until released, to answer out of order.
type held struct{ fns []func() }

func (q *held) hold(a *App) { a.dispatch = func(fn func()) { q.fns = append(q.fns, fn) } }

// release runs the i-th work held (and what it holds in turn waits).
func (q *held) release(i int) { fn := q.fns[i]; q.fns[i] = func() {}; fn() }

// invitesOpen is 所有用户 open on an admin account, the first read done.
func invitesOpen(t *testing.T) (*testApp, *fakeNode, *[]string) {
	t.Helper()
	cn := newFakeNode(t, "cn", "email")
	cn.admin = true
	h, _ := usersPage(t, cn)
	copied := &[]string{}
	h.a.copyText = func(s string) { *copied = append(*copied, s) }
	h.a.selectSettings()
	tt := h.settings(t)
	tt.Frame()
	mustClick(t, tt, "所有用户")
	tt.Frame()
	if !h.a.invites.admin {
		t.Fatal("管理员没认出来")
	}
	return h, cn, copied
}

// A code made for one account, answered after another signed in, is not
// shown or copied there (codex-sol).
func TestInvitesLateAnswerAfterSignOut(t *testing.T) {
	h, _, copied := invitesOpen(t)
	var q held
	q.hold(h.a)
	h.a.makeInvite()
	if len(q.fns) != 1 {
		t.Fatalf("生成没发出去：%d", len(q.fns))
	}
	other := *h.a.cloud.session
	other.Account = "u_bob"
	h.a.cloud.session = &other
	q.release(0)
	if len(*copied) != 0 || len(h.a.invites.made) != 0 {
		t.Fatalf("上一个账号的码进了下一个账号：%v %v", *copied, h.a.invites.made)
	}
	if h.a.invites.account != "u_bob" || h.a.invites.making {
		t.Fatalf("状态没重来：%+v", h.a.invites)
	}
}

// A read that left before a code was made does not take the new code out
// of the list; the invites are read once more (codex-sol).
func TestInvitesOldReadAfterMake(t *testing.T) {
	h, cn, _ := invitesOpen(t)
	var q held
	q.hold(h.a)
	h.a.refreshInvites() // out, answers late
	h.a.invites.forWhom = "小王"
	h.a.makeInvite()
	q.release(1) // the code comes first
	cn.mu.Lock()
	newest := cn.invites
	cn.invites = nil // what the read saw when it left
	cn.mu.Unlock()
	q.release(0)
	if len(h.a.invites.list) == 0 || h.a.invites.list[0].Note != "小王" {
		t.Fatalf("旧的读把新码盖掉了：%+v", h.a.invites.list)
	}
	cn.mu.Lock()
	cn.invites = newest
	cn.mu.Unlock()
	if len(q.fns) < 3 {
		t.Fatalf("没再读一次：%d", len(q.fns))
	}
	q.release(len(q.fns) - 1)
	if len(h.a.invites.list) != 1 || h.a.invites.list[0].Note != "小王" || h.a.invites.loading {
		t.Fatalf("再读后的列表：%+v", h.a.invites)
	}
}

// Refused as no admin when making a code, the section goes (codex-sol).
func TestInvitesMakeForbidden(t *testing.T) {
	h, cn, copied := invitesOpen(t)
	cn.mu.Lock()
	cn.admin = false
	cn.mu.Unlock()
	tt := h.settings(t)
	tt.Frame()
	mustClick(t, tt, "生成邀请码")
	tt.Frame()
	if tt.HasText("生成邀请码") || tt.HasText("邀请码") || len(*copied) != 0 {
		t.Fatalf("不再是管理员还显示邀请码：%v", tt.Texts())
	}
}
