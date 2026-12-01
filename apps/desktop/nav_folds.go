package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/flavor"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// The task groups of the column fold under their headings ( 第 1 批,
// 统一设计「主窗口骨架」): 需要你, 进行中, 做完了 and 稍后 open (:
// 「这俩改成默认展开」), 在等别的 and 已关闭 folded until opened; a click on a
// heading folds or opens it, and the choice is kept on this Mac in
// ~/.config/heya/nav-folds.json.
const (
	foldNeeds   = "needs"
	foldRunning = "running"
	foldDone    = "done"
	foldLater   = "later"
	foldWaiting = "waiting"
	foldClosed  = "closed"
)

// foldedFirst is whether a group starts folded.
func foldedFirst(key string) bool {
	return key == foldWaiting || key == foldClosed
}

// navFoldsFileFor is where the folds are kept; tests keep them in memory.
func navFoldsFileFor() string {
	if testing.Testing() {
		return ""
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir(), "nav-folds.json")
}

func loadNavFolds(file string) map[string]bool {
	folds := map[string]bool{}
	if file == "" {
		return folds
	}
	if data, err := os.ReadFile(file); err == nil {
		_ = json.Unmarshal(data, &folds)
	}
	return folds
}

// folded is whether a group is folded: open while it shows the row chosen
// from elsewhere (navPeek), else as last left, else as it starts.
func (a *App) folded(key string) bool {
	if a.navPeek[key] {
		return false
	}
	if on, ok := a.navFolds[key]; ok {
		return on
	}
	return foldedFirst(key)
}

// setFolded folds or opens a group and keeps it so.
func (a *App) setFolded(key string, on bool) {
	if a.navFolds == nil {
		a.navFolds = map[string]bool{}
	}
	delete(a.navPeek, key) // a click on the heading is the owner's own choice
	if a.folded(key) == on {
		return
	}
	a.navFolds[key] = on
	if a.navFoldsFile == "" {
		return
	}
	data, err := json.Marshal(a.navFolds)
	if err != nil || os.MkdirAll(filepath.Dir(a.navFoldsFile), 0o700) != nil {
		return
	}
	tmp := a.navFoldsFile + ".tmp"
	if os.WriteFile(tmp, data, 0o600) == nil {
		_ = os.Rename(tmp, a.navFoldsFile)
	}
}

// navFoldHeading is a group's heading that folds it. The whole heading is the
// fold button: a light ground and a pointer on hover, and a chevron at its end
// that is always there (› folded, ⌄ open) and darkens on hover, so the heading
// reads as something to click. The
// chevron sits at the end, not before the icon, so the icon keeps the place it
// has in navHeading whether folded or not. Its count
// is on the accent for 需要你 (strong), quiet for the rest; end sits at the
// row's end, outside the fold button (the sort menu). Optional detail labels
// follow the count in quiet text; strong zero counts are hidden.
func (a *App) navFoldHeading(c *ui.Context, key string, icon *ui.SVG, title string, count int, strong bool, end func(), detail ...string) {
	folded := a.folded(key)
	if foldHeading(c, folded, icon, title, count, strong, end, detail...) {
		a.setFolded(key, !folded)
	}
}

