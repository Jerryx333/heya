package outputs

import (
	"fmt"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
	"strings"
)

type Host interface {
	FileStatus() (fetching, failure string)    // UI thread.
	DisplayText(string) string                 // UI thread.
	Relative(int64) string                     // UI thread.
	SizeText(int64) string                     // UI thread.
	OpenTask(int64)                            // UI thread.
	IsLocal(heyaapi.Output) bool                // UI thread.
	FileIcon(*ui.Context, *ui.SVG)             // UI thread.
	Preview(heyaapi.Output)                     // UI thread, may fetch in the background.
	OpenFile(heyaapi.Output)                    // UI thread, may fetch in the background.
	Reveal(heyaapi.Output)                      // UI thread, may fetch in the background.
	MenuOpen(string) *bool                     // UI thread.
	MenuAction(*ui.Context, string, bool) bool // UI thread.
}

type Page struct {
	host  Host
	task  int64
	query string
}

func New(host Host) *Page             { return &Page{host: host} }
func (p *Page) FilterTask(task int64) { p.task = task }
func (p *Page) TaskFilter() int64     { return p.task }
func (p *Page) SetQuery(query string) { p.query = query }
func (p *Page) Filter(c *ui.Context) {
	kit.FieldInput(c, &p.query, locales.OutputsFilter()).Width(240).Label(locales.OutputsFilter())
}

// Left retains the filter when another page opens.
func (p *Page) Left() {}

// outputsShown is the list the page shows: one task's or all.
func outputsShown(list []heyaapi.Output, task int64) []heyaapi.Output {
	if task == 0 {
		return list
	}
	var shown []heyaapi.Output
	for _, output := range list {
		if output.Task == task {
			shown = append(shown, output)
		}
	}
	return shown
}

// outputLine is what the row says under the name: when, how big, then the
// task, whose title may be long enough to be cut.
func (a *Page) Line(output heyaapi.Output) string {
	var parts []string
	if at := a.host.Relative(output.At); at != "" {
		parts = append(parts, at)
	}
	switch {
	case output.Missing && output.Reason == "unsupported":
		parts = append(parts, locales.OutputsUnsupported(output.Elsewhere))
	case output.Missing && output.Reason == "too-large":
		parts = append(parts, locales.OutputsTooLarge(output.Elsewhere))
	case output.Missing:
		parts = append(parts, locales.OutputsMissing())
	case output.Folder:
		parts = append(parts, locales.OutputsFolder())
	case output.Size != nil:
		parts = append(parts, a.host.SizeText(*output.Size))
	}
	parts = append(parts, fmt.Sprintf("#%d %s", output.Task, output.Title))
	return strings.Join(parts, " · ")
}

