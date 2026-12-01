package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/cloud"
	"heya/apps/desktop/internal/firstrun"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/heyacli"
	"heya/apps/desktop/locales"
)

// fakeNode is a cloud node in memory: sign-in by email (code 123456) and
// GitHub, the account's devices, renaming, removing and enrolment.
type fakeNode struct {
	id       string
	identity string // what /v1/account lists
	methods  []string
	via      map[string]string
	// Device codes: waiting maps a user code to the device that shows it
	// here; approved lists those let in. pollPending is how many polls
	// answer pending before this node approves its own code.
	waiting     map[string]cloud.Asking
	approved    []string
	pollPending int
	refuseName  string // a device whose rename fails
	invite      string // set: a sign-in must bring this invite code
	admin       bool   // the account may make and list invites
	invites     []cloud.Invite
	madeNote    string
	madeDays    int
	//: offer: what a sign-in or a link proves is another account's;
	// merged: tokens said yes to; linked: methods added.
	offer  bool
	merged []string
	linked []string
	// offerCode: the offer needs a code mailed to its address (GitHub's);
	// mergeMails: codes mailed for it. suggest: suggestEmail with a sign-in.
	// old: a node from before  (code finish answers 204).
	offerCode  bool
	mergeMails int
	suggest    string
	old        bool
	// useEmail: a new GitHub account with an account's address, no invite ( 复审);
	// mergeGone: the merge offer is gone on the node.
	useEmail  bool
	mergeGone bool
	mu        sync.Mutex
	devices   []cloud.Device
	keys      map[string][]byte // device → public key it signed in with
	calls     []string
	srv       *httptest.Server
}

func newFakeNode(t *testing.T, id string, methods ...string) *fakeNode {
	n := &fakeNode{id: id, identity: "a***@qq.com", methods: methods, keys: map[string][]byte{}}
	n.srv = httptest.NewServer(http.HandlerFunc(n.serve))
	t.Cleanup(n.srv.Close)
	return n
}

func (n *fakeNode) node() cloud.Node { return cloud.Node{ID: n.id, API: n.srv.URL} }

func (n *fakeNode) called() []string {
	n.mu.Lock()
	defer n.mu.Unlock()
	return slices.Clone(n.calls)
}

func (n *fakeNode) serve(w http.ResponseWriter, r *http.Request) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.calls = append(n.calls, r.Method+" "+r.URL.Path)
	body, _ := io.ReadAll(r.Body)
	reply := func(status int, v any) {
		w.WriteHeader(status)
		if v != nil {
			json.NewEncoder(w).Encode(v)
		}
	}
	signed := r.Header.Get("X-Heya-Device")
	if signed != "" && !slices.ContainsFunc(n.devices, func(d cloud.Device) bool { return d.ID == signed }) {
		reply(403, map[string]string{"error": "revoked"})
		return
	}
	switch {
	case r.URL.Path == "/v1/auth/methods":
		reply(200, map[string]any{"node": n.id, "methods": n.methods, "via": n.via})
	case r.URL.Path == "/v1/auth/code/start":
		reply(200, map[string]any{"flow": "f_mail", "resend": 60})
	case r.URL.Path == "/v1/auth/oauth/github/start":
		reply(200, map[string]any{"flow": "f_gh", "url": "https://github.example/login?state=s"})
	case r.URL.Path == "/v1/auth/code/finish" || r.URL.Path == "/v1/auth/oauth/finish":
		var in struct {
			Code, Result string
			Device       struct {
				Name, Invite string
				Key          []byte
			}
		}
		json.Unmarshal(body, &in)
		if in.Code != "" && in.Code != "123456" || in.Result != "" && in.Result != "ok" {
			reply(400, map[string]string{"error": "bad-code"})
			return
		}
		if n.useEmail && in.Device.Invite == "" {
			reply(403, map[string]string{"error": "use-email"})
			return
		}
		if n.invite != "" && in.Device.Invite != n.invite {
			reply(403, map[string]string{"error": "invite-required"})
			return
		}
		id := fmt.Sprintf("d_%d", len(n.devices)+1)
		n.keys[id] = in.Device.Key
		n.devices = append(n.devices, cloud.Device{ID: id, Kind: "client", Name: in.Device.Name, Added: testNow.UnixMilli()})
		out := map[string]any{"account": "u_ann", "device": id, "new": true}
		if n.offer {
			m := map[string]any{"token": "m_login", "identities": []string{"a***@corp.com"}, "devices": []map[string]string{{"kind": "client", "platform": "ios", "name": "Ann 的 iPhone"}}}
			if n.offerCode {
				m["codeTo"] = "a***@corp.com"
			}
			out["merge"] = m
		}
		if n.suggest != "" {
			out["suggestEmail"] = n.suggest
		}
		reply(200, out)
	case r.URL.Path == "/v1/identities/oauth/github/start":
		reply(200, map[string]any{"flow": "f_link", "url": "https://github.example/link?state=s"})
	case r.URL.Path == "/v1/identities/code/start":
		reply(200, map[string]any{"flow": "f_linkmail", "resend": 60})
	case r.URL.Path == "/v1/identities/oauth/finish" || r.URL.Path == "/v1/identities/code/finish":
		var in struct{ Flow, Code, Result string }
		json.Unmarshal(body, &in)
		if in.Code != "" && in.Code != "123456" || in.Result != "" && in.Result != "ok" {
			reply(400, map[string]string{"error": "bad-code"})
			return
		}
		if n.offer {
			reply(200, map[string]any{"linked": false, "merge": map[string]any{"token": "m_" + in.Flow, "identities": []string{"github: ann"}, "devices": []map[string]string{{"kind": "host", "name": "example-mac-a"}}}})
			return
		}
		n.linked = append(n.linked, in.Flow)
		if n.old {
			w.WriteHeader(204)
			return
		}
		reply(200, map[string]any{"linked": true})
	case r.URL.Path == "/v1/account/merge":
		var in struct{ Token, Code string }
		json.Unmarshal(body, &in)
		if n.mergeGone {
			reply(410, map[string]string{"error": "flow-gone"})
			return
		}
		if n.offerCode && in.Code == "" {
			n.mergeMails++
			reply(202, map[string]any{"codeTo": "a***@corp.com"})
			return
		}
		if n.offerCode && in.Code != "123456" {
			reply(400, map[string]string{"error": "bad-code"})
			return
		}
		n.merged = append(n.merged, in.Token)
		reply(200, map[string]any{"account": "u_old"})
	case r.URL.Path == "/v1/auth/device/start":
		var in struct {
			Device struct {
				Name, Platform string
				Key            []byte
			}
		}
		json.Unmarshal(body, &in)
		n.keys["dc"] = in.Device.Key
		reply(200, map[string]any{"deviceCode": "dc_secret", "userCode": "WXYZ-2345", "expiresIn": 600, "interval": 1})
	case r.URL.Path == "/v1/auth/device/poll":
		if n.pollPending > 0 {
			n.pollPending--
			reply(428, map[string]string{"error": "pending"})
			return
		}
		id := fmt.Sprintf("d_%d", len(n.devices)+1)
		n.keys[id] = n.keys["dc"]
		n.devices = append(n.devices, cloud.Device{ID: id, Kind: "client", Platform: "mac", Name: "新 Mac", Added: testNow.UnixMilli()})
		reply(200, map[string]any{"account": "u_ann", "device": id})
	case r.URL.Path == "/v1/auth/device/show" || r.URL.Path == "/v1/auth/device/approve":
		var in struct{ UserCode string }
		json.Unmarshal(body, &in)
		a, ok := n.waiting[in.UserCode]
		if !ok || slices.Contains(n.approved, in.UserCode) {
			reply(410, map[string]string{"error": "flow-gone"})
			return
		}
		if strings.HasSuffix(r.URL.Path, "/approve") {
			n.approved = append(n.approved, in.UserCode)
			reply(200, map[string]any{"device": a.Device})
			return
		}
		reply(200, a)
	case r.URL.Path == "/v1/account":
		account := "u_ann"
		if len(n.merged) > 0 {
			account = "u_old"
		}
		reply(200, map[string]any{"account": account, "region": n.id, "identities": []string{n.identity}, "device": signed})
	case r.URL.Path == "/v1/devices":
		out := []cloud.Device{}
		for _, d := range n.devices {
			d.Self = d.ID == signed
			out = append(out, d)
		}
		reply(200, map[string]any{"devices": out})
	case r.URL.Path == "/v1/admin/invites":
		if !n.admin {
			reply(403, map[string]string{"error": "forbidden"})
			return
		}
		if r.Method == http.MethodPost {
			var in struct {
				Note string
				Days int
			}
			json.Unmarshal(body, &in)
			n.madeNote, n.madeDays = in.Note, in.Days
			n.invites = append([]cloud.Invite{{Note: in.Note, Expires: testNow.Add(14 * 24 * time.Hour).Unix(), Added: testNow.UnixMilli()}}, n.invites...)
			reply(200, map[string]any{"code": fmt.Sprintf("ABCDE-%05d", len(n.invites)), "expires": testNow.Add(14 * 24 * time.Hour).Unix()})
			return
		}
		reply(200, map[string]any{"invites": n.invites})
	case r.URL.Path == "/v1/hosts/enroll":
		reply(200, map[string]any{"code": "ENROLLCODE", "expiresIn": 300})
	case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/v1/devices/"):
		id := strings.TrimPrefix(r.URL.Path, "/v1/devices/")
		n.devices = slices.DeleteFunc(n.devices, func(d cloud.Device) bool { return d.ID == id })
		reply(204, nil)
	case strings.HasSuffix(r.URL.Path, "/name"):
		var in struct{ Name string }
		json.Unmarshal(body, &in)
		id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/v1/devices/"), "/name")
		if id == n.refuseName {
			reply(500, map[string]string{"error": "internal"})
			return
		}
		for i := range n.devices {
			if n.devices[i].ID == id {
				n.devices[i].Name = in.Name
			}
		}
		reply(204, nil)
	default:
		reply(404, map[string]string{"error": "not-found"})
	}
}

