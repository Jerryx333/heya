package main

import (
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"

	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// autoCwd marks a directory heya chose from what the task says (// 「新建任务自动识别目录」): the owner sees it was a guess and can change it.

// taskDirLabel is the task's folder on its chip, marked when heya guessed it.
func taskDirLabel(task heyaapi.Task) string {
	if task.CwdAuto != "" {
		return locales.TaskCwdAutoDir(task.Dir)
	}
	return task.Dir
}

// taskDirChip is where the task works. An open task on this Mac moves from
// its menu: the turn under way finishes where it is, the next one starts in
// a new session there; choosing the folder heya guessed keeps it as the
// owner's. A task on another Mac, or done, shows it as words.
func (a *App) taskDirChip(c *ui.Context, task heyaapi.Task, snapshot appstate.Snapshot) {
	a.taskDirWaitChip(c, task)
	if task.Dir == "" {
		return
	}
	label := taskDirLabel(task)
	if task.Machine != "" || task.Cwd == "" || (task.Status != "running" && task.Status != "idle") {
		fixedChip(c, kit.IconFolder, label, false).Tooltip(task.Cwd)
		return
	}
	move := func(dir string) {
		a.taskDirMenu = false
		if dir == task.Cwd && task.CwdAuto == "" {
			return
		}
		ctx, id := a.context(), task.ID
		a.run(func() { _ = a.state.MoveTask(ctx, id, dir) })
	}
	tip := locales.TaskCwdWhere()
	if task.CwdAuto != "" {
		tip = locales.TaskCwdAutoTip()
	}
	menuChip(c, kit.IconFolder, label, &a.taskDirMenu, tip+"\n"+task.Cwd, func() {
		menuHeading(c, locales.TaskCwdFolder())
		note := ""
		if task.CwdAuto != "" {
			note = locales.TaskCwdAuto()
		}
		if menuItem(c, shortPath(task.Cwd), note, true, true) {
			move(task.Cwd)
		}
		var others []string
		for _, dir := range recentDirs(snapshot.TaskDirs, a.recentDirs) {
			if dir != task.Cwd {
				others = append(others, dir)
			}
		}
		if len(others) > 0 {
			menuRule(c)
			menuHeading(c, locales.TaskCwdRecent())
			for _, dir := range others {
				if menuItem(c, shortPath(dir), "", true, false) {
					move(dir)
				}
			}
		}
		menuRule(c)
		if menuItem(c, locales.TaskCwdChooseFolderMenu(), "", false, false) {
			a.taskDirMenu = false
			a.chooseFolderFor(func(dir string) {
				a.rememberDir(dir)
				move(dir)
			})
		}
	})
}

// chooseFolderFor asks the system for a directory and hands it to then on
// the UI thread.
func (a *App) chooseFolderFor(then func(string)) {
	win := a.mainWindow()
	a.run(func() {
		paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: win, Title: locales.TaskCwdChooseFolder(), ButtonLabel: locales.TaskCwdChoose(), Directory: true})
		if err != nil || len(paths) == 0 {
			return
		}
		a.uiUpdate(func() { then(paths[0]) })
	})
}
