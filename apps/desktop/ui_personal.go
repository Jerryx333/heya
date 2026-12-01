package main

import (
	"errors"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/egoist/mygo/ui"
)

type personalForm struct {
	name, habits, base              string
	nameBase, habitsBase            string
	nameDirty, habitsDirty, changed bool
	nameChanged                     bool
	habitsInvalid                   bool
	nameError, habitsError          string
	managed                         bool
	rev                             int64
	loaded, busy                    bool
	failed, saved                   string
	guide                           bool
}

func (a *App) loadPersonal(notice ...string) {
	f := &a.personal
	if f.busy {
		return
	}
	f.nameDirty = f.nameDirty || (f.loaded && f.name != f.nameBase)
	f.habitsDirty = f.habitsDirty || (f.loaded && f.habits != f.habitsBase)
	nameBase, habitsBase := f.nameBase, f.habitsBase
	f.busy, f.failed = true, ""
	rev := a.state.Snapshot().SettingsRev
	f.rev = rev
	ctx := a.context()
	a.run(func() {
		value, err := a.state.PersonalSettings(ctx)
		a.uiUpdate(func() {
			f.busy = false
			if err != nil {
				f.failed = personalError(err, "load")
				return
			}
			f.nameError, f.habitsError = value.NameError, value.HabitsError
			f.habitsInvalid = value.HabitsError == "habits-invalid"
			if value.NameError == "" {
				f.nameChanged = f.nameChanged || (f.nameDirty && value.CallName != nameBase)
				if !f.nameDirty {
					f.name = value.CallName
				}
				f.nameBase = value.CallName
			}
			if value.HabitsError == "" {
				f.changed = f.changed || (f.habitsDirty && value.Text != habitsBase)
				if !f.habitsDirty {
					f.habits = value.Text
				}
				f.habitsBase = value.Text
			}
			if f.nameChanged || f.changed {
				f.failed = "updated"
			}
			f.loaded = true
			f.base, f.managed, f.rev = value.Base, value.CallNameManaged, rev
			if len(notice) != 0 {
				f.failed = notice[0]
				f.changed = false
			}
		})
	})
}
func (a *App) savePersonal(habits bool) {
	f := &a.personal
	if f.busy || !f.loaded {
		return
	}
	if (habits && f.changed) || (!habits && f.nameChanged) {
		if habits {
			f.changed, f.failed = false, "habits-changed"
		} else {
			f.nameChanged, f.failed = false, "updated-confirm"
		}
		return
	}
	value := strings.TrimSpace(f.name)
	if habits {
		value = f.habits
	}
	f.busy, f.failed, f.saved = true, "", ""
	ctx := a.context()
	base := f.base
	a.run(func() {
		result, err := a.state.SavePersonalSetting(ctx, habits, value, base)
		a.uiUpdate(func() {
			f.busy = false
			if err != nil {
				f.failed = personalError(err, "save")
				if f.failed == "habits-changed" {
					a.loadPersonal("habits-changed")
				}
				return
			}
			if habits {
				f.saved = "habits"
				f.habits, f.base = result.Text, result.Base
				f.habitsBase, f.habitsDirty, f.changed = result.Text, false, false
				f.habitsInvalid, f.habitsError = false, ""
			} else {
				f.saved = "name"
				f.name = result.CallName
				f.nameBase, f.nameDirty = result.CallName, false
				f.nameChanged = false
			}
		})
	})
}
func (a *App) personalSettings(c *ui.Context) {
	f, p := &a.personal, kit.Colors(c.Theme().Dark)
	if a.state != nil && a.state.Snapshot().SettingsRev != f.rev && !f.busy {
		a.loadPersonal()
	}
	if !f.loaded && !f.busy && f.failed == "" {
		a.loadPersonal()
	}
	// 通用's other sections' look ( 细节普查 第 5 批): a small title over a
	// card, a row each, and 助手名字's one save button (primary, beside what
	// it saves), named for what it saves.
	ui.Column(c).Gap(12).FillWidth().Children(func() {
		kit.SettingsSection(c, locales.PersonalTitle(), "", nil, func() {
			nameNote := ""
			if f.managed {
				nameNote = locales.PersonalManaged()
			}
			settingsRow(c, locales.PersonalCallName(), nameNote, func() {
				ui.Row(c).Gap(8).Shrink(0).AlignItems(ui.Center).Children(func() {
					kit.FieldInput(c, &f.name, locales.PersonalNameHint()).Width(200).Disabled(f.busy || !f.loaded || f.managed || f.nameError != "")
					if kit.PrimaryButton(c, locales.CommonSave()).Label(locales.PersonalSaveName()).Disabled(f.busy || !f.loaded || f.managed || f.nameError != "").Clicked() {
						a.savePersonal(false)
					}
				})
			})
			kit.NavRule(c)
			ui.Column(c).Padding(11, 14).Gap(8).FillWidth().Children(func() {
				ui.Column(c).Gap(3).FillWidth().Children(func() {
					ui.Text(c, locales.PersonalHabits()).FontSize(kit.FontBody).TextColor(p.InkStrong)
					ui.Text(c, locales.PersonalSafety()).FontSize(kit.FontCaption).TextColor(p.Ink2).LineHeight(1.4).Pretty()
				})
				kit.FieldArea(c, &f.habits, locales.PersonalHabitsHint(), 5, 12).FillWidth().Disabled(f.busy || !f.loaded || f.habitsError != "")
				ui.Row(c).Gap(8).FillWidth().AlignItems(ui.Center).Children(func() {
					ui.Text(c, locales.PersonalCount(strconv.Itoa(utf8.RuneCountInString(f.habits)))).FontSize(kit.FontCaption).TextColor(p.Ink2)
					ui.Spacer(c)
					if f.habitsInvalid && kit.OutlineButton(c, locales.PersonalReset()).Disabled(f.busy).Clicked() {
						a.resetPersonalHabits()
					}
					if kit.PrimaryButton(c, locales.CommonSave()).Label(locales.PersonalSaveHabits()).Disabled(f.busy || !f.loaded || f.habitsError != "" || utf8.RuneCountInString(f.habits) > 4000).Clicked() {
						a.savePersonal(true)
					}
				})
			})
		})
		for _, code := range []string{f.nameError, f.habitsError} {
			if code != "" {
				personalProblem(c, code)
			}
		}
		if (f.nameError != "" || (f.habitsError != "" && !f.habitsInvalid)) && kit.OutlineButton(c, locales.CommonRetry()).Disabled(f.busy).Clicked() {
			a.loadPersonal()
		}
		if f.busy {
			a.spinner(c)
		}
		if f.failed != "" {
			message := personalFailure(f.failed)
			if f.failed == "load" {
				message = locales.PersonalLoadFailed()
			}
			if personalFieldCode(f.failed) {
				fieldError(c, message)
			} else {
				kit.ErrorRowWith(c, message, "", func() {
					if !f.loaded && kit.OutlineButton(c, locales.CommonRetry()).Clicked() {
						a.loadPersonal()
					}
				})
			}
		}
		if f.saved != "" {
			message := locales.PersonalNameSaved()
			if f.saved == "habits" {
				message = locales.PersonalHabitsSaved()
			}
			ui.Text(c, message).TextColor(p.Ink2)
		}
	})
}
func (a *App) guidePersonal(c *ui.Context) {
	a.personalSettings(c)
	if kit.OutlineButton(c, locales.PersonalSkip()).Disabled(a.personal.busy).Clicked() {
		a.personal.guide = false
	}
}

