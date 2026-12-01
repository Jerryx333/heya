package projects

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
	"strings"
)

func (a *Page) View(c *ui.Context, r appstate.ReviewView, tasks []heyaapi.Task, pageSide float32) {
	if a.projectOpen != "" {
		a.projectDetail(c, pageSide)
		return
	}
	a.WatchTask(tasks)
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Fill().Padding(16, pageSide, 24, pageSide).Gap(14).Children(func() {
		note := locales.ReviewProjectCount(len(r.Projects))
		if r.ProjectsQuery != "" {
			note = locales.ReviewBestMatches(r.ProjectsQuery)
		}
		a.host.TabNote(c, note) // the tab says 项目
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			field := kit.FieldInput(c, &a.projectQuery, locales.ReviewFindProject()).Grow(1)
			field.OnSubmit(a.findProjects)
			if kit.OutlineButton(c, locales.ReviewFind()).Clicked() {
				a.findProjects()
			}
			if kit.OutlineButton(c, locales.ReviewAdd()).Disabled(a.projectBusy).Clicked() {
				a.addProject()
			}
		})
		if r.ProjectsErr != "" {
			kit.ErrorRow(c, r.ProjectsErr)
		}
		if a.projectErr != "" {
			kit.ErrorRow(c, a.projectErr)
		}
		if a.projectBusy {
			ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
				a.host.Spinner(c)
				ui.Text(c, locales.ReviewStarting()).FontSize(kit.FontBody).TextColor(p.Ink2)
			})
		}
		if a.projectTask != 0 {
			ui.Text(c, locales.ReviewProjectTask(int(a.projectTask))).FontSize(kit.FontBody).TextColor(p.Ink2)
		}
		ui.Scroll(c).Grow(1).FillWidth().Children(func() {
			kit.NavGroup(c, func() {
				if r.ProjectsReady && len(r.Projects) == 0 {
					ui.Text(c, locales.ReviewNoProjects()).FontSize(kit.FontBody).TextColor(p.Ink2).Padding(10, 12)
				}
				for i, project := range r.Projects {
					if i > 0 {
						kit.NavRule(c)
					}
					row := ui.ButtonBase(c).FillWidth().Padding(10, 12)
					if row.Hovered() {
						row.Background(p.Card2)
					}
					row.Children(func() {
						ui.Column(c).Gap(3).Grow(1).Children(func() {
							ui.Row(c).Gap(8).AlignItems(ui.Baseline).Children(func() {
								ui.Text(c, project.Name).FontSize(kit.FontBody).TextColor(p.Ink).SingleLine()
								ui.Text(c, project.Path).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine().Grow(1)
							})
							ui.Text(c, firstLine(project.Summary)).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine()
						})
					})
					if row.Clicked() {
						a.openProject(project)
					}
				}
			})
		})
	})
}

func (a *Page) findProjects() {
	query := strings.TrimSpace(a.projectQuery)
	ctx := a.host.Context()
	a.host.Run(func() { a.host.RefreshProjects(ctx, query) })
}

// addProject is one click: choose a folder and heya reads it and writes what
// it is and where its things live; nothing to type.
func (a *Page) addProject() {
	if a.projectBusy {
		return
	}
	a.projectBusy, a.projectErr = true, ""
	ctx := a.host.Context()
	a.host.Run(func() {
		path := a.host.ChooseFolder(locales.ReviewChooseFolder(), locales.ReviewAdd())
		if path == "" {
			a.host.Update(func() { a.projectBusy = false })
			return
		}
		id, failure := a.host.DescribeProject(ctx, path, "", false)
		a.host.Update(func() {
			a.projectBusy, a.projectErr = false, failure
			if id != 0 {
				a.projectTask = id
			}
		})
	})
}

// WatchTask reads the cards again once the describing task reports
// (or has ended without a word), and then stops watching.
func (a *Page) WatchTask(tasks []heyaapi.Task) {
	for _, task := range tasks {
		if a.projectTask != 0 && task.ID == a.projectTask && (task.ReportedAt != 0 || task.Status == "closed" || task.Status == "stopped") {
			a.projectTask = 0
			a.findProjects()
			return
		}
	}
}

func (a *Page) openProject(project heyaapi.Project) {
	a.projectOpen, a.projectErr = project.Path, ""
	a.projectDraft = project
}

