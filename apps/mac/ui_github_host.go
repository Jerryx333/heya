package main

import "github.com/egoist/mygo/ui"

const selGitHub = "review:github"

type githubHost struct{ a *App }

func (h githubHost) Markdown(c *ui.Context, text string)       { h.a.markdownView(c, text, false) }
func (h githubHost) StartTask(text string)                     { h.a.githubNewTask(text) }
func (githubHost) TabNote(c *ui.Context, note string)          { tabNote(c, note) }
func (githubHost) LanguagePill(c *ui.Context, language string) { pill(c, language, false) }

// githubNewTask opens the new task form with text in its box, the caret at
// its end; the owner picks the folder and seat there as for any task.
func (a *App) githubNewTask(text string) {
	a.newDraft = text
	a.newTask()
}
