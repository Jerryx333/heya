package main

import (
	"context"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// The skills page  is a tab of the Settings window, after AI (「把入口放到
// 设置里面」; for half a day it was a row of the main window's left column). It opens on what
// can be installed (精选技能), two cards to a row; what is installed is behind 已安装(n), beside
// the search box and 添加技能. Friends never read the word 商店 here: nothing is sold.
const tabSkills = "skills"

var iconSkills = kit.Svg(`<path d="M4 4h6a3 3 0 0 1 3 3v14a4 4 0 0 0-4-2H4z"/><path d="M13 7a3 3 0 0 1 3-3h5v15h-4a4 4 0 0 0-4 2"/>`)

type skillsHost struct{ a *App }

func (h skillsHost) State() *appstate.State      { return h.a.state }
func (h skillsHost) Context() context.Context    { return h.a.context() }
func (h skillsHost) Run(fn func())               { h.a.run(fn) }
func (h skillsHost) ShowQuestion(q kit.Question) { h.a.showQuestion(q) }
func (h skillsHost) Skeleton(c *ui.Context, label string) ui.Element {
	return h.a.skeleton(c, kit.SkeletonList, label)
}
func (h skillsHost) MenuButton(c *ui.Context, key, label string) (ui.Element, *bool) {
	return h.a.settingsMenuButton(c, key, label)
}
func (h skillsHost) ChooseFolder(then func(string)) { h.a.chooseFolderFor(then) }

func (h skillsHost) OpenTask(req heyaapi.CreateTaskRequest, done func(error)) {
	a := h.a
	snapshot := a.state.Snapshot()
	req.Seat = a.taskSeat(snapshot)
	a.withTaskModel(snapshot, &req)
	ctx := a.context()
	a.run(func() {
		id, err := a.state.CreateTask(ctx, req)
		a.uiUpdate(func() {
			done(err)
			if err == nil {
				a.selectTask(id)
				a.showMain()
			}
		})
	})
}

func (h skillsHost) StartStarter(prompt string) {
	h.a.newTask()
	h.a.startStarter(h.a.state.Snapshot(), starter{fill: prompt})
	h.a.showMain()
}