// foldHeading draws a fold heading (see navFoldHeading) and says whether it
// was clicked; 会话 keeps its own fold and draws its heading with it too, so
// every fold in the column looks and answers the same. While a sort menu sits
// at the end (end), the chevron shows on hover only, so two ⌄ never sit side
// by side.
func foldHeading(c *ui.Context, folded bool, icon *ui.SVG, title string, count int, strong bool, end func(), detail ...string) (clicked bool) {
	p := kit.Colors(c.Theme().Dark)
	withEnd := end != nil && !folded
	// 12+4 above and 4+4 below and 4+4 before the icon: the same place as
	// navHeading's 16, 8, 8, with room for the hover ground around it.
	// Folded, the heading is a card of its own, so a closed group still reads
	// as a module and not as loose text on the column: 1+3+4
	// before the icon and 1+7+4 after the chevron keep both where they are open.
	outer := ui.Row(c).Gap(8).AlignItems(ui.Center).FillWidth()
	if folded {
		outer = outer.Padding(12, 0, 0, 0)
	} else {
		outer = outer.Padding(12, 8, 4, 4)
	}
	wrap := func(body func()) {
		if !folded {
			body()
			return
		}
		ui.Row(c).FillWidth().AlignItems(ui.Center).Radius(kit.RadiusBox).Background(p.Card).Border(1, p.Line).
			Shadow(0, 1, 3, 0, kit.ShadowColor(p, 0.06)).Padding(3, 7, 3, 3).Children(body)
	}
	outer.Children(func() {
		wrap(func() {
			head := ui.ButtonBase(c).Padding(4, 4, 4, 4).Radius(kit.RadiusControl).Grow(1).Cursor(ui.CursorPointer)
			hovered := head.Hovered()
			if hovered {
				head.Background(p.Card2)
			}
			head.Children(func() {
				ui.Row(c).Gap(8).AlignItems(ui.Center).FillWidth().Children(func() {
					ui.Box(c).Size(22, 22).Radius(kit.RadiusControl).Background(p.Card2).Children(func() {
						ui.Icon(c, icon).FontSize(13).TextColor(p.Ink2).Margin(ui.Auto)
					})
					ui.Text(c, title).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
					if strong && count > 0 {
						ui.Box(c).Padding(1, 7).Radius(9).Background(p.Accent).Children(func() {
							ui.Textf(c, "%d", count).FontSize(kit.FontCaption).Bold().TextColor(p.OnAccent)
						})
					} else if !strong {
						ui.Textf(c, "%d", count).FontSize(kit.FontBody).TextColor(p.Ink3)
					}
					for _, text := range detail {
						ui.Text(c, text).FontSize(kit.FontCaption).TextColor(p.Ink3)
					}
					ui.Spacer(c)
					if withEnd && !hovered {
						return
					}
					chevron, ink := iconChevronDown, p.Ink3
					if folded {
						chevron = iconChevron
					}
					if hovered {
						ink = p.Ink2
					}
					ui.Icon(c, chevron).FontSize(13).TextColor(ink)
				})
			})
			clicked = head.Clicked()
			if withEnd {
				end()
			}
		})
	})
	return clicked
}

// showChosenGroup opens, for as long as it is chosen, the group of a row
// chosen from elsewhere (Earlier needs nothing: splitEarlierTasks keeps the
// chosen task out of it) (a notification, ⌘J, a link): only
// shown, not kept in nav-folds.json, and a click on the heading still folds
// it.
func (a *App) showChosenGroup(groups map[string][]string) {
	current := a.navCurrent()
	if current == a.navShownSel {
		return
	}
	a.navShownSel, a.navPeek = current, map[string]bool{}
	for key, ids := range groups {
		if slices.Contains(ids, current) {
			a.navPeek[key] = true
		}
	}
}

// navNearest is where a step goes from a row folded away under its heading
//: the next shown row below it, or above it going up, as if
// every group were open; the top when the row is nowhere.
func (a *App) navNearest(snapshot appstate.Snapshot, order []string, step int) int {
	peek := a.navPeek
	a.navPeek = map[string]bool{foldNeeds: true, foldRunning: true, foldDone: true, foldLater: true, foldWaiting: true, foldClosed: true}
	all := a.navOrder(snapshot)
	a.navPeek = peek
	from := slices.Index(all, a.navCurrent())
	if from < 0 {
		return 0
	}
	for i := from + step; i >= 0 && i < len(all); i += step {
		if at := slices.Index(order, all[i]); at >= 0 {
			return at
		}
	}
	if step > 0 {
		return len(order) - 1 // nothing shown below: the last row
	}
	return 0
}

// taskSels are the tasks' row ids.
func taskSels(tasks []heyaapi.Task) []string {
	ids := make([]string, len(tasks))
	for i, task := range tasks {
		ids[i] = taskSel(task.ID)
	}
	return ids
}