// fakePending is heya's /api/cloud/pending for a testAPI.
type fakePending struct {
	mu      sync.Mutex
	list    []heyaapi.CloudPending
	answers []string
	// hold, when set, keeps the next read waiting until it is closed, with the list as it was when asked.
	hold chan struct{}
	held chan struct{} // closed once the held read has its list
}

var pendingFor sync.Map // *testAPI → *fakePending

func (api *testAPI) cloudPending() *fakePending {
	v, _ := pendingFor.LoadOrStore(api, &fakePending{})
	return v.(*fakePending)
}

func (api *testAPI) CloudPending(context.Context) ([]heyaapi.CloudPending, error) {
	p := api.cloudPending()
	p.mu.Lock()
	list, hold, held := slices.Clone(p.list), p.hold, p.held
	p.hold, p.held = nil, nil
	p.mu.Unlock()
	if hold != nil {
		close(held)
		<-hold
	}
	return list, nil
}

func (api *testAPI) CloudAllow(_ context.Context, device string, accept bool) error {
	p := api.cloudPending()
	p.mu.Lock()
	defer p.mu.Unlock()
	p.answers = append(p.answers, fmt.Sprintf("%s=%v", device, accept))
	// As heya answers (src/cloud/routes.ts): a device no longer pending is 404 not-found.
	if !slices.ContainsFunc(p.list, func(q heyaapi.CloudPending) bool { return q.Device == device }) {
		return &heyaapi.Error{Status: 404, Code: "not-found"}
	}
	p.list = slices.DeleteFunc(p.list, func(q heyaapi.CloudPending) bool { return q.Device == device })
	return nil
}

// cloudShot saves the main window in light and dark under HEYA_SHOT.
func cloudShot(t *testing.T, tt *ui.Tester, name string) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		return
	}
	for _, dark := range []bool{false, true} {
		tt.SetDark(dark)
		tt.Frame()
		tt.Frame()
		saveShot(t, tt, filepath.Join(dir, name+map[bool]string{false: "-light", true: "-dark"}[dark]+".png"))
	}
	tt.SetDark(false)
}

