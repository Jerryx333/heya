package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/firstrun"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// The setup shell  stays until the guide is done and Heya is paired
// with; then the two columns take over.
func TestSetupNeeded(t *testing.T) {
	for _, step := range []firstrun.Step{firstrun.Move, firstrun.Choose, firstrun.Install, firstrun.Login, firstrun.Start} {
		if !setupNeeded(firstrun.Snapshot{Step: step}, appstate.Connected) {
			t.Errorf("引导第 %d 步就进了两栏", step)
		}
	}
	done := firstrun.Snapshot{Step: firstrun.Done}
	for _, conn := range []appstate.Connection{appstate.Starting, appstate.Unpaired, appstate.Revoked, appstate.WaitingForOwner, appstate.Connecting, appstate.Reconnecting} {
		if !setupNeeded(done, conn) {
			t.Errorf("引导完了、%v 时就进了两栏", conn)
		}
	}
	if setupNeeded(done, appstate.Connected) {
		t.Error("连上以后还停在配置")
	}
	// A new install's heya locked until it joins: the locked page says so, with its
	// error and buttons, not 「正在连接…」 (codex-sol).
	if setupNeeded(done, appstate.Locked) {
		t.Error("锁着还停在配置，看不到接入的错误和按钮")
	}
}

// A friend's Heya opens on the main window, its left column's card and the
// new task page saying what to do; the owner's build, with no guide,
// opens on the pairing page as before.
func TestFriendOpensOnTheMainWindow(t *testing.T) {
	a := newAppWith(appstate.Deps{Store: heyaapi.NewMemoryStore()})
	a.state.Start(t.Context())
	tt := ui.NewTester(a.mainView, 1120, 760)
	tt.Frame()
	for _, text := range []string{"先把 Heya 配好", "先放进「应用程序」"} {
		if tt.HasText(text) {
			t.Fatalf("老板的构建出现了「%s」", text)
		}
	}
	a.guide = firstrun.New(firstrun.Options{}) // not begun: it says Move
	tt.Frame()
	for _, text := range []string{"新任务", "⌘N", "先放进「应用程序」", "先把 Heya 配好", "打开「应用程序」文件夹"} {
		if !tt.HasText(text) {
			t.Errorf("没有「%s」：%q", text, tt.Texts())
		}
	}
	if tt.HasText("欢迎使用 Heya") {
		t.Error("还是先挡一页引导")
	}
}

// The first task's words are taken while Heya is set up, not sent; once
// Heya answers they are still there and go with Send, without reopening.
func TestFirstTaskWaitsForSetup(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.guide = firstrun.New(firstrun.Options{})
	tt := h.main(t)
	tt.Frame()
	if !tt.HasText("先把 Heya 配好") {
		t.Fatalf("没在配置：%q", tt.Texts())
	}
	h.a.newDraft = "整理桌面上的截图"
	tt.Frame()
	mustClick(t, tt, "发送")
	api.mu.Lock()
	early := len(api.creates)
	api.mu.Unlock()
	if early != 0 {
		t.Fatal("还没配好就发出去了")
	}
	// The guide is done and Heya paired (the guide's OnDone starts the state).
	h.a.guide = nil
	tt.Frame()
	if tt.HasText("先把 Heya 配好") || h.a.newDraft != "整理桌面上的截图" {
		t.Fatalf("配好后没回到新任务页，或字没了：%q", tt.Texts())
	}
	if dir := os.Getenv("SHOT_DIR"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "setup-done.png"))
		tt.SetDark(true)
		tt.Frame()
		saveShot(t, tt, filepath.Join(dir, "setup-done-dark.png"))
	}
	mustClick(t, tt, "发送")
	api.mu.Lock()
	defer api.mu.Unlock()
	if len(api.creates) != 1 || api.creates[0].Prompt != "整理桌面上的截图" {
		t.Fatalf("配好后第一条没发出去：%+v", api.creates)
	}
}