// outputsPane is 要事 · 成果's 文件 ( 第 4 批, 统一规范版「要事 · 成果」): a
// table of the files tasks made, newest first, each row the file and the task
// it came from, when, how big, 打开 and a ⋯ with the rest; a click previews
// it, a drag takes it out. The filter is in the tabs' row. A narrow pane
// folds when and how big under the name.
func (a *Page) View(c *ui.Context, r appstate.ReviewView, pane, pageSide float32) {
	p := kit.Colors(c.Theme().Dark)
	fetching, failure := a.host.FileStatus()
	shown := outputsFiltered(outputsShown(r.Outputs, a.task), a.query)
	wide := pane >= outputsWideMin
	ui.Column(c).Fill().Padding(16, pageSide, 24, pageSide).Gap(12).Children(func() {
		if a.task != 0 {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				title := locales.OutputsTask(int(a.task))
				if len(shown) > 0 {
					title += " " + shown[0].Title
				}
				ui.Text(c, title).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine().Shrink(1)
				if kit.AccentTextButton(c, locales.OutputsShowAll()).Clicked() {
					a.task = 0
				}
				if kit.AccentTextButton(c, locales.OutputsOpenTask()).Clicked() {
					a.host.OpenTask(a.task)
				}
			})
		}
		if r.OutputsErr != "" {
			kit.ErrorRow(c, r.OutputsErr)
		}
		if fetching != "" {
			ui.Text(c, locales.OutputsGetting(fetching)).FontSize(kit.FontBody).TextColor(p.Ink2)
		}
		if failure != "" {
			kit.ErrorRow(c, a.host.DisplayText(failure))
		}
		ui.Scroll(c).Grow(1).FillWidth().Children(func() {
			kit.NavGroup(c, func() {
				switch {
				case r.OutputsReady && len(r.Outputs) == 0:
					ui.Text(c, locales.OutputsEmpty()).FontSize(kit.FontBody).TextColor(p.Ink2).Padding(10, 12)
					return
				case r.OutputsReady && len(shown) == 0 && strings.TrimSpace(a.query) == "":
					// Only one task's, and it has none (复核).
					ui.Text(c, locales.OutputsTaskEmpty(int(a.task))).FontSize(kit.FontBody).TextColor(p.Ink2).Padding(10, 12)
					return
				case r.OutputsReady && len(shown) == 0:
					ui.Text(c, locales.OutputsNoMatch(strings.TrimSpace(a.query))).FontSize(kit.FontBody).TextColor(p.Ink2).Padding(10, 12)
					return
				}
				if wide && len(shown) > 0 {
					outputsHead(c)
				}
				for i, output := range shown {
					if i > 0 || wide {
						kit.NavRule(c)
					}
					a.outputRow(c, output, wide)
				}
			})
		})
	})
}

// outputsWideMin is the pane's width from which the table has its 时间 and 大小 columns.
const outputsWideMin = 640

// The table's columns after the file: when, how big, then its buttons.
const (
	outputsTimeW = 108
	outputsSizeW = 96
	outputsActW  = 92
)

// outputsHead is the table's head: what each column is.
func outputsHead(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).FillWidth().Padding(8, 30, 8, 54).Background(p.Card2).AlignItems(ui.Center).Children(func() {
		ui.Text(c, locales.OutputsColFile()).FontSize(kit.FontCaption).TextColor(p.Ink3).Grow(1).SingleLine()
		// The rows keep 12 between time and size (their Gap): so does the head ( 细节普查).
		ui.Text(c, locales.OutputsColTime()).FontSize(kit.FontCaption).TextColor(p.Ink3).Width(outputsTimeW).SingleLine().Margin(0, 12, 0, 0)
		ui.Text(c, locales.OutputsColSize()).FontSize(kit.FontCaption).TextColor(p.Ink3).Width(outputsSizeW).SingleLine()
		ui.Box(c).Width(outputsActW)
	})
}

// outputsFiltered keeps the files whose name, task title or number has every word of query.
func outputsFiltered(list []heyaapi.Output, query string) []heyaapi.Output {
	words := strings.Fields(strings.ToLower(query))
	if len(words) == 0 {
		return list
	}
	var shown []heyaapi.Output
	for _, output := range list {
		hay := strings.ToLower(fmt.Sprintf("%s %s #%d", output.Name, output.Title, output.Task))
		all := true
		for _, word := range words {
			if !strings.Contains(hay, word) {
				all = false
				break
			}
		}
		if all {
			shown = append(shown, output)
		}
	}
	return shown
}

// outputSizeText is the 大小 column: the size, 文件夹, or why the file is not there.
func (a *Page) outputSizeText(output heyaapi.Output) string {
	switch {
	case output.Missing && output.Reason == "unsupported":
		return locales.OutputsUnsupported(output.Elsewhere)
	case output.Missing && output.Reason == "too-large":
		return locales.OutputsTooLarge(output.Elsewhere)
	case output.Missing:
		return locales.OutputsMissing()
	case output.Folder:
		return locales.OutputsFolder()
	case output.Size != nil:
		return a.host.SizeText(*output.Size)
	}
	return ""
}

