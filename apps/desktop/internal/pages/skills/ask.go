package skills

import (
	"unicode"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// askSkill starts a task that explains the skill and changes it when asked, and opens it in
// the main window. The task
// is told the folder: a skill switched off is in no session's list, and a change is made
// where the skill is kept. A task of its own: the AI and model chosen last for new tasks,
// and nothing of what the new-task form holds for its one next task (a dispatch picked,
// a lock), which stays for that task.
func (page *Page) askSkill(skill heyaapi.InstalledSkill) {
	f := &page.form
	if f.asking {
		return
	}
	request := heyaapi.CreateTaskRequest{Prompt: locales.SkillsAskPrompt(skill.Name, skill.Dir)}
	f.asking, f.askFailed = true, false
	page.host.OpenTask(request, func(err error) {
		f.asking, f.askFailed = false, err != nil
	})
}

// plainPath: a folder's path that can stand in a task's words as a path and nothing else:
// absolute, one line, no control character (a folder may be named anything, and the task
// reads what it is told as the person's own words).
func plainPath(dir string) bool {
	if len(dir) < 2 || dir[0] != '/' || len(dir) > 1024 {
		return false
	}
	for _, r := range dir {
		if unicode.IsControl(r) || r == '\u2028' || r == '\u2029' || r == '`' {
			return false
		}
	}
	return true
}
