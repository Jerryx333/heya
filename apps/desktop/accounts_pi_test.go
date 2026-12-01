package main

import (
	"os"
	"path/filepath"
	"testing"

	"heya/apps/desktop/internal/firstrun"
	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

//: an API key can be for pi; pi takes a relay's address (no makers' presets,
// which are Claude Code's) and a model, without which it cannot be tried.
func TestAccountAPIFormOffersPi(t *testing.T) {
	a := &App{}
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Fill().Padding(24).Background(kit.Colors(c.Theme().Dark).Card).Children(func() { a.accountAPIForm(c, false) })
	}, 800, 520)
	shot := func(name string) {
		tt.Frame()
		if dir := os.Getenv("HEYA_SHOT"); dir != "" {
			saveShot(t, tt, filepath.Join(dir, "api-form-"+name+".png"))
		}
	}
	a.accountForm.api = guideAPIForm{open: true, agent: firstrun.Claude}
	shot("claude")
	mustLabel(t, tt, "Claude Code")
	mustLabel(t, tt, "Codex")
	mustLabel(t, tt, "pi")
	mustLabel(t, tt, "DeepSeek")
	mustClick(t, tt, "pi")
	tt.Frame()
	if a.accountForm.api.agent != firstrun.Pi || a.accountForm.api.provider != "" {
		t.Fatalf("picking pi: %+v", a.accountForm.api)
	}
	if hasLabel(tt, "DeepSeek") {
		t.Fatalf("pi shows the makers' presets: %q", tt.Texts())
	}
	a.accountForm.api.base, a.accountForm.api.key = "https://api.deepseek.com", "sk-fake-private"
	shot("pi-no-model")
	_ = tt.Click("试一下并添加")
	if a.accountForm.testing {
		t.Fatal("pi without a model was tried")
	}
	a.accountForm.api.model = "deepseek-flash"
	shot("pi")
	for _, text := range tt.Texts() {
		if text == "sk-fake-private" {
			t.Fatal("密钥出现在界面")
		}
	}
}
