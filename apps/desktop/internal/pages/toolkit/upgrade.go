package toolkit

import (
	"strings"
	"unicode"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// toolkitAsk is the Toolkit page's upgrade button (「加个操作按钮吧，
// 一键更新之类的，或者新建任务之类的都行」): asking, its task is being started; failed,
// the last one could not be; task, the one started for the check made at checkedAt, which
// the button opens instead of starting another while that check is what the page shows.
type toolkitAsk struct {
	asking, failed bool
	checkedAt      int64
	task           int64
}

// started is the task already started for this check, 0 when none.
func (f toolkitAsk) started(t heyaapi.Toolkit) int64 {
	if f.checkedAt == t.CheckedAt {
		return f.task
	}
	return 0
}

// toolkitUpgradeItems are the lines of what has something newer, in the page's order: a
// tool behind its latest, or a pinned build whose fork is behind upstream.
func toolkitUpgradeItems(t heyaapi.Toolkit) []string {
	var items []string
	for _, tool := range toolkitRows(t) {
		for _, m := range t.Machines {
			cell, ok := tool.Cells[m.Name]
			if !ok {
				continue
			}
			name, machine, version := toolkitWord(tool.Name), toolkitWord(m.Name), toolkitWord(cell.Version)
			if name == "" || machine == "" {
				name, machine = "?", "?"
			}
			if version == "" {
				version = "?"
			}
			if cell.State == "behind" {
				latest := toolkitWord(cell.Latest)
				if latest == "" {
					latest = locales.ToolkitNewer()
				}
				items = append(items, locales.ToolkitAskBehind(machine, name, version, latest))
			}
			if f := cell.Fork; f != nil && f.State == "behind" {
				items = append(items, locales.ToolkitAskFork(f.Behind, machine, name, version))
			}
		}
	}
	return items
}

// toolkitWord: a tool's, Mac's or version's name as it may stand in the task's words, which
// the task reads as the person's own. They come from each Mac's tools, so only what a name or
// version is made of passes (letters, digits,. _ + -, up to 40); anything else is "".
func toolkitWord(s string) string {
	if len(s) > 40 {
		return ""
	}
	for _, r := range s {
		if !(r < 128 && (unicode.IsLetter(r) || unicode.IsDigit(r)) || strings.ContainsRune("._+-", r)) {
			return ""
		}
	}
	return s
}

// toolkitUpgradePrompt is the task's words for what has something newer.
func toolkitUpgradePrompt(t heyaapi.Toolkit) string {
	items := toolkitUpgradeItems(t)
	return locales.ToolkitAskPrompt(len(items), strings.Join(items, "\n"))
}

// askUpgrade reopens the task already started for this check.
func (p *Page) askUpgrade(t heyaapi.Toolkit) {
	f := &p.toolkitAsk
	if id := f.started(t); id != 0 {
		p.host.OpenTask(id)
		return
	}
	if f.asking || len(toolkitUpgradeItems(t)) == 0 {
		return
	}
	f.asking, f.failed = true, false
	p.host.StartUpgrade(toolkitUpgradePrompt(t), func(id int64, err error) {
		f.asking, f.failed = false, err != nil
		if err != nil {
			return
		}
		f.checkedAt, f.task = t.CheckedAt, id
		p.host.OpenTask(id)
	})
}
