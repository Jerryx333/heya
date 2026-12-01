package main

import (
	"heya/apps/desktop/locales"
	"slices"
	"strings"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

// newTaskLock is the new task's lock: one switch that keeps the task to
// the currently-selected seat's maker (vendor) alone. While it is on, the box
// asks no model for grey text, there is no Dispatch chip, and heya hands jobs to
// that maker's seats alone (从一个一个勾
// 厂商改成只锁当前选的模型).
type newTaskLock struct {
	on      bool
	options *heyaapi.TaskLockOptions
	err     string
	loading bool
}

// seatMaker maps a seat to its maker (vendor) and label, from the lock options.
// It is the maker a lock keeps the task to: the one the selected seat belongs to.
func (a *App) seatMaker(seat string) (maker, label string) {
	if seat == "" || a.lock.options == nil {
		return "", ""
	}
	for _, choice := range a.lock.options.Makers {
		if slices.Contains(choice.Lead, seat) || slices.Contains(choice.Dispatch, seat) {
			return choice.Maker, choice.Label
		}
	}
	return "", ""
}

// lockSeat is the seat a lock keeps the new task to: the one chosen, or for
// Default the one heya leads it from, the Main chat's (老板 「我怎么没法选择
// 其他厂商？」: Default read Opus 5.5, yet the lock said to choose a model first).
func (a *App) lockSeat(snapshot appstate.Snapshot) string {
	seat, _ := a.modelSeat(snapshot)
	return seat.Name
}

// setSeat picks the new task's seat and keeps the lock with it: a seat with no
// maker has nothing to lock to, so the lock lets go.
func (a *App) setSeat(name string) {
	a.newSeat, a.seatMenu = name, false
	if a.lock.on && a.state != nil {
		if maker, _ := a.seatMaker(a.lockSeat(a.state.Snapshot())); maker == "" {
			a.lock.on = false
		}
	}
}

// loadLockOptions asks heya once what a task can be locked to.
func (a *App) loadLockOptions() {
	if a.lock.options != nil {
		return
	}
	a.fetchLockOptions()
}

// fetchLockOptions asks heya again even when options are cached, so a lock
// switched on shows the notice heya serves now, not the one from app start.
func (a *App) fetchLockOptions() {
	if a.lock.loading || a.state == nil {
		return
	}
	a.lock.loading = true
	ctx := a.context()
	a.run(func() {
		options, err := a.state.TaskLockOptions(ctx)
		a.uiUpdate(func() {
			a.lock.loading = false
			if err != nil {
				a.lock.err = err.Error()
				return
			}
			a.lock.options, a.lock.err = &options, ""
		})
	})
}

// lockChip is the one-switch lock: tap to keep the task to the selected seat's
// maker, tap again to let any model help. A seat with no maker (Default) has
// nothing to lock to, so the chip just reads "Lock" and does nothing.
func (a *App) lockChip(c *ui.Context, snapshot appstate.Snapshot) {
	a.loadLockOptions()
	p := kit.Colors(c.Theme().Dark)
	maker, label := a.seatMaker(a.lockSeat(snapshot))
	if a.taskOptions != nil {
		maker = a.exactMaker()
		label = maker
	}
	on := a.lock.on && maker != ""
	note, tip := locales.TasksOptionLockOff(), locales.TaskLockOnTip()
	if on {
		note, tip = locales.TasksOptionLockOn(label), locales.TaskLockOffTip()
	}
	// A row of the options card, its switch on the right.
	row := kit.InsetRing(ui.ButtonBase(c).FillWidth().Padding(9, 12).Radius(7).Tooltip(tip), 2)
	if row.Hovered() {
		row.Background(p.Hover)
	}
	toggle := func() {
		if a.lock.options == nil {
			return // still loading what a task can be locked to
		}
		if maker == "" {
			a.setTaskFormErr("l10n:taskLockChooseSeat")
			return
		}
		a.lock.on = !a.lock.on
		if a.lock.on {
			a.fetchLockOptions()
		}
	}
	row.Children(func() {
		ui.Row(c).Gap(10).AlignItems(ui.Center).Grow(1).Children(func() {
			optionLabel(c, kit.IconLock, locales.TasksOptionLock())
			ink := p.Ink3
			if on {
				ink = p.Accent
			}
			ui.Text(c, note).FontSize(kit.FontBody).TextColor(ink).SingleLine()
			shown := on
			ui.Switch(c, &shown).Label(locales.TasksOptionLock()).OnChange(toggle)
		})
	})
	if row.Clicked() {
		toggle()
	}
}

// lockArea is the new-task lock UI in one place: it asks heya what a task
// may be locked to (so the Lock chip never sits on "Loading…"), then shows what
// a lock cannot stop.
func (a *App) lockArea(c *ui.Context) {
	a.loadLockOptions()
	if a.lock.err != "" {
		kit.ErrorRow(c, a.lock.err) // not grey words: it is a failure
	}
	a.lockNoticeView(c)
}

// lockNoticeView is what a lock cannot stop, above the starters: a reminder
// only, with nothing to tap.
func (a *App) lockNoticeView(c *ui.Context) {
	if !a.lock.on || a.lock.options == nil {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Gap(6).Padding(10, 12).Background(p.Card2).Radius(8).Children(func() {
		for _, line := range a.lock.options.Notice {
			ui.Text(c, "· "+line).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
		}
	})
}

// lockRequest puts the lock on a new task's request; false, with why, when
// it cannot start yet. A locked task keeps to the selected seat's maker, led
// from that seat, and hands jobs to no other maker.
func (a *App) lockRequest(request *heyaapi.CreateTaskRequest, snapshot appstate.Snapshot) bool {
	if !a.lock.on {
		return true
	}
	seat := a.lockSeat(snapshot) // Default is locked to, and led from, the Main chat's seat
	maker, _ := a.seatMaker(seat)
	if a.taskOptions != nil {
		maker = a.exactMaker()
	}
	if maker == "" {
		a.setTaskFormErr("l10n:taskLockNoMaker")
		return false
	}
	request.Lock = &heyaapi.TaskLock{Makers: []string{maker}}
	request.Seat, request.Allow = seat, nil
	return true
}

// lockedChip marks a locked task in its box's bar.
func lockedChip(c *ui.Context, task heyaapi.Task) {
	if task.Locked != nil {
		fixedChip(c, kit.IconLock, locales.TaskLockLocked(strings.Join(task.Locked.Makers, "+")), false)
	}
}