func personalError(err error, fallback string) string {
	var api *heyaapi.Error
	if errors.As(err, &api) {
		return api.Code
	}
	return fallback
}

// personalFieldCode is whether a code is about what was typed (a name too
// long, habits not valid): red words under the field, not a red row.
func personalFieldCode(code string) bool {
	switch code {
	case "habits-invalid", "call-name-managed", "call-name-too-long", "call-name-invalid", "call-name-reserved":
		return true
	}
	return false
}

// personalProblem is a code's words: under the field when it is the field's,
// else a red row.
func personalProblem(c *ui.Context, code string) {
	if personalFieldCode(code) {
		fieldError(c, personalFailure(code))
		return
	}
	kit.ErrorRow(c, personalFailure(code))
}

func personalFailure(code string) string {
	switch code {
	case "load":
		return locales.PersonalLoadFailed()
	case "updated-confirm":
		return locales.PersonalReviewUpdate()
	case "updated":
		return locales.PersonalUpdated()
	case "habits-changed":
		return locales.PersonalChanged()
	case "habits-invalid":
		return locales.PersonalInvalid()
	case "call-name-managed":
		return locales.PersonalManaged()
	case "call-name-too-long":
		return locales.PersonalNameLong()
	case "call-name-invalid":
		return locales.PersonalNameInvalid()
	case "call-name-reserved":
		return locales.PersonalNameReserved()
	case "habits-busy":
		return locales.PersonalBusy()
	default:
		return locales.PersonalSaveFailed()
	}
}

func (a *App) resetPersonalHabits() {
	f := &a.personal
	if f.busy || !f.habitsInvalid {
		return
	}
	f.busy = true
	a.run(func() {
		value, err := a.state.ResetPersonalHabits(a.context())
		a.uiUpdate(func() {
			f.busy = false
			if err != nil {
				f.failed = personalError(err, "save")
				return
			}
			f.habits, f.base, f.habitsBase = value.Text, value.Base, value.Text
			f.habitsInvalid, f.habitsDirty, f.changed = false, false, false
			f.habitsError, f.failed, f.saved = "", "", "habits"
		})
	})
}
