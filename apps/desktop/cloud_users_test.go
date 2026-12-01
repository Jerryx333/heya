package main

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

func (a *testAPI) CloudUsers(_ context.Context, fresh bool) (heyaapi.CloudUsers, error) {
	a.mu.Lock()
	gate := a.cloudUsersGate
	a.mu.Unlock()
	if gate != nil {
		<-gate
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if fresh {
		a.cloudUsersFresh++
	}
	if a.cloudUsersErr != nil {
		return heyaapi.CloudUsers{}, a.cloudUsersErr
	}
	if a.cloudUsers == nil {
		return heyaapi.CloudUsers{}, heyaapi.ErrNoCloudUsers
	}
	return *a.cloudUsers, nil
}

func (a *testAPI) CloudUsersLast(context.Context) (heyaapi.CloudUsers, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	switch {
	case a.cloudUsersLast != nil:
		return *a.cloudUsersLast, nil
	case a.cloudUsers == nil && a.cloudUsersErr == nil:
		return heyaapi.CloudUsers{}, heyaapi.ErrNoCloudUsers
	}
	return heyaapi.CloudUsers{}, &heyaapi.Error{Status: 400, Code: "invalid"}
}

// 所有用户: only when heya has the page. Each account says how it
// signs in and when it was last here; a Mac's records (Heya, its engine,
// reinstalls) are one row; removed machines are one quiet line; accounts
// never seen go last; 刷新 asks heya to read again.
func TestCloudUsersTab(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectSettings()
	tt := h.settings(t)
	tt.Frame()
	if tt.HasText("所有用户") {
		t.Fatal("heya 没有这页时不该出现「所有用户」")
	}
	now := h.a.now()
	at := func(d time.Duration) *time.Time { v := now.Add(-d).UTC(); return &v }
	api.mu.Lock()
	api.cloudUsers = &heyaapi.CloudUsers{At: now.UnixMilli(), Ops: 22, Sync: "两个节点记录一致，各 22 条", Accounts: []heyaapi.CloudUser{
		{ID: "u_a", Region: "intl", Created: *at(40 * time.Hour), Identities: []string{"z***@gmail.com"}, Devices: []heyaapi.CloudUserDevice{
			{ID: "d_1", Kind: "client", Name: "验收手机", Added: *at(40 * time.Hour)},
			{ID: "d_0", Kind: "host", Name: "旧 Mac", Added: *at(40 * time.Hour), Revoked: at(30 * time.Hour)},
		}},
		{ID: "u_b", Region: "intl", Created: *at(39 * time.Hour), Identities: []string{"google: a***@gmail.com"}, Devices: []heyaapi.CloudUserDevice{
			{ID: "d_9", Kind: "client", Platform: "ios", Name: "iPhone", Added: *at(38 * time.Hour), Revoked: at(37 * time.Hour)},
			{ID: "d_2", Kind: "client", Platform: "mac", Name: "ExampleMacBook-Pro", Added: *at(36 * time.Hour), LastSeen: at(time.Minute)},
			{ID: "d_5", Kind: "host", Name: "ExampleMacBook-Pro", Added: *at(35 * time.Hour), LastSeen: at(3 * time.Minute)},
			{ID: "d_3", Kind: "client", Platform: "ios", Name: "iPhone", Added: *at(34 * time.Hour), LastSeen: at(20 * time.Minute)},
			{ID: "d_4", Kind: "client", Platform: "ios", Name: "旧 iPhone", Added: *at(38 * time.Hour), Revoked: at(37 * time.Hour)},
		}},
		{ID: "u_c", Region: "intl", Created: *at(30 * time.Hour), Identities: []string{"github: example-owner"}, Devices: []heyaapi.CloudUserDevice{
			{ID: "d_6", Kind: "client", Platform: "mac", Name: "Apple-Virtual-Machine-1", Added: *at(30 * time.Hour), LastSeen: at(29 * time.Hour)},
			{ID: "d_7", Kind: "host", Name: "Apple-Virtual-Machine-1", Added: *at(29 * time.Hour), LastSeen: at(28 * time.Hour)},
			{ID: "d_8", Kind: "host", Name: "Apple-Virtual-Machine-1", Added: *at(28 * time.Hour), LastSeen: at(27 * time.Hour)},
		}},
	}}
	api.mu.Unlock()
	h.a.selectSettings()
	tt.Frame()
	if !tt.HasText("所有用户") {
		t.Fatalf("heya 有这页却没出现「所有用户」：%v", tt.Texts())
	}
	mustClick(t, tt, "所有用户")
	tt.Frame()
	texts := tt.Texts()
	for _, want := range []string{"3 个账号，今天 1 个上过线，4 台设备在用。", "z***@gmail.com", "邮箱登录", "Google 登录", "GitHub 登录", "example-owner", "刚刚在线", "手机可以连它", "最近在线 20 分钟前", "没上过线", "已移除：旧 Mac", "已移除：旧 iPhone", "刷新"} {
		if !slices.ContainsFunc(texts, func(s string) bool { return strings.Contains(s, want) }) {
			t.Fatalf("少了「%s」：%v", want, texts)
		}
	}
	// One row per machine, however many records it has; nothing about node bookkeeping when they agree.
	count := func(want string) (n int) {
		for _, s := range texts {
			if s == want {
				n++
			}
		}
		return n
	}
	if count("Apple-Virtual-Machine-1") != 1 || count("ExampleMacBook-Pro") != 1 || count("iPhone") != 1 {
		t.Fatalf("同一台设备没合成一行：%v", texts)
	}
	if slices.ContainsFunc(texts, func(s string) bool { return strings.Contains(s, "google:") || strings.Contains(s, "记录一致") }) {
		t.Fatalf("还有看不懂的字样：%v", texts)
	}
	// Seen last comes first; the account never seen is last.
	order := func(s string) int { return slices.Index(texts, s) }
	if !(order("a***@gmail.com") < order("example-owner") && order("example-owner") < order("z***@gmail.com")) {
		t.Fatalf("没按最近在线排：%v", texts)
	}
	cloudShot(t, tt, "cloud-users")
	mustClick(t, tt, "刷新")
	tt.Frame()
	api.mu.Lock()
	fresh := api.cloudUsersFresh
	api.cloudUsers.Sync = "注意：海外节点 64 条、国内节点 60 条，还没同步齐"
	api.mu.Unlock()
	if fresh != 1 {
		t.Fatalf("刷新没让 heya 重读：%d", fresh)
	}
	mustClick(t, tt, "刷新")
	tt.Frame()
	if !tt.HasText("两台服务器的记录还没对齐（海外 64 条、国内 60 条），过几分钟再刷新。") {
		t.Fatalf("两台服务器对不上时没说：%v", tt.Texts())
	}
}

// A first read that fails (heya timed out reaching the nodes) keeps the tab,
// with the error and 重试, which reads again.
func TestCloudUsersFirstReadFails(t *testing.T) {
	api := &testAPI{cloudUsersErr: errors.New("boom")}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectSettings()
	tt := h.settings(t)
	tt.Frame()
	if !tt.HasText("所有用户") {
		t.Fatalf("读失败时标签不见了：%v", tt.Texts())
	}
	mustClick(t, tt, "所有用户")
	tt.Frame()
	if !tt.HasText("重试") || !slices.ContainsFunc(tt.Texts(), func(s string) bool { return s == "没读到" }) {
		t.Fatalf("没有错误和重试：%v", tt.Texts())
	}
	api.mu.Lock()
	api.cloudUsersErr, api.cloudUsers = nil, &heyaapi.CloudUsers{Accounts: []heyaapi.CloudUser{{ID: "u_a", Identities: []string{"a***@x.com"}}}}
	api.mu.Unlock()
	mustClick(t, tt, "重试")
	tt.Frame()
	if !tt.HasText("a***@x.com") {
		t.Fatalf("重试后没读到：%v", tt.Texts())
	}
}

//: the read takes 10–30 s; the tab and heya's last list show at once while
// it runs, and the new list replaces it when it ends.
func TestCloudUsersTabBeforeTheRead(t *testing.T) {
	gate := make(chan struct{})
	now := time.Now()
	last := heyaapi.CloudUsers{At: now.Add(-time.Hour).UnixMilli(), Accounts: []heyaapi.CloudUser{{ID: "u_a", Identities: []string{"old***@x.com"}}}}
	api := &testAPI{cloudUsersGate: gate, cloudUsersLast: &last,
		cloudUsers: &heyaapi.CloudUsers{At: now.UnixMilli(), Accounts: []heyaapi.CloudUser{{ID: "u_a", Identities: []string{"new***@x.com"}}}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.dispatch = func(fn func()) { go fn() } // the slow read waits on gate
	h.a.selectSettings()
	tt := h.settings(t)
	waitFor(t, func() bool { tt.Frame(); return tt.HasText("所有用户") })
	mustClick(t, tt, "所有用户")
	tt.Frame()
	if !tt.HasText("old***@x.com") {
		t.Fatalf("慢读没完时没先显示上次的名单：%v", tt.Texts())
	}
	close(gate)
	waitFor(t, func() bool { tt.Frame(); return tt.HasText("new***@x.com") })
}
