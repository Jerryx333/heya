package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/locales"

	"heya/apps/desktop/internal/cloud"
	"heya/apps/desktop/internal/relay"
	"heya/apps/desktop/internal/ui/kit"
)

func trialShot(t *testing.T, tt *ui.Tester, name string) {
	t.Helper()
	if dir := os.Getenv("HEYA_TRIAL_SHOT"); dir != "" {
		tt.Frame()
		tt.Frame()
		saveShot(t, tt, filepath.Join(dir, name+".png"))
	}
}

func TestCloudTrialHTTPAndActivation(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	signInByEmail(t, h, newFakeNode(t, "cn", "email"))

	var expired, activated atomic.Bool
	deadline := testNow.Add(36 * time.Hour).Unix()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/account":
			if activated.Load() {
				// Activation must be cached even if the follow-up account read fails.
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			fmt.Fprintf(w, `{"account":"u_ann","trial":{"ends_at":%d},"activated":false,"contact_email":"support@example.com"}`, deadline)
		case "/v1/account/activate":
			var in map[string]string
			if r.Method != http.MethodPost || json.NewDecoder(r.Body).Decode(&in) != nil || in["code"] != "ABCDE-12345" {
				w.WriteHeader(http.StatusBadRequest)
				fmt.Fprint(w, `{"error":"bad-code"}`)
				return
			}
			activated.Store(true)
			w.WriteHeader(http.StatusNoContent)
		default:
			if expired.Load() && !activated.Load() {
				w.WriteHeader(http.StatusForbidden)
				fmt.Fprint(w, `{"error":"activation-required"}`)
				return
			}
			fmt.Fprint(w, `{"devices":[]}`)
		}
	}))
	t.Cleanup(srv.Close)
	cs := h.a.cloud
	cs.client = &cloud.Client{Nodes: []cloud.Node{{ID: "cn", API: srv.URL}}}
	h.a.observeCloudActivation()
	h.a.settingsTab = tabDevices
	h.a.refreshCloud()
	tt := h.settings(t)
	tt.Frame()
	if cs.account.Trial == nil || cs.account.Trial.EndsAt == nil || *cs.account.Trial.EndsAt != deadline || cs.account.IsActivated() ||
		cs.account.ContactEmail != "support@example.com" || !tt.HasText("试用还剩 2 天") || !tt.HasText("输入激活码") {
		t.Fatalf("试用字段或账号页不正确：%v", tt.Texts())
	}
	trialShot(t, tt, "试用中账号页")
	main := h.main(t)
	if !main.HasText("新任务") {
		t.Fatalf("试用中应显示功能区：%v", main.Texts())
	}
	expired.Store(true)
	session := cs.session
	signer, err := session.Signer()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cs.client.Devices(context.Background(), signer); cloud.Code(err) != "activation-required" || !h.a.trialExpired() {
		t.Fatalf("HTTP 403 未进入待激活：%v", err)
	}
	main.Frame()
	if main.HasText("新任务") {
		t.Fatal("到期后仍渲染功能区")
	}
	tt.Frame()
	for _, view := range []*ui.Tester{main, tt} {
		for _, want := range []string{locales.CloudTrialEnded(), "support@example.com", "激活"} {
			if !view.HasText(want) {
				t.Fatalf("缺少 %s：%v", want, view.Texts())
			}
		}
	}
	trialShot(t, main, "主窗口试用结束")
	cs.activation.code = "bad"
	h.a.activateCloud()
	main.Frame()
	if !main.HasText(locales.CloudActivationBadCode()) || !h.a.trialExpired() {
		t.Fatal("无效码没有显示错误")
	}
	cs.activation.code = " ABCDE-12345 "
	h.a.activateCloud()
	if !activated.Load() || h.a.trialExpired() || !cs.account.IsActivated() || cs.session != session {
		t.Fatal("激活后没有恢复同一会话")
	}
	stored, err := cloud.LoadSession(cs.blob)
	if err != nil || stored == nil || stored.Activated == nil || !*stored.Activated {
		t.Fatal("激活状态没有保存到会话")
	}
	tt.Frame()
	main.Frame()
	if tt.HasText("输入激活码") || main.HasText(locales.CloudTrialEnded()) || !main.HasText("新任务") {
		t.Fatal("激活后未恢复功能区和正常账号页")
	}
}