// Signing in on the account tab with an email code uses the key Heya is
// paired with (heya knows the Mac by it); the devices list, renaming and
// removing work; this Mac's heya joins with Heya's key trusted and the node
// that gave the code first.
func TestCloudAccountTab(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	cn, intl := newFakeNode(t, "cn", "email", "github"), newFakeNode(t, "intl", "email", "github", "google")
	cn.via = map[string]string{"google": "intl"}
	blob := &cloud.MemoryBlob{}
	h.a.cloud = newCloudStateFor([]cloud.Node{intl.node(), cn.node()}, blob, "cn")
	h.a.loadMethods()
	h.a.selectSettings()
	h.a.settingsTab = tabDevices
	tt := h.settings(t)
	tt.Frame()
	// No region to choose: every method is listed, Google too though cn sends it to intl.
	if !tt.HasText("发验证码") || !tt.HasText("用 GitHub 登录") || !tt.HasText("用 Google 登录") || tt.HasText("海外") || tt.HasText("你在") {
		t.Fatalf("登录方式没列全或还在让人选地区：%v", tt.Texts())
	}
	cloudShot(t, tt, "cloud-signin")
	h.a.cloud.email = "ann@qq.com"
	mustClick(t, tt, "发验证码")
	tt.Frame()
	if !tt.HasText("验证码已发到 ann@qq.com，5 分钟内有效。没收到就看看垃圾邮件。") {
		t.Fatalf("没到填验证码那步：%v", tt.Texts())
	}
	cloudShot(t, tt, "cloud-code")
	h.a.cloud.code = "000000"
	mustClick(t, tt, "登录")
	tt.Frame()
	if !tt.HasText("验证码不对，再看一眼邮件。") || h.a.cloud.session != nil {
		t.Fatal("错的验证码登录了")
	}
	h.a.cloud.code = "123456"
	mustClick(t, tt, "登录")
	if h.a.cloud.session == nil || h.a.cloud.session.Who != "a***@qq.com" {
		t.Fatalf("session %v", h.a.cloud.session)
	}
	// The key it signed in with is the paired one.
	creds, _ := h.store.Load()
	key, _ := creds.Key()
	paired, _ := key.PublicKey.Bytes()
	if string(cn.keys["d_1"]) != string(paired) {
		t.Fatal("登录用的不是配对的那把钥匙")
	}
	if stored, _ := cloud.LoadSession(blob); stored == nil || stored.Device != "d_1" {
		t.Fatal("没存下登录")
	}
	// Another device in the account, and a Mac's heya.
	cn.mu.Lock()
	cn.devices = append(cn.devices, cloud.Device{ID: "d_9", Kind: "client", Name: "Ann 的 iPhone", Added: testNow.UnixMilli()},
		cloud.Device{ID: "d_o", Kind: "host", Name: "办公室 Mac", Online: true, Added: testNow.UnixMilli()})
	cn.mu.Unlock()
	h.a.refreshCloud()
	tt.Frame()
	for _, want := range []string{"Ann 的 iPhone", "办公室 Mac", "这台", "这台 Mac · 正在接通手机 · 2026-10-27 加入"} {
		if !tt.HasText(want) {
			t.Fatalf("账号页没有 %q：%v", want, tt.Texts())
		}
	}
	// Signed in is all it takes: no join button to find.
	if tt.HasText("加入账号") || tt.HasText("手机连这台 Mac") {
		t.Fatalf("登录了还要另点加入：%v", tt.Texts())
	}
	// Join: an enrolment code, then heya app cloud join with Heya's key.
	var ran []string
	run := heyacli.RunCloud
	t.Cleanup(func() { heyacli.RunCloud = run })
	heyacli.RunCloud = func(_ context.Context, args ...string) ([]byte, error) {
		ran = append(ran, strings.Join(args, " "))
		if args[0] == "status" {
			return []byte(`{"joined":false}`), nil
		}
		return []byte(`{"account":"u_ann","device":"d_h","hostKey":"x"}`), nil
	}
	cn.mu.Lock()
	cn.devices = append(cn.devices, cloud.Device{ID: "d_h", Kind: "host", Name: "Ann 的 MacBook", Online: true, Added: testNow.UnixMilli()})
	cn.mu.Unlock()
	h.a.cloudTick(context.Background(), h.a.state.Snapshot())
	tt.Frame()
	trust, _ := heyaapi.PublicKeyBase64(&key.PublicKey)
	want := "join ENROLLCODE --trust " + trust + " --api " + cn.srv.URL + "?node=cn --api " + intl.srv.URL + "?node=intl"
	if len(ran) != 2 || ran[1] != want || !h.a.cloud.session.Joined {
		t.Fatalf("入网命令 %q", ran)
	}
	// One Mac, one row: its heya is folded into 「这台」.
	if !tt.HasText("这台 Mac · 手机可以连 · 2026-10-27 加入") || tt.HasText("Ann 的 MacBook") || !strings.Contains(strings.Join(tt.Texts(), " "), "Mac 2 台") {
		t.Fatalf("这台 Mac 没合成一行：%v", tt.Texts())
	}
	// Rename and remove.
	h.a.cloud.renaming, h.a.cloud.renameText = "d_9", "旧手机"
	tt.Frame()
	scrollTo(tt, "保存")
	requireSameButtonHeight(t, tt, "取消", "保存")
	cloudShot(t, tt, "cloud-device-rename")
	mustClick(t, tt, "保存")
	var asked []string
	h.a.ask = func(title, message, _, _ string) bool { asked = append(asked, message); return true }
	tt.Frame()
	if !tt.HasText("旧手机") {
		t.Fatal("改名没显示")
	}
	cloudShot(t, tt, "cloud-account")
	h.a.removeDevice(h.a.cloud.devices[1])
	tt.Frame()
	if len(asked) != 1 || !strings.Contains(asked[0], "旧手机") || slices.ContainsFunc(h.a.cloud.devices, func(d cloud.Device) bool { return d.ID == "d_9" }) || !tt.HasText("已移除「旧手机」") {
		t.Fatalf("移除：问了 %q，页面 %v", asked, tt.Texts())
	}
	// Signing out removes this Mac and forgets the session.
	h.a.signOut()
	tt.Frame()
	if h.a.cloud.session != nil || blob.Data != nil || !tt.HasText("发验证码") {
		t.Fatal("退出登录没清干净")
	}
	if c := cn.called(); !slices.Contains(c, "DELETE /v1/devices/d_1") {
		t.Fatalf("退出没移除自己：%v", c)
	}
}