// The shell at each point of setup, light and dark: not set up, setting up,
// stopped on an error (each with 重试), and connecting once set up.
// SHOT_DIR=<dir> saves them as setup-<name>[-dark].png.
func TestSetupShellPages(t *testing.T) {
	a := newAppWith(appstate.Deps{})
	a.front = true
	a.guide = firstrun.New(firstrun.Options{})
	have := map[string]bool{"herdr-core": true}
	unpaired := appstate.Snapshot{Connection: appstate.Unpaired}
	pages := []struct {
		name string
		snap firstrun.Snapshot
		conn appstate.Snapshot
		want []string
		not  []string
	}{
		{"choose", firstrun.Snapshot{Step: firstrun.Choose, Have: map[string]bool{"claude": true}, Signed: map[firstrun.Agent]bool{}}, unpaired,
			[]string{"先选个 Agent", "配好就能发第一条消息", "Claude 订阅", "ChatGPT 订阅", "国产模型的密钥", "选 Agent", "安装", "登录", "启动"}, []string{"重试"}},
		{"install", firstrun.Snapshot{Step: firstrun.Install, Agent: firstrun.Claude, Have: have, Running: true, Installing: "claude", Line: "Setting up Claude Code..."}, unpaired,
			[]string{"正在安装…", "Agent 用的终端", "Setting up Claude Code..."}, []string{"重试", "herdr-core"}},
		{"login", firstrun.Snapshot{Step: firstrun.Login, Agent: firstrun.Claude, Have: have, Running: true, LoginURL: "https://claude.ai/oauth/authorize?x", AsksCode: true}, unpaired,
			[]string{"等你登录", "等你登录…", "重新打开登录页", "提交"}, []string{"重试"}},
		{"install-failed", firstrun.Snapshot{Step: firstrun.Install, Agent: firstrun.Codex, Have: have, Error: "Codex 没装上：连不上它的官方下载地址（chatgpt.com），多半是网络的问题。开着代理或换个网络，再点「重试」。原话：curl: (6) Could not resolve host: chatgpt.com"}, unpaired,
			[]string{"出了点问题", "点开看看，可以重试", "Codex 没装上：连不上它的官方下载地址（chatgpt.com），多半是网络的问题。开着代理或换个网络，再点「重试」。原话：curl: (6) Could not resolve host: chatgpt.com", "重试", "换一个 Agent"}, nil},
		{"login-failed", firstrun.Snapshot{Step: firstrun.Login, Agent: firstrun.Claude, Have: have, Error: "Claude Code 没登录上：登录页关掉了"}, unpaired,
			[]string{"出了点问题", "Claude Code 没登录上：登录页关掉了", "重试", "换一个 Agent"}, nil},
		{"start-failed", firstrun.Snapshot{Step: firstrun.Start, Agent: firstrun.Claude, Fixed: firstrun.Claude, Error: "Heya 没有启动起来：✗ 状态库"}, unpaired,
			[]string{"出了点问题", "Heya 没有启动起来：✗ 状态库", "重试"}, []string{"换一个 Agent"}},
		{"connecting", firstrun.Snapshot{Step: firstrun.Done}, appstate.Snapshot{Connection: appstate.Unpaired, Pairing: true},
			[]string{"正在连接…", "Heya 刚启动，第一次连接要等一分钟左右。", "macOS 会提示 Heya 可以在后台运行（可能还有一项叫「env」）：那是 Heya 和它干活用的终端，留着别关。"}, []string{"重试"}},
		{"connect-failed", firstrun.Snapshot{Step: firstrun.Done}, appstate.Snapshot{Connection: appstate.Unpaired, PairingError: "还没连上，稍后再试"},
			[]string{"连不上 Heya", "还没连上，稍后再试", "重试"}, nil},
		{"old-backend", firstrun.Snapshot{Step: firstrun.Done}, appstate.Snapshot{Connection: appstate.Incompatible, Note: locales.AgentsOldBackend()},
			[]string{locales.AgentsOldBackend(), locales.SetupUpdateHint()}, []string{"正在连接…", locales.SetupRetryHint()}},
	}
	for _, page := range pages {
		for _, dark := range []bool{false, true} {
			tt := ui.NewTester(func(c *ui.Context) { kit.UsePalette(c); a.setupView(c, page.snap, page.conn) }, 1120, 760)
			tt.SetDark(dark)
			tt.Frame()
			for _, text := range page.want {
				if !showsText(tt, text) {
					t.Errorf("%s: 没有「%s」：%q", page.name, text, tt.Texts())
				}
			}
			for _, text := range append(page.not, "heya") {
				if tt.HasText(text) {
					t.Errorf("%s: 不该有「%s」", page.name, text)
				}
			}
			if dir := os.Getenv("SHOT_DIR"); dir != "" {
				name := page.name
				if dark {
					name += "-dark"
				}
				saveShot(t, tt, filepath.Join(dir, "setup-"+name+".png"))
			}
		}
	}
}

// Review (codex-sol): unpaired after setup, the card offers 重新连接
// rather than turning for good.
func TestSetupConnectingAfterUnpair(t *testing.T) {
	a := newAppWith(appstate.Deps{})
	a.guide = firstrun.New(firstrun.Options{})
	snap := appstate.Snapshot{Connection: appstate.Unpaired, Note: "已解除配对"}
	tt := ui.NewTester(func(c *ui.Context) { kit.UsePalette(c); a.setupView(c, firstrun.Snapshot{Step: firstrun.Done}, snap) }, 1120, 760)
	tt.Frame()
	if !tt.HasText("重新连接") {
		t.Fatalf("解除配对后没有重新连接：%q", tt.Texts())
	}
}

// Once Heya answered after the guide, a later unpair is the pairing page's,
// as on the owner's build, not the setup shell's again.
func TestSetupOverLeavesItToThePairingPage(t *testing.T) {
	a := newAppWith(appstate.Deps{Store: heyaapi.NewMemoryStore()})
	a.state.Start(t.Context())
	a.guide = firstrun.New(firstrun.Options{})
	a.setupOver = true
	tt := ui.NewTester(a.mainView, 1120, 760)
	tt.Frame()
	if tt.HasText("先把 Heya 配好") {
		t.Fatalf("配好过又回到配置：%q", tt.Texts())
	}
}

func TestSetupShowsUnsupportedBackend(t *testing.T) {
	a := newAppWith(appstate.Deps{Store: heyaapi.NewMemoryStore()})
	snapshot := appstate.Snapshot{Connection: appstate.Incompatible, Note: locales.AgentsOldBackend()}
	tt := ui.NewTester(func(c *ui.Context) { a.setupConnecting(c, snapshot) }, 600, 240)
	tt.Frame()
	if !tt.HasText(snapshot.Note) || tt.HasText(locales.SetupConnecting()) {
		t.Fatalf("upgrade hint hidden: %v", tt.Texts())
	}
	if connectionWord(snapshot) != snapshot.Note {
		t.Fatal("navigation hides upgrade hint")
	}
	title, failed, busy := setupStatus(firstrun.Snapshot{Step: firstrun.Done}, snapshot, false)
	if title != snapshot.Note || !failed || busy {
		t.Fatalf("setup title=%q failed=%v busy=%v", title, failed, busy)
	}
}
