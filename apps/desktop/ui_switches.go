package main

import (
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

type switchesForm struct {
	value                heyaapi.SettingsSwitches
	loaded, busy, failed bool
	rev                  int64
}

func (a *App) loadSwitches() {
	f := &a.switches
	if f.busy || a.state == nil {
		return
	}
	f.busy, f.failed = true, false
	f.rev = a.state.Snapshot().SettingsRev
	ctx := a.context()
	a.run(func() {
		value, err := a.state.SettingsSwitches(ctx)
		a.uiUpdate(func() {
			f.busy, f.failed = false, err != nil
			if err == nil {
				f.value, f.loaded = value, true
			}
		})
	})
}
func (a *App) saveSwitch(key heyaapi.SettingsSwitch, on bool) {
	f := &a.switches
	if f.busy || !f.loaded || f.failed {
		return
	}
	f.busy = true
	ctx := a.context()
	a.run(func() {
		value, err := a.state.SaveSettingsSwitch(ctx, key, on)
		a.uiUpdate(func() {
			f.busy, f.failed = false, err != nil
			if err == nil {
				f.value = value
			}
		})
	})
}

// switchesWanted reads the connected computer's switches when none were
// read yet or the settings changed since: 通用 and 分工's 通用规则 card both
// show them ( ④a), from the one a.switches.
func (a *App) switchesWanted() {
	f := &a.switches
	if a.state != nil && !f.busy && ((!f.loaded && !f.failed) || f.rev != a.state.Snapshot().SettingsRev) {
		a.loadSwitches()
	}
}

// switchesOff says the switches cannot be flipped: still loading, saving, or
// the last read or write failed.
func (a *App) switchesOff() bool {
	f := &a.switches
	return f.busy || !f.loaded || f.failed
}

// switchesTrouble is the spinner while the switches load or save, and the
// failure with 重试 when that went wrong.
func (a *App) switchesTrouble(c *ui.Context) {
	f := &a.switches
	if f.busy {
		a.spinner(c)
	}
	if f.failed {
		kit.ErrorRowWith(c, locales.SwitchesFailed(), "", func() {
			if kit.OutlineButton(c, locales.CommonRetry()).Disabled(f.busy).Clicked() {
				a.loadSwitches()
			}
		})
	}
}

func (a *App) switchesSettings(c *ui.Context) {
	f := &a.switches
	unsupported := a.dispatchUnsupported()
	a.switchesWanted()
	// 通用's other sections' look ( 细节普查 第 5 批). The switch keeps
	// the name heya, the iPhone and the approval cards say.
	ui.Column(c).Gap(12).FillWidth().Children(func() {
		kit.SettingsSection(c, locales.SwitchesTitle(), locales.SwitchesMachine(f.value.Machine), nil, func() {
			shown := false
			for _, s := range []struct {
				key         heyaapi.SettingsSwitch
				title, note string
				on          bool
			}{
				{heyaapi.SwitchHandsoff, locales.SwitchesHandsoff(), locales.SwitchesHandsoffNote(), f.value.Handsoff},
				{heyaapi.SwitchPrivacyMask, locales.SwitchesPrivacy(), locales.SwitchesPrivacyNote(), f.value.PrivacyMask},
				{heyaapi.SwitchAutopilotDefault, locales.SwitchesAutopilotDefault(), locales.SwitchesAutopilotDefaultNote(), f.value.AutopilotDefault},
			} {
				if s.key == heyaapi.SwitchHandsoff && unsupported {
					continue
				}
				if shown {
					kit.NavRule(c)
				}
				shown = true
				settingsRow(c, s.title, s.note, func() {
					on := s.on
					ui.Switch(c, &on).Label(s.title).Disabled(a.switchesOff()).OnChange(func() { a.saveSwitch(s.key, on) })
				})
			}
		})
		a.switchesTrouble(c)
	})
}

// switchRow displays a setting for the connected computer in the division card.
func (a *App) switchRow(c *ui.Context, key heyaapi.SettingsSwitch, title, note string, value bool) {
	switchLine(c, title, note, value, a.switchesOff(), func(on bool) { a.saveSwitch(key, on) })
}

// switchLine is a switch with its name and a note under it, the switch at
// the row's end: the machine switches and the review guard alike.
func switchLine(c *ui.Context, title, note string, on, disabled bool, changed func(bool)) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Gap(12).FillWidth().AlignItems(ui.Center).Children(func() {
		ui.Column(c).Grow(1).Shrink(1).Gap(4).Children(func() {
			ui.Text(c, title).FontSize(kit.FontBody).TextColor(p.Ink)
			ui.Text(c, note).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
		})
		ui.Switch(c, &on).Label(title).Disabled(disabled).OnChange(func() { changed(on) })
	})
}