// When the region's node does not answer, the other one does, and the
// page says so; GitHub sign-in opens the browser and finishes from the
// heya://login link.
func TestCloudSignInFailsOverAndGitHub(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	intl := newFakeNode(t, "intl", "email", "github")
	down := httptest.NewServer(http.NotFoundHandler())
	down.Close()
	h.a.cloud = newCloudStateFor([]cloud.Node{{ID: "cn", API: down.URL}, intl.node()}, &cloud.MemoryBlob{}, "cn")
	h.a.loadMethods()
	h.a.selectSettings()
	h.a.settingsTab = tabDevices
	tt := h.settings(t)
	tt.Frame()
	if !tt.HasText("用 GitHub 登录") {
		t.Fatalf("没换到海外节点：%v", tt.Texts())
	}
	mustClick(t, tt, "用 GitHub 登录")
	tt.Frame()
	if got := tt.OpenedURLs(); len(got) != 1 || got[0] != "https://github.example/login?state=s" {
		t.Fatalf("打开了 %v", got)
	}
	if !tt.HasText("已在浏览器打开 GitHub 登录页。在那边登录、点授权，会自动回到 Heya。") {
		t.Fatalf("没显示在等浏览器：%v", tt.Texts())
	}
	cloudShot(t, tt, "cloud-github-wait")
	h.a.oauthURL("heya://login?r=ok")
	if h.a.cloud.session == nil || h.a.cloud.session.Who != "GitHub" {
		t.Fatal("GitHub 回跳后没登录")
	}
	//: the page names the account, not just the way in, and the
	// sign-in from Settings brings this Mac's heya in without a click.
	intl.mu.Lock()
	intl.identity = "github: a***@github.example"
	intl.mu.Unlock()
	h.a.refreshCloud()
	tt.Frame()
	if !tt.HasText("a***@github.example") || !tt.HasText("GitHub") {
		t.Fatalf("账号页没写是哪个账号：%v", tt.Texts())
	}
	var ran []string
	run := heyacli.RunCloud
	t.Cleanup(func() { heyacli.RunCloud = run })
	heyacli.RunCloud = func(_ context.Context, args ...string) ([]byte, error) {
		ran = append(ran, args[0])
		if args[0] == "status" {
			return []byte(`{"joined":true,"account":"u_ann","device":"d_old","revoked":true}`), nil
		}
		return []byte(`{"account":"u_ann","device":"d_h","hostKey":"x"}`), nil
	}
	intl.mu.Lock()
	intl.devices = append(intl.devices, cloud.Device{ID: "d_h", Kind: "host", Name: "这台 Mac", Online: true, Added: testNow.UnixMilli()})
	intl.mu.Unlock()
	h.a.cloudTick(context.Background(), h.a.state.Snapshot())
	tt.Frame()
	if !slices.Equal(ran, []string{"status", "join"}) || !h.a.cloud.session.Joined {
		t.Fatalf("设置里登录后被移出的 Mac 没自己加回账号：%q %q %q", ran, h.a.cloud.joinErr, h.a.cloud.session.Account)
	}
}

// signInByEmail signs the test Heya in to cn by email: Heya is used signed
// in, signed out its window is the sign-in page alone.
func signInByEmail(t *testing.T, h *testApp, cn *fakeNode) *ui.Tester {
	t.Helper()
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
	if h.a.cloud.session == nil {
		t.Fatal("没登录")
	}
	return tt
}

// A device that joined the account is told once (: it can use this Mac
// already); 「知道了」 tells heya it was seen.
func TestCloudAllowNewDevice(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	cn := newFakeNode(t, "cn", "email")
	tt := signInByEmail(t, h, cn)
	api.cloudPending().list = []heyaapi.CloudPending{{Device: "d_9", Name: "Ann 的 iPhone"}}
	h.a.cloudTick(context.Background(), h.a.state.Snapshot())
	tt.Frame()
	if !tt.HasText("「Ann 的 iPhone」加入了你的 Heya 账号") || tt.HasText("482 913") {
		t.Fatalf("没弹新设备加入：%v", tt.Texts())
	}
	cloudShot(t, tt, "cloud-allow")
	mustClick(t, tt, "知道了")
	tt.Frame()
	if got := api.cloudPending().answers; len(got) != 1 || got[0] != "d_9=true" {
		t.Fatalf("answers %v", got)
	}
	// Asked once: the same device does not pop up again this run.
	api.cloudPending().list = []heyaapi.CloudPending{{Device: "d_9", Name: "Ann 的 iPhone"}}
	h.a.cloud.pendingNext = testNow.Add(-1)
	h.a.cloudTick(context.Background(), h.a.state.Snapshot())
	tt.Frame()
	if h.a.cloud.allow != nil {
		t.Fatal("同一台又弹了一次")
	}
	if h.a.state.Snapshot().Connection != appstate.Connected {
		t.Fatal("not connected")
	}
}

// Signed out, nothing is asked: the window is the sign-in page, and the
// device is told of once Heya is signed in.
func TestCloudJoinedNoticeWaitsForSignIn(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	cn := newFakeNode(t, "cn", "email")
	h.a.cloud = newCloudStateFor([]cloud.Node{cn.node()}, &cloud.MemoryBlob{}, "cn")
	api.cloudPending().list = []heyaapi.CloudPending{{Device: "d_9", Name: "Ann 的 iPhone"}}
	h.a.cloudTick(context.Background(), h.a.state.Snapshot())
	if h.a.cloud.allow != nil || h.a.cloud.pendingSeen["d_9"] {
		t.Fatal("没登录就问了")
	}
	tt := signInByEmail(t, h, cn)
	h.a.cloud.pendingNext = time.Time{}
	h.a.cloudTick(context.Background(), h.a.state.Snapshot())
	tt.Frame()
	if !tt.HasText("「Ann 的 iPhone」加入了你的 Heya 账号") {
		t.Fatalf("登录后没提醒：%v", tt.Texts())
	}
}

// Closing the notice without choosing keeps the device.
func TestCloudJoinedNoticeClosedKeeps(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	cn := newFakeNode(t, "cn", "email")
	tt := signInByEmail(t, h, cn)
	api.cloudPending().list = []heyaapi.CloudPending{{Device: "d_9", Name: "Ann 的 iPhone"}}
	h.a.cloudTick(context.Background(), h.a.state.Snapshot())
	tt.Frame()
	h.a.cloud.allowOpen = false // Escape or a click outside
	tt.Frame()
	if got := api.cloudPending().answers; len(got) != 1 || got[0] != "d_9=true" {
		t.Fatalf("answers %v", got)
	}
}

// The account page counts the iPhones and the Macs;
// this Mac is one row with its heya folded in, and counts as a Mac.
func TestDeviceCounts(t *testing.T) {
	got := deviceCounts([]cloud.Device{{Kind: "client", Platform: "mac", Self: true}, {Kind: "client", Platform: "ios"},
		{Kind: "client", Platform: "ios"}, {Kind: "client"}})
	if got != "手机 2 台，Mac 1 台，其他 1 台。" {
		t.Fatal(got)
	}
	// Another Mac's Heya is a Mac row, so it is counted as one.
	if got := deviceCounts([]cloud.Device{{Kind: "client", Platform: "mac", Self: true}, {Kind: "client", Platform: "mac"}, {Kind: "client", Platform: "ios"}}); got != "手机 1 台，Mac 2 台。" {
		t.Fatal(got)
	}
	if deviceLine(cloud.Device{Kind: "client", Platform: "ios"}) != "iPhone" {
		t.Fatal(deviceLine(cloud.Device{Kind: "client", Platform: "ios"}))
	}
}

