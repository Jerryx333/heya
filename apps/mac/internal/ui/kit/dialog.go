package kit

import (
	"pal/apps/mac/locales"

	"github.com/egoist/mygo/ui"
)

// Question is a yes-or-cancel question in Heya's own dialog. The system
// alert drew macOS's blue and grey over the theme (老板 2026-10-29「优化下
// heya app 所有弹窗，要符合主题」); answer runs on the UI thread.
type Question struct {
	// text resolves local labels only when drawn. Legacy callers can still
	// supply literal content; localized callers keep codes and arguments.
	Text                        func() Question
	Title, Message, Detail, Yes string
	Answer                      func(bool)
	// returnYes gives the action the focus, so Return answers yes.
	ReturnYes bool
	Danger    bool
}

// CancelLabel follows the app language, including for server-provided actions.
func CancelLabel(_ string) string { return locales.CommonCancel() }

// ThemedDialog is ui.Modal in the theme: the card color raised over the
// dimmed window, a hairline, the theme's corners and a shadow that reads
// in the dark. Every dialog of Heya's own goes through it; fn builds the
// panel's content and may restyle the panel.
func ThemedDialog(c *ui.Context, open *bool, fn func(panel ui.Element)) ui.Element {
	p := Colors(c.Theme().Dark)
	scrim := p.InkStrong.Alpha(0.28)
	if p.Dark {
		scrim = ui.RGBA(0, 0, 0, 0.55)
	}
	return ui.DialogBase(c, open, func(back, panel ui.Element) {
		back.Background(scrim)
		// Kept inside the window, as ui.Modal does: Add phone and a large
		// picture are taller than the window's least height.
		panel.Padding(20).Gap(12).Radius(RadiusBox).Background(p.Card).Border(1, p.ButtonLine).
			Shadow(0, 14, 40, 0, ShadowColor(p, 0.18)).MaxWidthPercent(94).MaxHeightPercent(94)
		fn(panel)
	})
}

// ShadowColor is the shadow under a raised panel: the theme's darkest ink
// at strength in light, black at about twice it in the dark, where a faint
// one does not show on the dark ground.
func ShadowColor(p Palette, strength float32) ui.Color {
	if p.Dark {
		return ui.RGBA(0, 0, 0, min(1, strength*2.6))
	}
	return p.InkStrong.Alpha(strength)
}

// DangerButton is the action of a question that cannot be taken back:
// solid in the theme's danger color, deeper under the pointer and pressed.
func DangerButton(c *ui.Context, label string) ui.Element {
	p := Colors(c.Theme().Dark)
	b := ui.Button(c, label).
		Border(1, ui.Color{}). // one height with OutlineButton beside it
		TextColor(p.OnAccent).
		FontSize(FontBody).
		Padding(6, 14).
		Radius(RadiusControl)
	toward := ui.Hex("#000000")
	if p.Dark {
		toward = ui.Hex("#FFFFFF")
	}
	bg := p.Danger
	switch {
	case b.Pressed():
		bg = bg.Mix(toward, 0.2)
	case b.Hovered():
		bg = bg.Mix(toward, 0.1)
	}
	return PressFeedback(c, b.Background(bg))
}