// projectDetail edits one card's four fields; Save replaces it whole, and a
// changed path moves it.
func (a *Page) projectDetail(c *ui.Context, pageSide float32) {
	p := kit.Colors(c.Theme().Dark)
	draft := &a.projectDraft
	ui.Column(c).Fill().Padding(16, pageSide, 24, pageSide).Gap(12).Children(func() {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			if kit.IconButton(c, kit.IconBack, locales.ReviewBack()).Clicked() {
				a.projectOpen = ""
			}
			a.host.Title(c, a.projectOpen, "")
		})
		ui.Scroll(c).Grow(1).FillWidth().Children(func() {
			ui.Column(c).Gap(10).FillWidth().Children(func() {
				a.host.Field(c, locales.ReviewName(), func() { kit.FieldInput(c, &draft.Name, locales.ReviewName()).FillWidth() })
				a.host.Field(c, locales.ReviewPath(), func() { kit.FieldInput(c, &draft.Path, "~/code/…").FillWidth() })
				a.host.Field(c, locales.ReviewSummary(), func() { kit.FieldArea(c, &draft.Summary, locales.ReviewSummaryHint(), 2, 6).FillWidth() })
				a.host.Field(c, locales.ReviewResources(), func() { kit.FieldArea(c, &draft.Resources, locales.ReviewResourcesHint(), 3, 12).FillWidth() })
				if draft.UpdatedAt > 0 {
					ui.Text(c, locales.ReviewUpdated(a.host.Relative(draft.UpdatedAt))).FontSize(kit.FontCaption).TextColor(p.Ink3)
				}
			})
		})
		if a.projectErr != "" {
			a.host.Problem(c, a.projectErr, a.projectErr == locales.ReviewContentInvalid()) // what was typed: under it; a save that failed: a red row
		}
		ui.Row(c).Gap(8).Children(func() {
			if kit.PrimaryButton(c, locales.ReviewSave()).Disabled(a.projectBusy || strings.TrimSpace(draft.Name) == "" || strings.TrimSpace(draft.Path) == "" || strings.TrimSpace(draft.Summary) == "").Clicked() {
				a.saveProject()
			}
			if kit.OutlineButton(c, locales.ReviewRedescribe()).Disabled(a.projectBusy).Clicked() {
				a.redescribeProject()
			}
			ui.Spacer(c)
			if kit.OutlineButton(c, locales.ReviewDelete()).TextColor(kit.Colors(c.Theme().Dark).Danger).Disabled(a.projectBusy).Clicked() { // red, as every 删除
				a.deleteProject()
			}
		})
	})
}

func (a *Page) saveProject() {
	if a.projectBusy {
		return
	}
	a.projectBusy = true
	draft, old := a.projectDraft, a.projectOpen
	ctx := a.host.Context()
	a.host.Run(func() {
		saved, failure := a.host.SaveProject(ctx, draft, old)
		a.host.Update(func() {
			a.projectBusy = false
			a.projectErr = failure
			if saved.Path != "" {
				a.projectOpen, a.projectDraft = saved.Path, saved
			}
		})
	})
}

// redescribeProject has a task rewrite the card as saved (edits not saved
// are left behind), keeping what still holds; the list waits for its report.
func (a *Page) redescribeProject() {
	if a.projectBusy {
		return
	}
	path := a.projectOpen
	a.projectBusy, a.projectErr = true, ""
	ctx := a.host.Context()
	a.host.Run(func() {
		id, failure := a.host.DescribeProject(ctx, path, "", true)
		a.host.Update(func() {
			a.projectBusy, a.projectErr = false, failure
			if id != 0 {
				a.projectOpen, a.projectTask = "", id
			}
		})
	})
}

// deleteProject asks first: a removed card is gone.
func (a *Page) deleteProject() {
	if a.projectBusy {
		return
	}
	path := a.projectOpen
	a.projectBusy = true
	ctx := a.host.Context()
	a.host.Run(func() {
		failure := "cancelled"
		if a.host.ConfirmDelete(locales.ReviewDeleteTitle(), locales.ReviewDeleteQuestion(path), locales.ReviewDeleteDetail(), locales.ReviewDeleteYes()) {
			failure = a.host.DeleteProject(ctx, path)
		}
		a.host.Update(func() {
			a.projectBusy = false
			switch failure {
			case "":
				a.projectOpen, a.projectErr = "", ""
			case "cancelled":
			default:
				a.projectErr = failure
			}
		})
	})
}
func firstLine(text string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(text), "\n")
	return line
}