func (a *Page) outputRow(c *ui.Context, output heyaapi.Output, wide bool) {
	p := kit.Colors(c.Theme().Dark)
	ink, faint := p.Ink, p.Ink3
	if output.Missing {
		ink = p.Ink3
	}
	ui.Row(c).Gap(8).AlignItems(ui.Center).FillWidth().Padding(0, 10, 0, 0).Children(func() {
		// The file itself: a click previews it, a drag takes it out.
		item := ui.ButtonBase(c).Grow(1).Shrink(1).Padding(9, 12).Label(locales.OutputsPreview(output.Name)).Disabled(output.Missing)
		if !output.Missing {
			if data, err := transfer.FileData(output.Path); a.host.IsLocal(output) && err == nil {
				item.DragData(data)
			}
			if item.Hovered() {
				item.Background(p.Hover)
			}
		}
		item.Children(func() {
			ui.Row(c).Gap(12).AlignItems(ui.Center).Grow(1).Children(func() {
				icon := kit.IconBook
				if output.Folder {
					icon = kit.IconFolder
				}
				a.host.FileIcon(c, icon)
				ui.Column(c).Gap(3).Grow(1).Shrink(1).Children(func() {
					ui.Text(c, output.Name).FontSize(kit.FontBody).TextColor(ink).SingleLine()
					sub := fmt.Sprintf("#%d %s", output.Task, output.Title)
					if output.Missing {
						// Why it is not here can be long (在 <电脑> 上，文件太大没带回): the line has room.
						sub = a.outputSizeText(output) + " · " + sub
					}
					if !wide {
						sub = a.Line(output)
					}
					ui.Text(c, sub).FontSize(kit.FontCaption).TextColor(faint).SingleLine()
				})
				if wide {
					ui.Text(c, a.host.Relative(output.At)).FontSize(kit.FontBody).TextColor(p.Ink2).Width(outputsTimeW).SingleLine()
					size := a.outputSizeText(output)
					if output.Missing {
						size = "—" // said under the name
					}
					ui.Text(c, size).FontSize(kit.FontBody).TextColor(p.Ink2).Width(outputsSizeW).SingleLine()
				}
			})
		})
		if item.Clicked() {
			a.host.Preview(output)
		}
		ui.Row(c).Gap(4).AlignItems(ui.Center).Justify(ui.End).Width(outputsActW).Shrink(0).Children(func() {
			if !output.Missing && kit.OutlineButton(c, locales.OutputsOpen()).Label(locales.OutputsOpenFile(output.Name)).Clicked() {
				a.host.OpenFile(output)
			}
			a.outputMenu(c, output)
		})
	})
}

// outputMenu is a file's ⋯: preview, show in Finder, its task, only its task's files.
func (a *Page) outputMenu(c *ui.Context, output heyaapi.Output) {
	p := kit.Colors(c.Theme().Dark)
	open := a.host.MenuOpen(fmt.Sprintf("output:%d:%s", output.Task, output.Path))
	label := locales.OutputsMore(output.Name)
	chip := kit.InsetRing(ui.ButtonBase(c).Label(label).Tooltip(label).Size(26, 26).Radius(kit.RadiusControl), 2)
	if *open || chip.Hovered() {
		chip.Background(p.Hover)
	}
	chip.Children(func() { ui.Text(c, "⋯").FontSize(kit.FontBody).TextColor(p.Ink2).Margin(ui.Auto) })
	if chip.Clicked() {
		*open = !*open
	}
	kit.ChipMenu(c, chip, open, func() {
		act := func(text string, off bool, run func()) {
			if a.host.MenuAction(c, text, off) {
				*open = false
				run()
			}
		}
		act(locales.OutputsPreviewItem(), output.Missing, func() { a.host.Preview(output) })
		act(locales.OutputsFinder(), output.Missing, func() {
			a.host.Reveal(output)
		})
		act(locales.OutputsOpenTask(), false, func() { a.host.OpenTask(output.Task) })
		if a.task != output.Task {
			act(locales.OutputsOnlyTask(int(output.Task)), false, func() { a.task = output.Task })
		}
	})
}