func TestCloudTrialDeadlineLocksDesktopEntrypoints(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	signInByEmail(t, h, newFakeNode(t, "cn", "email"))
	a := h.a
	items := a.menuItems(false)
	deadline := testNow.Unix()
	activated := false
	a.cloud.account.Activated = &activated
	a.cloud.account.Trial = &cloud.Trial{EndsAt: &deadline}
	a.sel = selChat
	for _, id := range []string{"newTask", "nextNeeds", "highlights", "today", "english", "search", "findInConversation"} {
		if item := a.keys.menus[id]; item != nil {
			item.Click(item, nil)
		} else {
			t.Fatalf("缺少快捷键 %s", id)
		}
	}
	items[len(items)-1].Submenu[0].Click(nil, nil)
	for _, index := range []int{1, 2, 3, 5} {
		item := a.trayMenu().Items()[index]
		item.Click(item, nil)
	}
	a.notificationClicked(chatNotificationPrefix + "1")
	if a.sel != selChat || a.findOpen || a.apps.side != "" || a.settingsOpen {
		t.Fatal("到期后的功能入口改变了页面")
	}
	main := h.main(t)
	if !main.HasText(locales.CloudTrialEnded()) || main.HasText(locales.NavNewTask()) ||
		!main.HasText(locales.CloudSignOut()) {
		t.Fatalf("到期主窗口内容不正确：%v", main.Texts())
	}
	// Keep the local deadline while the next account refresh is pending.
	a.cloud.loading = true
	a.keys.menus["settings"].Click(nil, nil)
	settings := h.settings(t)
	if !settings.HasText(locales.CloudAccountTitle()) || settings.HasText(locales.SettingsNavAi()) {
		t.Fatalf("设置未保留账号页：%v", settings.Texts())
	}
	a.ask = func(_, _, _, _ string) bool { return true }
	mustClick(t, main, locales.CloudSignOut())
	main.Frame()
	if a.cloud.session != nil || !main.HasText(locales.CloudSignInTitle()) {
		t.Fatalf("退出后未回到登录页：%v", main.Texts())
	}
}

func TestCloudTrialRelayClose4007(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	signInByEmail(t, h, newFakeNode(t, "cn", "email"))
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer ws.CloseNow()
		if _, _, err := ws.Read(r.Context()); err == nil {
			_ = ws.Close(websocket.StatusCode(4007), "")
		}
	}))
	t.Cleanup(srv.Close)
	tr := &relay.Transport{
		Config:               relay.Config{URL: "ws" + strings.TrimPrefix(srv.URL, "http")},
		OnActivationRequired: h.a.relayActivationRequired,
	}
	req, _ := http.NewRequestWithContext(t.Context(), http.MethodGet, "http://example.com/api/me", nil)
	if _, err := tr.RoundTrip(req); websocket.CloseStatus(err) != 4007 || !h.a.trialExpired() {
		t.Fatalf("WebSocket 4007 未进入待激活：%v", err)
	}
	tt := h.main(t)
	tt.Frame()
	if !tt.HasText("请联系管理员获取免费激活码") {
		t.Fatalf("没有联系邮箱时缺少管理员提示：%v", tt.Texts())
	}
}

func TestCloudTrialLegacyAccount(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	signInByEmail(t, h, newFakeNode(t, "cn", "email"))
	h.a.settingsTab = tabDevices
	tt := h.settings(t)
	tt.Frame()
	if !h.a.cloud.account.IsActivated() || h.a.trialExpired() || tt.HasText("输入激活码") {
		t.Fatalf("旧节点的已登录账号显示了试用或激活：%v", tt.Texts())
	}
}

func TestCloudUsersTrialLabels(t *testing.T) {
	node := newFakeNode(t, "cn", "email")
	node.admin = true
	h, _ := usersPage(t, node)
	deadline := testNow.Add(38 * time.Hour).Unix()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/admin/accounts" {
			fmt.Fprintf(w, `{"accounts":[{"account":"u_ann","activated":false,"trial_ends_at":%d},{"account":"u_zed","activated":false,"expired":true,"trial_ends_at":null},{"account":"u_new","activated":true,"trial_ends_at":null}]}`, deadline)
			return
		}
		node.serve(w, r)
	}))
	t.Cleanup(srv.Close)
	h.a.cloud.client = &cloud.Client{Nodes: []cloud.Node{{ID: "cn", API: srv.URL}}}
	h.a.selectSettings()
	tt := h.settings(t)
	tt.Frame()
	mustClick(t, tt, "所有用户")
	tt.Frame()
	for _, want := range []string{"激活码", "生成激活码", "试用还剩 2 天", "已过期", "已激活"} {
		if !tt.HasText(want) {
			t.Fatalf("所有用户缺少 %s：%v", want, tt.Texts())
		}
	}
	trialShot(t, tt, "所有用户与激活状态")
}