// "不是我的，移除" revokes it on this Mac and removes it from the account.
func TestCloudJoinedDeviceRemoved(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	cn := newFakeNode(t, "cn", "email")
	h.a.cloud = newCloudStateFor([]cloud.Node{cn.node()}, &cloud.MemoryBlob{}, "cn")
	h.a.loadMethods()
	h.a.selectSettings()
	h.a.settingsTab = tabDevices
	tt := h.settings(t)
	tt.Frame()
	h.a.cloud.email = "ann@qq.com"
	mustClick(t, tt, "发验证码")
	tt.Frame()
	h.a.cloud.code = "123456"
	mustClick(t, tt, "登录")
	tt.Frame()
	if h.a.cloud.session == nil {
		t.Fatal("没登录")
	}
	// An old-paired phone: its ID here is not its ID in the account (codex-sol 第二轮).
	api.cloudPending().list = []heyaapi.CloudPending{{Device: "P_local", Cloud: "d_9", Name: "陌生的 iPhone"}}
	h.a.cloudTick(context.Background(), h.a.state.Snapshot())
	tt.Frame()
	mustClick(t, tt, "不是我的，移除")
	tt.Frame()
	if got := api.cloudPending().answers; len(got) != 1 || got[0] != "P_local=false" {
		t.Fatalf("answers %v", got)
	}
	if c := cn.called(); !slices.Contains(c, "DELETE /v1/devices/d_9") {
		t.Fatalf("没移出账号：%v", c)
	}
}

// The first-run guide asks to sign in to the Heya account before choosing
// the AI; "以后再说" goes on to choosing, and a guide already set to
// one agent (Fixed) is not sent back to it.
func TestGuideSignInStep(t *testing.T) {
	a := newAppWith(appstate.Deps{})
	a.front = true
	cn := newFakeNode(t, "cn", "email")
	a.cloud = newCloudStateFor([]cloud.Node{cn.node()}, &cloud.MemoryBlob{}, "cn")
	a.dispatch = func(fn func()) { fn() }
	a.loadMethods()
	snap := firstrun.Snapshot{Step: firstrun.Choose, Have: map[string]bool{}, Signed: map[firstrun.Agent]bool{}}
	tt := ui.NewTester(func(c *ui.Context) { a.guideView(c, snap) }, 1120, 760)
	tt.Frame()
	for _, want := range []string{"账号", "选 Agent", "发验证码", "用已登录的 Mac 批准"} {
		if !tt.HasText(want) {
			t.Fatalf("引导没有 %q：%v", want, tt.Texts())
		}
	}
	// Heya is used signed in: the guide's sign-in cannot be put off.
	if tt.HasText(locales.OnboardingChooseNote()) || tt.HasText("以后再说（之后可以在设置里登录）") {
		t.Fatal("还没登录就能往下走")
	}
	cloudShot(t, tt, "cloud-guide")
	snap.Fixed = firstrun.Claude
	tt.Frame()
	if !tt.HasText(locales.OnboardingChooseNote()) || tt.HasText("发验证码") {
		t.Fatal("半路的引导又回到登录")
	}
}

func TestCloudNodeConfiguration(t *testing.T) {
	saved := cloudNodes
	t.Cleanup(func() { cloudNodes = saved })
	for _, c := range []struct {
		name, env, built string
		want             []cloud.Node
	}{
		{"default", "", "", []cloud.Node{{ID: "cn", API: "https://heya.hiyinni.cn"}, {ID: "intl", API: "https://relay.hiyinni.com"}}},
		{"build override", "", "cn=https://build.example.com", []cloud.Node{{ID: "cn", API: "https://build.example.com"}}},
		{"runtime override", "intl=https://self.example.com", "off", []cloud.Node{{ID: "intl", API: "https://self.example.com"}}},
		{"runtime off", "off", "cn=https://build.example.com", nil},
		{"build off", "", "off", nil},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Setenv("HEYA_CLOUD_NODES", c.env)
			cloudNodes = c.built
			cs := newCloudState(&cloud.MemoryBlob{})
			if c.want == nil {
				if cs != nil {
					t.Fatal("off enables the sign-in gate")
				}
				return
			}
			if cs == nil || cs.err != "" || !slices.Equal(cs.client.Nodes, cloud.Order(c.want, cs.region)) {
				t.Fatalf("cloud nodes do not match %+v", c.want)
			}
		})
	}
}

// Nodes written wrong (the development override, or the build's own) never
// leave Heya without its account: with no account state the sign-in gate did
// not show, and Heya was used signed out. They are not swapped for
// other nodes either: a development session never goes to the real ones.
func TestBadCloudNodesKeepTheGate(t *testing.T) {
	saved := cloudNodes
	t.Cleanup(func() { cloudNodes = saved })
	for _, c := range []struct{ env, built string }{
		{"cn=ftp://x", ""},
		{"nonsense", "dev=http://127.0.0.1:1"},
		{"", "cn=http://not-local.example"},
		{",", ""},
	} {
		t.Setenv("HEYA_CLOUD_NODES", c.env)
		cloudNodes = c.built
		cs := newCloudState(&cloud.MemoryBlob{})
		if cs == nil || len(cs.client.Nodes) != 0 || cs.err == "" {
			t.Fatalf("%q / %q: %+v", c.env, c.built, cs)
		}
	}
	t.Setenv("HEYA_CLOUD_NODES", "cn=ftp://x")
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	h.a.cloud = newCloudState(&cloud.MemoryBlob{})
	tt := h.main(t)
	tt.Frame()
	if !tt.HasText("Heya 账号的服务器地址写错了") || tt.HasText("新任务") {
		t.Fatal("no sign-in page over a wrong node list")
	}
}

// The sign-in page arrives after the click's frame (the node answers later):
// the browser still opens.
func TestCloudOAuthOpensAfterTheFrame(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	intl := newFakeNode(t, "intl", "email", "github")
	h.a.cloud = newCloudStateFor([]cloud.Node{intl.node()}, &cloud.MemoryBlob{}, "intl")
	h.a.loadMethods()
	h.a.selectSettings()
	h.a.settingsTab = tabDevices
	var later []func()
	h.a.dispatch = func(fn func()) { later = append(later, fn) }
	tt := h.settings(t)
	tt.Frame()
	mustClick(t, tt, "用 GitHub 登录")
	tt.Frame()
	for _, fn := range later {
		fn()
	}
	tt.Frame()
	if got := tt.OpenedURLs(); len(got) != 1 || got[0] != "https://github.example/login?state=s" {
		t.Fatalf("浏览器没打开：%v", got)
	}
}

