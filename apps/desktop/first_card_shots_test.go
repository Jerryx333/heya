package main

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/cloud"
	"heya/apps/desktop/internal/firstrun"
	"heya/apps/desktop/internal/ui/kit"
)

// The first-use screens as whole windows ( 第 5 批): the agreement, the
// sign-in and its code pages, the guide in the setup shell, the locked and
// pairing pages, each one card in the window's middle. HEYA_SHOT=<dir> saves
// them, light and dark, as first-<name>[-dark].png.
func TestFirstUseShots(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT not set")
	}
	save := func(name string, view func(*ui.Context)) {
		t.Helper()
		for _, dark := range []bool{false, true} {
			tt := ui.NewTester(func(c *ui.Context) { kit.UsePalette(c); view(c) }, 1120, 760)
			tt.SetDark(dark)
			tt.Frame()
			tt.Frame()
			file := "first-" + name
			if dark {
				file += "-dark"
			}
			saveShot(t, tt, filepath.Join(dir, file+".png"))
		}
	}
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	resetAgreement(t, true)
	save("agreement", h.a.agreementView)

	cn := newFakeNode(t, "cn", "github", "google", "email")
	h.a.cloud = newCloudStateFor([]cloud.Node{cn.node()}, &cloud.MemoryBlob{}, "cn")
	h.a.loadMethods()
	save("signin", h.a.signInGate)
	settings := h.settings(t) // signed out, Settings is the sign-in card too, below its title bar
	settings.Frame()
	saveShot(t, settings, filepath.Join(dir, "first-signin-settings.png"))
	h.a.cloud.flow = &cloud.Flow{ID: "f", Kind: "email", To: "u•••@example.com", Resend: 42}
	h.a.cloud.sentAt = h.a.now()
	save("signin-code", h.a.signInGate)
	h.a.cloud.flow = nil
	h.a.cloud.dcode = &cloud.DeviceCode{UserCode: "K7Q-4MZ"}
	save("signin-approve", h.a.signInGate)
	h.a.cloud.dcode = nil

	a := newAppWith(appstate.Deps{})
	a.front = true
	a.guide = firstrun.New(firstrun.Options{})
	have := map[string]bool{"herdr-core": true}
	unpaired := appstate.Snapshot{Connection: appstate.Unpaired}
	for _, page := range []struct {
		name string
		g    firstrun.Snapshot
		s    appstate.Snapshot
	}{
		{"choose", firstrun.Snapshot{Step: firstrun.Choose, Have: map[string]bool{"claude": true}, Signed: map[firstrun.Agent]bool{firstrun.Claude: true}}, unpaired},
		{"install", firstrun.Snapshot{Step: firstrun.Install, Agent: firstrun.Claude, Have: have, Running: true, Installing: "claude", Line: "added 312 packages in 18s"}, unpaired},
		{"login", firstrun.Snapshot{Step: firstrun.Login, Agent: firstrun.Claude, Have: have, Running: true, LoginURL: "https://claude.ai/oauth/authorize?x", AsksCode: true}, unpaired},
		{"install-failed", firstrun.Snapshot{Step: firstrun.Install, Agent: firstrun.Claude, Have: have, Error: "Claude Code 没装上：npm ERR! network request failed"}, unpaired},
		{"start", firstrun.Snapshot{Step: firstrun.Start, Agent: firstrun.Claude, Running: true}, unpaired},
		{"connecting", firstrun.Snapshot{Step: firstrun.Done}, appstate.Snapshot{Connection: appstate.Unpaired, Pairing: true}},
	} {
		save("setup-"+page.name, func(c *ui.Context) { a.setupView(c, page.g, page.s) })
	}

	save("locked-offline", func(c *ui.Context) {
		a.lockedView(c, appstate.Snapshot{Connection: appstate.Locked, Note: "offline"})
	})
	save("locked-removed", func(c *ui.Context) {
		a.lockedView(c, appstate.Snapshot{Connection: appstate.Locked, Note: "removed"})
	})
	save("locked-joining", func(c *ui.Context) {
		a.lockedView(c, appstate.Snapshot{Connection: appstate.Locked, Note: "unjoined"})
	})
	save("pairing", func(c *ui.Context) { a.pairingView(c, appstate.Snapshot{Connection: appstate.Unpaired, Pairing: true}) })
	save("pairing-revoked", func(c *ui.Context) { a.pairingView(c, appstate.Snapshot{Connection: appstate.Revoked}) })
	save("pairing-failed", func(c *ui.Context) {
		a.pairingView(c, appstate.Snapshot{Connection: appstate.Unpaired, PairingError: "还没连上，稍后再试"})
	})
}

// showsText: the text is on the page, or it is a failure split by errorRow
// into its title and the rest, both on the page.
func showsText(tt *ui.Tester, text string) bool {
	if tt.HasText(text) {
		return true
	}
	title, detail := kit.ErrorParts(text)
	return detail != "" && tt.HasText(title) && tt.HasText(detail)
}

