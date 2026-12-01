package shortcuts

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

type Host interface {
	Name(string) string             // UI thread.
	Symbols(string) string          // UI thread.
	CancelRecording()               // UI thread.
	UpdateMenus()                   // UI thread.
	StartRecording(string)          // UI thread.
	RecordInput(ui.InputEvent) bool // UI thread, called by the focused recorder.
	Reset(string) string            // UI thread.
	ResetAll() string               // UI thread.
}
type Page struct {
	host    Host
	editing bool
}

func New(host Host) *Page { return &Page{host: host} }

// Left retains the expanded block and releases the native recorder.
func (p *Page) Left() { p.host.CancelRecording() }

// shortcutsSettings is 通用's last block: one row per shortcut with
// its keys at the right; 改快捷键 unfolds the recorder this page always had.
func (a *Page) View(c *ui.Context, ids []string, recording, errorID, problem string) {
	p := kit.Colors(c.Theme().Dark)
	kit.SettingsSection(c, locales.ShortcutsTitle(), locales.ShortcutsBlockNote(), func() {
		if kit.OutlineButton(c, locales.ShortcutsChangeButton()).Clicked() {
			a.host.CancelRecording()
			recording = ""
			a.editing = !a.editing
			if a.editing {
				a.host.UpdateMenus()
			}
		}
	}, func() {
		if !a.editing {
			ui.Row(c).FillWidth().Wrap().Padding(12, 14).Gap(12).Children(func() {
				for _, id := range ids {
					ui.Row(c).Width(220).Gap(12).AlignItems(ui.Center).Children(func() {
						ui.Text(c, a.host.Name(id)).FontSize(kit.FontBody).TextColor(p.Ink).Grow(1)
						ui.Text(c, a.host.Symbols(id)).FontSize(kit.FontBody).TextColor(p.Ink2)
					})
				}
			})
			return
		}
		for i, id := range ids {
			if i > 0 {
				kit.NavRule(c)
			}
			ui.Column(c).FillWidth().Padding(11, 14).Gap(8).Children(func() {
				ui.Row(c).FillWidth().Gap(12).AlignItems(ui.Center).Children(func() {
					ui.Text(c, a.host.Name(id)).FontSize(kit.FontBody).TextColor(p.Ink).Grow(1)
					ui.Text(c, a.host.Symbols(id)).FontSize(kit.FontBody).TextColor(p.Ink2)
					if kit.OutlineButton(c, locales.ShortcutsChange()).Label(locales.ShortcutsChangeItem(a.host.Name(id))).Clicked() {
						a.host.StartRecording(id)
						recording, errorID, problem = id, "", ""
					}
					if kit.OutlineButton(c, locales.ShortcutsReset()).Label(locales.ShortcutsResetItem(a.host.Name(id))).Clicked() {
						recording, errorID, problem = "", id, a.host.Reset(id)
					}
				})
				if recording == id {
					ui.Box(c).FillWidth().Focusable().Focus().Label(locales.ShortcutsRecording()).HandleInput(a.host.RecordInput).Children(func() {
						ui.Text(c, locales.ShortcutsRecording()).FontSize(kit.FontCaption).TextColor(p.Accent)
					})
				}
				if errorID == id && problem != "" {
					ui.Text(c, problem).FontSize(kit.FontCaption).TextColor(p.Danger)
				}
			})
		}
		kit.NavRule(c)
		ui.Row(c).Padding(11, 14).Gap(8).AlignItems(ui.Center).Children(func() {
			if kit.OutlineButton(c, locales.ShortcutsResetAll()).Clicked() {
				errorID, problem = "all", a.host.ResetAll()
			}
			if errorID == "all" && problem != "" {
				ui.Text(c, problem).FontSize(kit.FontCaption).TextColor(p.Danger)
			}
		})
	})
}