//	review: with this Mac's heya in another account, the sign-in's own
//
// join stops after saying so instead of trying again every minute; the
// button still lets them try.
func TestCloudAutoJoinStopsOnOtherAccount(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	cn := newFakeNode(t, "cn", "email")
	blob := &cloud.MemoryBlob{}
	h.a.cloud = newCloudStateFor([]cloud.Node{cn.node()}, blob, "cn")
	h.a.loadMethods()
	h.a.selectSettings()
	h.a.settingsTab = tabDevices
	tt := h.settings(t)
	tt.Frame()
	h.a.cloud.email = "ann@qq.com"
	mustClick(t, tt, "发验证码")
	tt.Frame()
	h.a.cloud.code = "123456"
	mustClick(t, tt, "登录")
	tt.Frame()
	if h.a.cloud.session == nil {
		t.Fatal("没登录上")
	}
	var ran []string
	run := heyacli.RunCloud
	t.Cleanup(func() { heyacli.RunCloud = run })
	heyacli.RunCloud = func(_ context.Context, args ...string) ([]byte, error) {
		ran = append(ran, args[0])
		return []byte(`{"joined":true,"account":"u_bob","device":"d_bob"}`), nil
	}
	now := testNow
	h.a.now = func() time.Time { return now }
	h.a.cloudTick(context.Background(), h.a.state.Snapshot())
	tt.Frame()
	if !tt.HasText(errOtherAccount.Error()) {
		t.Fatalf("没说已在别的账号：%v", tt.Texts())
	}
	now = now.Add(2 * time.Minute)
	h.a.cloudTick(context.Background(), h.a.state.Snapshot())
	tt.Frame()
	if len(ran) != 1 || !tt.HasText("重试") || tt.HasText("加入账号") {
		t.Fatalf("别的账号里的 Mac 还在反复自动加入：%q %v", ran, tt.Texts())
	}
	// 重试 tries once more.
	mustClick(t, tt, "重试")
	tt.Frame()
	if len(ran) != 2 {
		t.Fatalf("重试没再试：%q", ran)
	}
	// Signing in again (the right account, say) joins by itself again
	// (codex-sol).
	h.a.ask = func(_, _, _, _ string) bool { return true }
	h.a.signOut()
	tt.Frame()
	h.a.cloud.email = "ann@qq.com"
	mustClick(t, tt, "发验证码")
	tt.Frame()
	h.a.cloud.code = "123456"
	mustClick(t, tt, "登录")
	tt.Frame()
	now = now.Add(2 * time.Minute)
	h.a.cloudTick(context.Background(), h.a.state.Snapshot())
	tt.Frame()
	if len(ran) != 3 {
		t.Fatalf("重新登录后不再自己接通：%q", ran)
	}
}

// A new iPhone shows a code; typed on the account page it says which device
// asks, and 批准 lets it in on the node that has the code; its "joined"
// notice is then kept without asking.
func TestCloudApproveDevice(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	cn, intl := newFakeNode(t, "cn", "email"), newFakeNode(t, "intl", "email")
	intl.waiting = map[string]cloud.Asking{"WXYZ-2345": {Device: "d_p", Kind: "client", Platform: "ios", Name: "Ann 的 iPhone"}}
	tt := signInByEmail(t, h, cn)
	intl.devices = append(intl.devices, cloud.Device{ID: h.a.cloud.session.Device})
	h.a.cloud.client.Nodes = []cloud.Node{cn.node(), intl.node()}
	h.a.selectSettings()
	h.a.settingsTab = tabDevices
	tt = h.settings(t)
	tt.Frame()
	if !hasLabel(tt, "查看") {
		t.Fatalf("默认展开时没有填码框：%v", tt.Texts())
	}
	h.a.cloud.approveCode = "WXYZ-2345"
	h.a.cloud.approveNote = "测试提示"
	scrollTo(tt, "批准新设备")
	mustClick(t, tt, "批准新设备")
	tt.Frame()
	if hasLabel(tt, "查看") || h.a.cloud.approveCode != "" || h.a.cloud.approveNote != "" {
		t.Fatalf("收起后仍有填码框、设备码或提示：%v", tt.Texts())
	}
	mustClick(t, tt, "批准新设备")
	tt.Frame()
	if !hasLabel(tt, "查看") {
		t.Fatalf("点开没有填码框：%v", tt.Texts())
	}
	h.a.cloud.approveCode = "wxyz-2345 "
	scrollTo(tt, "查看")
	mustClick(t, tt, "查看")
	tt.Frame()
	if !tt.HasText("「Ann 的 iPhone」（iPhone）想登录你的 Heya 账号。批准后它马上能用你账号里的 Mac。") {
		t.Fatalf("没说是哪台：%v", tt.Texts())
	}
	if len(intl.approved) != 0 {
		t.Fatal("没点批准就批了")
	}
	cloudShot(t, tt, "cloud-approve")
	scrollTo(tt, "批准")
	mustClick(t, tt, "批准")
	tt.Frame()
	if len(intl.approved) != 1 || !tt.HasText("已批准「Ann 的 iPhone」，它马上就能用了。") {
		t.Fatalf("没批准：%v %v", intl.approved, tt.Texts())
	}
	// heya tells of it joining: nothing to ask, it is kept
	api.cloudPending().list = []heyaapi.CloudPending{{Device: "d_p", Cloud: "d_p", Name: "Ann 的 iPhone"}}
	h.a.cloud.pendingNext = time.Time{}
	h.a.cloudTick(context.Background(), h.a.state.Snapshot())
	tt.Frame()
	if h.a.cloud.allowOpen || tt.HasText("「Ann 的 iPhone」加入了你的 Heya 账号") {
		t.Fatal("自己批准的又来问")
	}
	if got := api.cloudPending().answers; len(got) != 1 || got[0] != "d_p=true" {
		t.Fatalf("answers %v", got)
	}
	// A wrong or used code says so.
	h.a.cloud.approveCode = "WXYZ-2345"
	scrollTo(tt, "查看")
	mustClick(t, tt, "查看")
	tt.Frame()
	if !tt.HasText("这个码不对，或者过期了（10 分钟内有效）。在新设备上重新拿一个码。") {
		t.Fatalf("用过的码：%v", tt.Texts())
	}
}