// errorParts splits a failure at its first short colon, else keeps it whole.
func TestErrorParts(t *testing.T) {
	for _, c := range []struct{ in, title, detail string }{
		{"Claude Code 没装上：npm ERR! network request failed", "Claude Code 没装上", "npm ERR! network request failed"},
		{"Codex install failed: curl: (6)", "Codex install failed", "curl: (6)"},
		{"还没连上，稍后再试", "还没连上，稍后再试", ""},
		{"结尾是冒号：", "结尾是冒号：", ""},
		{"12：30 以后再试", "12：30 以后再试", ""},
		{"2026：11：23 下载失败：没有权限", "2026：11：23 下载失败", "没有权限"},
		{"下载失败：https://claude.ai/install.sh 返回 503", "下载失败", "https://claude.ai/install.sh 返回 503"},
		{"see https://example.com/a:b for help", "see https://example.com/a:b for help", ""},
		{"打不开 /Users/me/a:b/文件：没有权限", "打不开 /Users/me/a:b/文件", "没有权限"},
		{"Error:\nsomething", "Error:\nsomething", ""},
		{"一段很长很长很长很长很长很长很长很长很长很长很长很长的开头没有标题的样子：后面", "一段很长很长很长很长很长很长很长很长很长很长很长很长的开头没有标题的样子：后面", ""},
	} {
		if title, detail := kit.ErrorParts(c.in); title != c.title || detail != c.detail {
			t.Errorf("%q → %q / %q", c.in, title, detail)
		}
	}
}

// The sign-in card's last row in English: the approve link and
// 「Send code」 are whole, inside the card and on one line, the words before
// them wrapping when the row is too long. HEYA_SHOT saves it.
func TestSignInCardFitsInEnglish(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	cn := newFakeNode(t, "cn", "github", "google", "email")
	h.a.cloud = newCloudStateFor([]cloud.Node{cn.node()}, &cloud.MemoryBlob{}, "cn")
	h.a.loadMethods()
	for _, width := range []int{900} { // the narrowest main window; the card is 500 wide in any
		tt := ui.NewTester(func(c *ui.Context) { kit.UsePalette(c); h.a.signInGate(c) }, width, 760)
		showLanguage(t, tt, "en")
		tt.Frame()
		card, ok := tt.Find("Sign in to Heya")
		if !ok {
			t.Fatalf("no card: %q", tt.Texts())
		}
		left := (float32(width) - firstCardWidth) / 2
		for _, label := range []string{"Approve with a signed-in Mac", "Send code", "Already have an account and adding a device:"} {
			r, ok := tt.Find(label)
			if !ok {
				t.Fatalf("%v: no %q: %q", width, label, tt.Texts())
			}
			if r.X < left || r.X+r.W > left+firstCardWidth || r.W < 40 || r.Y < card.Y {
				t.Errorf("%v: %q out of the card or squeezed: %+v", width, label, r)
			}
		}
		link, _ := tt.Find("Approve with a signed-in Mac")
		send, _ := tt.Find("Send code")
		if mid := func(r ui.Rect) float32 { return r.Y + r.H/2 }; mid(link)-mid(send) > 4 || mid(send)-mid(link) > 4 {
			t.Errorf("%v: link and button not on one line: %+v %+v", width, link, send)
		}
		if dir := os.Getenv("HEYA_SHOT"); dir != "" {
			saveShot(t, tt, filepath.Join(dir, fmt.Sprintf("first-signin-en-%v.png", width)))
		}
	}
}

// A first-use card is in the middle of what is there for it from the first
// frame, below a title bar too (Settings signed out), and a window too short
// for it scrolls to its buttons.
func TestFirstCardCentred(t *testing.T) {
	a := newAppWith(appstate.Deps{})
	// Title and button are not the card's ends, so their middle sits a fixed
	// way off the card's: a card in the middle moves by half of what the
	// window grows, and is near the middle below the bar.
	middles := map[int]float32{}
	for _, height := range []int{760, 420} {
		tt := ui.NewTester(func(c *ui.Context) {
			kit.UsePalette(c)
			ui.Column(c).Fill().Children(func() {
				ui.Box(c).Height(38).FillWidth()
				ui.Column(c).FillWidth().Grow(1).MinHeight(0).Children(func() {
					a.lockedView(c, appstate.Snapshot{Connection: appstate.Locked, Note: "removed"})
				})
			})
		}, 900, height)
		tt.Frame()
		title, ok := tt.Find("这台 Mac 已经不在 Heya 账号里了，先停下了")
		button, ok2 := tt.Find("重新登录")
		if !ok || !ok2 {
			t.Fatalf("%d: %q", height, tt.Texts())
		}
		middles[height] = (title.Y + button.Y + button.H) / 2
		if want := 38 + float32(height-38)/2; middles[height]-want > 40 || want-middles[height] > 40 {
			t.Errorf("%d: card's middle near %v, want about %v", height, middles[height], want)
		}
	}
	if moved := middles[760] - middles[420]; moved < 168 || moved > 172 {
		t.Errorf("the card moved %v for a window 340 taller, want 170", moved)
	}
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	resetAgreement(t, true)
	tt := ui.NewTester(func(c *ui.Context) { kit.UsePalette(c); h.a.agreementView(c) }, 900, 420)
	tt.Frame()
	if r, _ := tt.Find("同意并继续"); r.H > 0 && r.Y+r.H <= 420 {
		t.Fatalf("too short a window shows the buttons without scrolling? %+v", r)
	}
	tt.Scroll(100, 200, 0, 400) // outside the card, so the terms' own scrolling box does not take it
	tt.Frame()
	if r, _ := tt.Find("同意并继续"); r.H == 0 || r.Y+r.H > 420 {
		t.Fatalf("scrolling does not reach 同意并继续: %+v", r)
	}
}

func TestAgyChooseShot(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	a := newAppWith(appstate.Deps{})
	a.front = true
	g := firstrun.Snapshot{Step: firstrun.Choose, Have: map[string]bool{"agy": true}}
	tt := ui.NewTester(func(c *ui.Context) {
		kit.UsePalette(c)
		a.setupView(c, g, appstate.Snapshot{Connection: appstate.Unpaired})
	}, 1120, 900)
	tt.SetDark(true)
	showLanguage(t, tt, "zh-Hans")
	tt.Frame()
	mustLabel(t, tt, "Antigravity")
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "first-setup-choose-agy-dark.png"))
	}
}