func TestCloudTrialCacheLocksOfflineStartup(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	legacy := newFakeNode(t, "cn", "email")
	signInByEmail(t, h, legacy)

	cs := h.a.cloud
	saved, err := cloud.LoadSession(cs.blob)
	if err != nil || saved == nil || saved.Activated != nil || h.a.trialExpired() {
		t.Fatal("无缓存的旧会话应沿用旧版行为")
	}
	deadline := testNow.Unix()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/account" {
			fmt.Fprintf(w, `{"account":"u_ann","trial":{"ends_at":%d},"activated":false}`, deadline)
			return
		}
		w.WriteHeader(http.StatusForbidden)
		fmt.Fprint(w, `{"error":"activation-required"}`)
	}))
	t.Cleanup(srv.Close)
	cs.client = &cloud.Client{Nodes: []cloud.Node{{ID: "cn", API: srv.URL}}}
	h.a.refreshCloud()
	srv.Close()

	h.a.cloud = newCloudStateFor(cs.client.Nodes, cs.blob, "cn")
	main := h.main(t)
	if !main.HasText(locales.CloudTrialEnded()) || main.HasText(locales.NavNewTask()) {
		t.Fatalf("离线重启时未从缓存上锁：%v", main.Texts())
	}
	h.a.refreshCloud()
	main.Frame()
	if !h.a.trialExpired() {
		t.Fatal("联网刷新失败后丢失了缓存的截止时间")
	}
	h.a.cloud.client = &cloud.Client{Nodes: []cloud.Node{legacy.node()}}
	h.a.refreshCloud()
	if !h.a.trialExpired() {
		t.Fatal("切换到不返回试用字段的旧节点后丢失了同一账号的截止时间")
	}
}

func TestCloudActivationForbiddenRefreshesAndUnlocks(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	signInByEmail(t, h, newFakeNode(t, "cn", "email"))
	cs := h.a.cloud
	cs.activation.required = true
	var reads atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/account/activate":
			w.WriteHeader(http.StatusForbidden)
			fmt.Fprint(w, `{"error":"forbidden"}`)
		case "/v1/account":
			reads.Add(1)
			fmt.Fprint(w, `{"account":"u_ann","activated":true}`)
		default:
			fmt.Fprint(w, `{"devices":[]}`)
		}
	}))
	t.Cleanup(srv.Close)
	cs.client = &cloud.Client{Nodes: []cloud.Node{{ID: "cn", API: srv.URL}}}
	main := h.main(t)
	if !main.HasText(locales.CloudTrialEnded()) {
		t.Fatal("测试前应处于上锁状态")
	}
	cs.activation.code = "ABCDE-12345"
	h.a.activateCloud()
	main.Frame()
	saved, err := cloud.LoadSession(cs.blob)
	if reads.Load() == 0 || cs.activation.err != "" || h.a.trialExpired() ||
		!main.HasText(locales.NavNewTask()) || err != nil || saved == nil || saved.Activated == nil || !*saved.Activated {
		t.Fatalf("收到 forbidden 后未立即刷新并恢复：%v", main.Texts())
	}
}

func TestCloudTrialRemainingRounding(t *testing.T) {
	for _, tc := range []struct {
		left time.Duration
		want string
	}{
		{time.Nanosecond, "试用还剩 1 小时"},
		{time.Hour + time.Minute, "试用还剩 2 小时"},
		{24*time.Hour - time.Minute, "试用还剩 24 小时"},
		{24 * time.Hour, "试用还剩 1 天"},
		{24*time.Hour + time.Minute, "试用还剩 2 天"},
	} {
		if got := kit.TrialRemaining(tc.left); got != tc.want {
			t.Errorf("剩余 %v 显示 %q，期望 %q", tc.left, got, tc.want)
		}
	}
}

func TestCloudUsersHideTrialWhenAdminAccountsFails(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
	}{
		{"旧节点", http.StatusNotFound},
		{"非管理员", http.StatusForbidden},
		{"网络失败", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			node := newFakeNode(t, "cn", "email")
			h, _ := usersPage(t, node)
			var reads atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/v1/admin/accounts" {
					node.serve(w, r)
					return
				}
				reads.Add(1)
				if tc.status == 0 {
					conn, _, err := http.NewResponseController(w).Hijack()
					if err == nil {
						conn.Close()
					}
					return
				}
				w.WriteHeader(tc.status)
			}))
			t.Cleanup(srv.Close)
			h.a.cloud.client = &cloud.Client{Nodes: []cloud.Node{{ID: "cn", API: srv.URL}}}
			h.a.selectSettings()
			tt := h.settings(t)
			tt.Frame()
			mustClick(t, tt, "所有用户")
			tt.Frame()
			if reads.Load() == 0 || !tt.HasText("a***@qq.com") || tt.HasText("已激活") || tt.HasText("已过期") || hasPart(tt.Texts(), "试用还剩") {
				t.Fatalf("读取失败时显示了试用状态或丢了用户列表：%v", tt.Texts())
			}
		})
	}
}