// Signed out, the window is the sign-in page alone; 「用已登录的 Mac 批准」
// shows a code and signs in once another Heya approves it.
func TestCloudSignInByApproval(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	cn := newFakeNode(t, "cn", "email")
	cn.pollPending = 1
	h.a.cloud = newCloudStateFor([]cloud.Node{cn.node()}, &cloud.MemoryBlob{}, "cn")
	h.a.loadMethods()
	tt := ui.NewTester(h.a.mainView, 1120, 760)
	tt.Frame()
	if !tt.HasText("登录 Heya") || tt.HasText("新任务") || !h.a.signedOut.Load() {
		t.Fatalf("没登录也能用：%v", tt.Texts())
	}
	cloudShot(t, tt, "cloud-gate")
	// The code shown while it waits.
	h.a.cloud.dcode = &cloud.DeviceCode{UserCode: "WXYZ-2345"}
	tt.Frame()
	if !tt.HasText("WXYZ-2345") || !tt.HasText("取消") {
		t.Fatalf("没显示码：%v", tt.Texts())
	}
	cloudShot(t, tt, "cloud-code-wait")
	mustClick(t, tt, "取消")
	tt.Frame()
	mustClick(t, tt, "用已登录的 Mac 批准")
	tt.Frame()
	if s := h.a.cloud.session; s == nil || h.a.cloud.dcode != nil {
		t.Fatalf("批准后没登录：%+v", s)
	}
	if c := cn.called(); !slices.Contains(c, "POST /v1/auth/device/start") || !slices.Contains(c, "POST /v1/auth/device/poll") {
		t.Fatalf("calls %v", c)
	}
	tt.Frame()
	if tt.HasText("登录 Heya") || h.a.signedOut.Load() {
		t.Fatal("登录后还挡着")
	}
}

// : the invite comes first, the approve button last; the invite error says
// whether the code was missing or unusable, and goes once the code changes.
func TestCloudSignInInvite(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	cn := newFakeNode(t, "cn", "github", "email")
	cn.invite = "GOOD1-23456"
	h.a.cloud = newCloudStateFor([]cloud.Node{cn.node()}, &cloud.MemoryBlob{}, "cn")
	h.a.loadMethods()
	tt := ui.NewTester(h.a.mainView, 1120, 760)
	tt.Frame()
	texts := tt.Texts()
	at := func(s string) int { return slices.Index(texts, s) }
	if at("激活码（可选，有就填）") < 0 || at("激活码（可选，有就填）") > at("用 GitHub 登录") ||
		at("用已登录的 Mac 批准") < at("邮箱地址") || at("发验证码") < at("用已登录的 Mac 批准") || at("已有账号、加新设备：") < 0 {
		t.Fatalf("顺序不对：%v", texts)
	}
	// The approve link and 发验证码 share the last row, below the email field, the link first.
	link, _ := tt.Find("用已登录的 Mac 批准")
	send, _ := tt.Find("发验证码")
	field, _ := tt.Find("邮箱地址")
	if d := link.Y + link.H/2 - (send.Y + send.H/2); d > 4 || d < -4 || send.Y < field.Y+field.H || link.X > send.X {
		t.Fatalf("最后一行不对：%+v %+v %+v", link, send, field)
	}
	cloudShot(t, tt, "cloud-gate-invite")
	cs := h.a.cloud
	signIn := func() {
		cs.email = "a@example.com"
		// A changed invite takes the red row away: the card, kept in the
		// window's middle, gets shorter and its last row, the button's, moves
		// up by half the row. Draw that before clicking where the button now
		// is, as the owner sees it.
		tt.Frame()
		mustClick(t, tt, "发验证码")
		tt.Frame()
		cs.code = "123456"
		mustClick(t, tt, "登录")
		tt.Frame()
	}
	signIn()
	if !showsText(tt, inviteMessage("")) || cs.session != nil {
		t.Fatalf("没填码的提示不对：%v", tt.Texts())
	}
	cs.invite = "BAD00-00000"
	tt.Frame()
	if showsText(tt, inviteMessage("")) {
		t.Fatal("改了码旧红字还在")
	}
	signIn()
	if !showsText(tt, inviteMessage("BAD00-00000")) || cs.session != nil {
		t.Fatalf("码用不了的提示不对：%v", tt.Texts())
	}
	cloudShot(t, tt, "cloud-gate-invite-bad")
	cs.invite = "GOOD1-23456"
	signIn()
	if cs.session == nil {
		t.Fatalf("填对码没注册上：%v", tt.Texts())
	}
}

// Settings is its own window: signed out it is the sign-in page too,
// so ⌘, is no way round it.
func TestCloudSettingsWindowSignedOut(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	cn := newFakeNode(t, "cn", "email")
	h.a.cloud = newCloudStateFor([]cloud.Node{cn.node()}, &cloud.MemoryBlob{}, "cn")
	h.a.loadMethods()
	h.a.selectSettings()
	h.a.settingsTab = tabAIs
	tt := h.settings(t)
	tt.Frame()
	if !tt.HasText("登录 Heya") || !tt.HasText("发验证码") || tt.HasText("Seats") {
		t.Fatalf("没登录也能进设置：%v", tt.Texts())
	}
}

// codex-sol 第三轮: removed from the account elsewhere while Heya sits on
// a task page: it finds out on its own and the window goes back to sign-in.
func TestCloudRemovedElsewhereSignsOut(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	cn := newFakeNode(t, "cn", "email")
	tt := signInByEmail(t, h, cn)
	h.a.refreshCloud()
	cn.mu.Lock()
	cn.devices = nil // removed on another device
	cn.mu.Unlock()
	h.a.cloud.pendingNext = time.Time{}
	h.a.cloudTick(context.Background(), h.a.state.Snapshot())
	tt.Frame()
	if h.a.cloud.session != nil || !tt.HasText("登录 Heya") {
		t.Fatalf("被移出账号还能用：%v", tt.Texts())
	}
	// The sign-in page says why in words, not the stored marker.
	for _, text := range tt.Texts() {
		if strings.Contains(text, "m1:") {
			t.Fatalf("登录页露出了原始标记：%q", text)
		}
	}
	if !tt.HasText("这台 Mac 已从账号里移除，要用的话重新登录。") {
		t.Fatalf("登录页没说为什么回到登录：%v", tt.Texts())
	}
}

