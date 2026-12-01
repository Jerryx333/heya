package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/cloud"
	"heya/apps/desktop/internal/ui/kit"
)

// The agreement and the sign-in say 中文 / English at their top: a pick shows at
// once and is kept like Settings' Language. SHOT_DIR=<dir> saves them.
func TestFirstScreensSwitchLanguage(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	var shown []string
	h.a.setLocale = func(tag string) { shown = append(shown, tag) }
	h.waitReady(t)
	resetAgreement(t, true)
	for _, page := range []struct {
		name string
		view func(*ui.Context)
		zh   string
		en   string
	}{
		{"agreement", h.a.agreementView, "同意并继续", "Agree"},
		{"signin", h.a.signInGate, "登录 Heya", "Sign in"},
	} {
		if page.name == "signin" {
			cn := newFakeNode(t, "cn", "github", "email")
			h.a.cloud = newCloudStateFor([]cloud.Node{cn.node()}, &cloud.MemoryBlob{}, "cn")
			h.a.loadMethods()
		}
		tt := ui.NewTester(func(c *ui.Context) { kit.UsePalette(c); page.view(c) }, 1120, 760)
		showLanguage(t, tt, "zh-Hans")
		mustLabel(t, tt, "中文")
		mustLabel(t, tt, "English")
		if !tt.HasText(page.zh) {
			t.Fatalf("%s: not in Chinese: %q", page.name, tt.Texts())
		}
		shot(t, tt, "first-lang-"+page.name+"-zh")
		shown = nil
		mustClick(t, tt, "English")
		tt.Frame()
		if h.a.language != "en" || len(shown) != 1 || shown[0] != "en" {
			t.Fatalf("%s: English not picked: %q %v", page.name, h.a.language, shown)
		}
		if data, err := os.ReadFile(h.a.languageFile); err != nil || strings.TrimSpace(string(data)) != "en" {
			t.Fatalf("%s: not kept: %q %v", page.name, data, err)
		}
		showLanguage(t, tt, "en") // what mygo does next
		if !strings.Contains(strings.Join(tt.Texts(), "\n"), page.en) {
			t.Fatalf("%s: not in English: %q", page.name, tt.Texts())
		}
		shot(t, tt, "first-lang-"+page.name+"-en")
		mustClick(t, tt, "中文")
		tt.Frame()
		if h.a.language != "zh-Hans" {
			t.Fatalf("%s: back to Chinese: %q", page.name, h.a.language)
		}
	}
}

func shot(t *testing.T, tt *ui.Tester, name string) {
	if dir := os.Getenv("SHOT_DIR"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, name+".png"))
	}
}
