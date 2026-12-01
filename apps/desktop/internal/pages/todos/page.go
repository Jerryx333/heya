package todos

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
	"sort"
	"strings"
	"unicode"
)

type Host interface {
	Title(c *ui.Context, title, note string)           // UI thread.
	Relative(ms int64) string                          // UI thread.
	FieldError(c *ui.Context, message string)          // UI thread.
	Complete(id int64, note string, done func(string)) // UI thread, works in the background and calls done on UI.
}

type Page struct {
	host              Host
	todoOpen          map[int64]bool
	todoClosing       int64
	todoNote, todoErr string
	todoBusy          bool
}

func New(host Host) *Page { return &Page{host: host, todoOpen: map[int64]bool{}} }

// Left retains expanded rows and unfinished notes for the next visit.
func (p *Page) Left() {}

// todoGroup is where an item came from: the origin's first word (the Mac or
// tool it was noted from), or Other.
func todoGroup(origin string) string {
	word, _, _ := strings.Cut(strings.TrimSpace(origin), " ")
	if word == "" || unicode.IsDigit([]rune(word)[0]) {
		return "Other"
	}
	return word
}

// todoGroups are the groups in name order, Other last; open items first in each.
func todoGroups(items []heyaapi.Todo) ([]string, map[string][]heyaapi.Todo) {
	byGroup := map[string][]heyaapi.Todo{}
	for _, item := range items {
		key := todoGroup(item.Origin)
		byGroup[key] = append(byGroup[key], item)
	}
	names := make([]string, 0, len(byGroup))
	for name, list := range byGroup {
		names = append(names, name)
		sort.SliceStable(list, func(i, j int) bool { return list[i].ClosedAt == 0 && list[j].ClosedAt != 0 })
	}
	sort.Slice(names, func(i, j int) bool {
		if (names[i] == "Other") != (names[j] == "Other") {
			return names[j] == "Other"
		}
		return names[i] < names[j]
	})
	return names, byGroup
}

func firstLine(text string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(text), "\n")
	return line
}

func (a *Page) View(c *ui.Context, r appstate.ReviewView, pageSide float32) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Fill().Padding(16, pageSide, 24, pageSide).Gap(14).Children(func() {
		a.host.Title(c, locales.ReviewTodos(), locales.ReviewTodoCounts(r.OpenTodos()))
		if r.TodosErr != "" {
			kit.ErrorRow(c, r.TodosErr)
		}
		ui.Scroll(c).Grow(1).FillWidth().Children(func() {
			ui.Column(c).Gap(6).FillWidth().Children(func() {
				if len(r.Todos) == 0 {
					ui.Text(c, locales.ReviewNothing()).FontSize(kit.FontBody).TextColor(p.Ink2)
				}
				names, groups := todoGroups(r.Todos)
				for _, name := range names {
					ui.Text(c, todoGroupLabel(name)).FontSize(kit.FontBody).Bold().TextColor(p.Ink2).Padding(10, 4, 4, 4)
					kit.NavGroup(c, func() {
						for i, item := range groups[name] {
							if i > 0 {
								kit.NavRule(c)
							}
							a.Row(c, item)
						}
					})
				}
			})
		})
	})
}

func (a *Page) Row(c *ui.Context, item heyaapi.Todo) {
	p := kit.Colors(c.Theme().Dark)
	closed := item.ClosedAt != 0
	ink := p.Ink
	if closed {
		ink = p.Ink3
	}
	row := ui.ButtonBase(c).FillWidth().Padding(10, 12)
	if row.Hovered() {
		row.Background(p.Card2)
	}
	row.Children(func() {
		ui.Row(c).Gap(8).AlignItems(ui.Baseline).Grow(1).Children(func() {
			line := item.Title
			if detail := firstLine(item.Detail); detail != "" {
				line += locales.CommonLabelSeparator() + detail
			}
			ui.Text(c, line).FontSize(kit.FontBody).TextColor(ink).SingleLine().Grow(1)
			if closed {
				ui.Text(c, locales.ReviewDoneAt(a.host.Relative(item.ClosedAt))).FontSize(kit.FontBody).TextColor(p.Ink3)
			} else {
				ui.Text(c, a.host.Relative(item.CreatedAt)).FontSize(kit.FontBody).TextColor(p.Ink3)
			}
		})
	})
	if row.Clicked() {
		a.todoOpen[item.ID] = !a.todoOpen[item.ID]
	}
	if !a.todoOpen[item.ID] && a.todoClosing != item.ID {
		return
	}
	ui.Column(c).Gap(8).Padding(0, 12, 12, 12).FillWidth().Children(func() {
		ui.Text(c, item.Detail).FontSize(kit.FontBody).TextColor(ink).Selectable().LineHeight(1.4).Pretty()
		if item.Origin != "" {
			ui.Text(c, locales.ReviewFrom(item.Origin)).FontSize(kit.FontCaption).TextColor(p.Ink3).Selectable()
		}
		if closed {
			ui.Text(c, locales.ReviewClosed(item.CloseNote)).FontSize(kit.FontBody).TextColor(p.Ink2).Selectable()
			return
		}
		if a.todoClosing != item.ID {
			if kit.OutlineButton(c, locales.ReviewDone()).Clicked() {
				a.todoClosing, a.todoNote, a.todoErr = item.ID, locales.ReviewDefaultNote(), ""
			}
			return
		}
		ui.Text(c, locales.ReviewHowDone()).FontSize(kit.FontBody).TextColor(p.Ink2)
		field := kit.FieldInput(c, &a.todoNote, locales.ReviewDefaultNote()).FillWidth()
		field.OnSubmit(func() { a.closeTodo(item.ID) })
		if a.todoErr != "" {
			a.host.FieldError(c, a.todoErr) // the to-do's own form
		}
		ui.Row(c).Gap(8).Children(func() {
			if kit.PrimaryButton(c, locales.ReviewMarkDone()).Disabled(a.todoBusy || strings.TrimSpace(a.todoNote) == "").Clicked() {
				a.closeTodo(item.ID)
			}
			if kit.OutlineButton(c, locales.ReviewCancel()).Disabled(a.todoBusy).Clicked() {
				a.todoClosing, a.todoErr = 0, ""
			}
		})
	})
}

func (a *Page) closeTodo(id int64) {
	note := strings.TrimSpace(a.todoNote)
	if a.todoBusy || note == "" {
		return
	}
	a.todoBusy = true
	a.host.Complete(id, note, func(failure string) {
		a.todoBusy = false
		a.todoErr = failure
		if failure == "" {
			a.todoClosing = 0
			a.todoOpen[id] = false
		}
	})
}

func todoGroupLabel(code string) string {
	if code == "Other" {
		return locales.ReviewOther()
	}
	return code
}