// : a session saved before (signed in, its heya removed)
// brings the heya back by itself; and once phones can reach this Mac, its heya
// removed on another device signs this Mac out too, its own key revoked.
func TestCloudSignedInMeansReachable(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	cn := newFakeNode(t, "cn", "email")
	tt := signInByEmail(t, h, cn)
	var ran []string
	status := `{"joined":true,"account":"u_ann","device":"d_old","revoked":true}`
	run := heyacli.RunCloud
	t.Cleanup(func() { heyacli.RunCloud = run })
	heyacli.RunCloud = func(_ context.Context, args ...string) ([]byte, error) {
		ran = append(ran, args[0])
		if args[0] == "status" {
			return []byte(status), nil
		}
		return []byte(`{"account":"u_ann","device":"d_h","hostKey":"x"}`), nil
	}
	cn.mu.Lock()
	cn.devices = append(cn.devices, cloud.Device{ID: "d_h", Kind: "host", Name: "Ann 的 MacBook", Online: true})
	cn.mu.Unlock()
	h.a.cloudTick(context.Background(), h.a.state.Snapshot())
	tt.Frame()
	if !slices.Equal(ran, []string{"status", "join"}) || !h.a.cloud.session.Joined || h.a.cloud.session.HeyaDevice != "d_h" {
		t.Fatalf("登录着却没自己接通手机：%q", ran)
	}
	// Renaming this Mac renames what phones see too.
	h.a.renameDevice("d_1", "书房 Mac")
	tt.Frame()
	if c := cn.called(); !slices.Contains(c, "POST /v1/devices/d_1/name") || !slices.Contains(c, "POST /v1/devices/d_h/name") {
		t.Fatalf("改名没改到手机看到的那个：%v", c)
	}
	// Half a rename says which half (codex-sol).
	cn.mu.Lock()
	cn.refuseName = "d_h"
	cn.mu.Unlock()
	h.a.renameDevice("d_1", "客厅 Mac")
	tt.Frame()
	if !strings.Contains(sayM1Text(h.a.cloud.note), "这台 Mac 改好了，手机上看到的名字没改成") || strings.Contains(sayM1Text(h.a.cloud.note), "。。") ||
		!slices.ContainsFunc(h.a.cloud.devices, func(d cloud.Device) bool { return d.ID == "d_1" && d.Name == "客厅 Mac" }) {
		t.Fatalf("改名一半成功没说清：%q %v", h.a.cloud.note, h.a.cloud.devices)
	}
	// The list without this Mac's heya is not proof it was removed: a node
	// behind or a join not seen yet keeps it signed in (codex-sol).
	status = `{"joined":true,"account":"u_ann","device":"d_h"}`
	cn.mu.Lock()
	cn.devices = slices.DeleteFunc(cn.devices, func(d cloud.Device) bool { return d.ID == "d_h" })
	cn.mu.Unlock()
	h.a.refreshCloud()
	tt.Frame()
	if h.a.cloud.session == nil {
		t.Fatal("设备列表缺一项就把这台 Mac 踢下线了")
	}
	// Removed on the phone, heya refused: this Mac signs out.
	status = `{"joined":true,"account":"u_ann","device":"d_h","revoked":true}`
	h.a.refreshCloud()
	tt.Frame()
	if h.a.cloud.session != nil || !tt.HasText("登录 Heya") {
		t.Fatalf("手机上移除了这台 Mac，Mac 还登着：%v", tt.Texts())
	}
	if c := cn.called(); !slices.Contains(c, "DELETE /v1/devices/d_1") {
		t.Fatalf("没作废这台 Mac 的钥匙：%v", c)
	}
}

// heya locked  after a new sign-in: this Mac's heya is brought into the account again,
// which is what lifts the lock (codex-sol).
func TestLockedHeyaJoinsAfterSignIn(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	cn := newFakeNode(t, "cn", "email")
	h.a.cloud = newCloudStateFor([]cloud.Node{cn.node()}, &cloud.MemoryBlob{}, "cn")
	h.a.loadMethods()
	h.a.selectSettings()
	h.a.settingsTab = tabDevices
	tt := h.settings(t)
	tt.Frame()
	h.a.cloud.email = "ann@qq.com"
	mustClick(t, tt, "发验证码")
	tt.Frame()
	h.a.cloud.code = "123456"
	mustClick(t, tt, "登录")
	tt.Frame()
	if h.a.cloud.session == nil || h.a.cloud.session.Joined {
		t.Fatal("没登录上")
	}
	var ran []string
	run := heyacli.RunCloud
	t.Cleanup(func() { heyacli.RunCloud = run })
	heyacli.RunCloud = func(_ context.Context, args ...string) ([]byte, error) {
		ran = append(ran, args[0])
		return []byte(`{"joined":false}`), nil
	}
	h.a.cloudTick(context.Background(), appstate.Snapshot{Connection: appstate.Locked, Note: "removed"})
	waitUntil(t, func() bool { return len(ran) > 0 })
}

func waitUntil(t *testing.T, ok func() bool) {
	t.Helper()
	for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatal("timed out")
}

// A new install's heya never joined: it is locked "unjoined",
// Heya says it is joining and has it join, even when its session (stale) says joined.
func TestUnjoinedHeyaJoinsAndSaysSo(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	cn := newFakeNode(t, "cn", "email")
	h.a.cloud = newCloudStateFor([]cloud.Node{cn.node()}, &cloud.MemoryBlob{}, "cn")
	h.a.loadMethods()
	h.a.selectSettings()
	h.a.settingsTab = tabDevices
	tt := h.settings(t)
	tt.Frame()
	h.a.cloud.email = "ann@qq.com"
	mustClick(t, tt, "发验证码")
	tt.Frame()
	h.a.cloud.code = "123456"
	mustClick(t, tt, "登录")
	tt.Frame()
	if h.a.cloud.session == nil {
		t.Fatal("没登录上")
	}
	h.a.cloud.session.Joined = true
	snapshot := appstate.Snapshot{Connection: appstate.Locked, Note: "unjoined"}
	view := ui.NewTester(func(c *ui.Context) { h.a.lockedView(c, snapshot) }, 900, 600)
	view.Frame()
	if !slices.ContainsFunc(view.Texts(), func(s string) bool { return strings.Contains(s, "正在把这台 Mac 接入") }) {
		t.Fatalf("没说在接入：%v", view.Texts())
	}
	var ran []string
	run := heyacli.RunCloud
	t.Cleanup(func() { heyacli.RunCloud = run })
	heyacli.RunCloud = func(_ context.Context, args ...string) ([]byte, error) {
		ran = append(ran, args[0])
		return []byte(`{"joined":false}`), nil
	}
	h.a.cloudTick(context.Background(), snapshot)
	waitUntil(t, func() bool { return len(ran) > 0 })
}
