package research

import (
	"context"
	"heya/apps/desktop/locales"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// The Research page (docs/design.md「Heya 的 Research 页」): the reports heya
// writes with research-use, under Projects in the Review group (// 2026-10-31「底下再加一个 research 吧，这个平时用的多，支持增删改查」). Find
// narrows the list as you type; New research has a task research one
// question; a report opens to read, Edit changes its title, question and
// body, Publish puts a draft on the site (no tweet), Unpublish takes it off,
// Delete removes it (for the last three).

func researchStatus(report heyaapi.ResearchReport) string {
	if report.Status == "published" {
		return locales.ResearchPublished()
	}
	return locales.ResearchDraft()
}

// researchDate is when a report went up, or for a draft when it was begun.
func researchDate(report heyaapi.ResearchReport) string {
	if report.Status == "published" && report.Published != "" {
		return report.Published
	}
	return report.Created
}

// researchMatches are the reports whose title, question or slug holds every
// word of query, in list order.
func researchMatches(reports []heyaapi.ResearchReport, query string) []heyaapi.ResearchReport {
	words := strings.Fields(strings.ToLower(query))
	if len(words) == 0 {
		return reports
	}
	var shown []heyaapi.ResearchReport
	for _, report := range reports {
		text := strings.ToLower(report.Title + "\n" + report.Question + "\n" + report.Slug)
		match := true
		for _, word := range words {
			match = match && strings.Contains(text, word)
		}
		if match {
			shown = append(shown, report)
		}
	}
	return shown
}

func researchSubtitle(reports []heyaapi.ResearchReport, query string, shown int) string {
	if strings.TrimSpace(query) != "" {
		return locales.ResearchMatches(len(reports), shown, strings.TrimSpace(query))
	}

	published := 0
	for _, report := range reports {
		if report.Status == "published" {
			published++
		}
	}
	return locales.ResearchCounts(len(reports), published)
}

func (a *Page) View(c *ui.Context, r appstate.ReviewView, tasks []heyaapi.Task, pageSide float32) {
	if a.researchOpen != "" {
		a.researchDetail(c, pageSide)
		return
	}
	a.WatchTask(tasks)
	p := kit.Colors(c.Theme().Dark)
	shown := researchMatches(r.Research, a.researchQuery)
	ui.Column(c).Fill().Padding(16, pageSide, 24, pageSide).Gap(14).Children(func() {
		a.host.TabNote(c, researchSubtitle(r.Research, a.researchQuery, len(shown))) // the tab says 调研
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			kit.FieldInput(c, &a.researchQuery, locales.ResearchFind()).Grow(1)
			if kit.OutlineButton(c, locales.ResearchNew()).Disabled(a.researchNew).Clicked() {
				a.researchNew, a.researchErr = true, ""
			}
		})
		if a.researchNew {
			a.researchNewForm(c)
		}
		if r.ResearchErr != "" {
			kit.ErrorRow(c, r.ResearchErr)
		}
		if a.researchErr != "" {
			kit.ErrorRow(c, a.researchErr)
		}
		if a.researchNote != "" {
			ui.Text(c, a.host.DisplayText(a.researchNote)).FontSize(kit.FontBody).TextColor(p.Ink2)
		}
		if a.researchTask != 0 {
			ui.Text(c, locales.ResearchTask(int(a.researchTask))).FontSize(kit.FontBody).TextColor(p.Ink2)
		}
		ui.Scroll(c).Grow(1).FillWidth().Children(func() {
			kit.NavGroup(c, func() {
				if r.ResearchReady && len(shown) == 0 {
					empty := locales.ResearchEmpty()
					if len(r.Research) > 0 {
						empty = locales.ResearchNoMatches()
					}
					ui.Text(c, empty).FontSize(kit.FontBody).TextColor(p.Ink2).Padding(10, 12)
				}
				for i, report := range shown {
					if i > 0 {
						kit.NavRule(c)
					}
					a.researchRow(c, report)
				}
			})
		})
	})
}

func (a *Page) researchRow(c *ui.Context, report heyaapi.ResearchReport) {
	p := kit.Colors(c.Theme().Dark)
	row := ui.ButtonBase(c).FillWidth().Padding(10, 12)
	if row.Hovered() {
		row.Background(p.Card2)
	}
	row.Children(func() {
		ui.Column(c).Gap(3).Grow(1).Children(func() {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				ui.Text(c, report.Title).FontSize(kit.FontBody).TextColor(p.Ink).SingleLine().Grow(1)
				kit.TagText(c, researchStatus(report), p.Ink2, ui.Color{}, p.Line)
				ui.Text(c, researchDate(report)).FontSize(kit.FontBody).TextColor(p.Ink3)
			})
			ui.Text(c, firstLine(report.Question)).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine()
		})
	})
	if row.Clicked() {
		a.openResearch(report)
	}
}

// researchNewForm is New research: one question, and heya does the rest.
func (a *Page) researchNewForm(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Gap(8).FillWidth().Padding(12).Radius(kit.RadiusBox).Background(p.Card).Border(1, p.Line).Children(func() {
		ui.Text(c, locales.ResearchQuestion()).FontSize(kit.FontBody).TextColor(p.Ink2)
		kit.FieldArea(c, &a.researchQuestion, locales.ResearchQuestionHint(), 2, 8).FillWidth().AutoFocus()
		ui.Text(c, locales.ResearchCostNote()).
			FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			if kit.PrimaryButton(c, locales.ResearchStart()).Disabled(a.researchBusy != "" || strings.TrimSpace(a.researchQuestion) == "").Clicked() {
				a.startResearch()
			}
			if kit.OutlineButton(c, locales.ResearchCancel()).Disabled(a.researchBusy != "").Clicked() {
				a.researchNew = false
			}
			if a.researchBusy != "" {
				a.host.Spinner(c)
				ui.Text(c, a.host.DisplayText(a.researchBusy)).FontSize(kit.FontBody).TextColor(p.Ink2)
			}
		})
	})
}

func (a *Page) startResearch() {
	question := strings.TrimSpace(a.researchQuestion)
	if a.researchBusy != "" || question == "" {
		return
	}
	a.researchBusy, a.researchErr = a.host.DeferredText("researchStarting", nil), ""
	ctx := a.host.Context()
	a.host.Run(func() {
		id, failure := a.host.StartResearch(ctx, question)
		a.host.Update(func() {
			a.researchBusy, a.researchErr = "", failure
			if id != 0 {
				a.researchTask, a.researchNew, a.researchQuestion = id, false, ""
			}
		})
	})
}

// WatchTask reads the list again once the researching task reports
// (or has ended without a word), and then stops watching.
func (a *Page) WatchTask(tasks []heyaapi.Task) {
	for _, task := range tasks {
		if a.researchTask != 0 && task.ID == a.researchTask && (task.ReportedAt != 0 || task.Status == "closed" || task.Status == "stopped") {
			a.researchTask = 0
			ctx := a.host.Context()
			a.host.Run(func() { a.host.RefreshResearch(ctx) })
			return
		}
	}
}

// openResearch shows a report: what the list has at once, its body once read.
func (a *Page) openResearch(report heyaapi.ResearchReport) {
	a.researchOpen, a.researchShown, a.researchEditing = report.Slug, report, false
	a.researchLoading, a.researchErr, a.researchNote = true, "", ""
	slug := report.Slug
	ctx := a.host.Context()
	a.host.Run(func() {
		full, failure := a.host.ResearchReport(ctx, slug)
		a.host.Update(func() {
			if a.researchOpen != slug {
				return
			}
			a.researchLoading, a.researchErr = false, failure
			if failure == "" && full.Slug == slug {
				a.researchShown = full
			}
		})
	})
}

// researchMeta is the line under a report's title: its state, dates and slug.
func researchMeta(report heyaapi.ResearchReport) string {
	parts := []string{researchStatus(report)}
	if report.Status == "published" && report.Published != "" {
		parts[0] += " " + report.Published
	}
	if report.Created != "" {
		parts = append(parts, locales.ResearchBegun(report.Created))
	}
	return strings.Join(append(parts, report.Slug), " · ")
}

// researchDetail is one report: read, or its three fields open to edit.
func (a *Page) researchDetail(c *ui.Context, pageSide float32) {
	p := kit.Colors(c.Theme().Dark)
	shown := a.researchShown
	ui.Column(c).Fill().Padding(16, pageSide, 24, pageSide).Gap(12).Children(func() {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			if kit.IconButton(c, kit.IconBack, locales.ResearchBack()).Clicked() {
				a.closeResearch()
			}
			a.host.Title(c, shown.Title, researchMeta(shown))
		})
		if a.researchEditing {
			a.researchEditor(c)
			return
		}
		ui.Text(c, shown.Question).FontSize(kit.FontBody).TextColor(p.Ink2).Selectable().LineHeight(1.4).Pretty()
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			if shown.URL != "" && kit.OutlineButton(c, locales.ResearchOpenSite()).Clicked() {
				c.OpenURL(shown.URL)
			}
			if kit.OutlineButton(c, locales.ResearchEdit()).Disabled(a.researchBusy != "" || a.researchLoading || a.researchErr != "" && shown.Body == "").Clicked() {
				a.researchDraft, a.researchEditing, a.researchFromTop, a.researchErr, a.researchNote = shown, true, true, "", ""
			}
			if shown.Status == "published" {
				if kit.OutlineButton(c, locales.ResearchUnpublish()).Disabled(a.researchBusy != "" || a.researchLoading).Clicked() {
					a.unpublishResearch()
				}
			} else if kit.OutlineButton(c, locales.ResearchPublish()).Disabled(a.researchBusy != "" || a.researchLoading).Clicked() {
				a.publishResearch()
			}
			a.researchBusyLine(c)
			ui.Spacer(c)
			if kit.OutlineButton(c, locales.ResearchDelete()).TextColor(kit.Colors(c.Theme().Dark).Danger).Disabled(a.researchBusy != "").Clicked() { // red, as every 删除
				a.deleteResearch()
			}
		})
		a.researchNotes(c)
		if a.researchLoading {
			a.host.Skeleton(c, kit.SkeletonDoc, locales.ResearchLoading())
			return
		}
		ui.Scroll(c).Grow(1).FillWidth().Children(func() {
			ui.Column(c).FillWidth().Padding(4, 0, 16, 0).Children(func() {
				a.host.Markdown(c, shown.Body, false)
			})
		})
	})
}

func (a *Page) researchBusyLine(c *ui.Context) {
	// Not while its question is up: nothing runs until that is answered.
	if a.researchBusy == "" || a.host.Confirming() {
		return
	}
	ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
		a.host.Spinner(c)
		ui.Text(c, a.host.DisplayText(a.researchBusy)).FontSize(kit.FontBody).TextColor(kit.Colors(c.Theme().Dark).Ink2)
	})
}

func (a *Page) researchNotes(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	if a.researchErr != "" {
		kit.ErrorRow(c, a.researchErr)
	}
	if a.researchNote != "" {
		ui.Text(c, a.host.DisplayText(a.researchNote)).FontSize(kit.FontBody).TextColor(p.Ink2)
	}
}

// researchEditor edits a report's title, question and Markdown body; Save
// replaces all three, and a published report goes back up on the site.
func (a *Page) researchEditor(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	draft := &a.researchDraft
	published := draft.Status == "published"
	// mygo puts a new field's caret after its text and scrolls there, which
	// opens a long report at its sources: the body field opens empty for a
	// frame, and its caret stays at the start when the text comes.
	body := &draft.Body
	if a.researchFromTop {
		a.researchFromTop = false
		body = new(string)
		c.AnimationFrame()
	}
	ui.Scroll(c).Grow(1).FillWidth().Children(func() {
		ui.Column(c).Gap(10).FillWidth().Children(func() {
			a.host.Field(c, locales.ResearchReportTitle(), func() { kit.FieldInput(c, &draft.Title, locales.ResearchReportTitle()).FillWidth() })
			a.host.Field(c, locales.ResearchQuestionLabel(), func() { kit.FieldInput(c, &draft.Question, locales.ResearchAnswerHint()).FillWidth() })
			a.host.Field(c, locales.ResearchBody(), func() { kit.FieldArea(c, body, locales.ResearchBodyHint(), 12, 36).FillWidth() })
		})
	})
	if published {
		ui.Text(c, locales.ResearchPublishedNote()).FontSize(kit.FontBody).TextColor(p.Ink2)
	}
	a.researchNotes(c)
	ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
		label := locales.ResearchSave()
		if published {
			label = locales.ResearchSaveSite()
		}
		if kit.PrimaryButton(c, label).Disabled(a.researchBusy != "" || strings.TrimSpace(draft.Title) == "" || strings.TrimSpace(draft.Question) == "").Clicked() {
			a.saveResearch()
		}
		if kit.OutlineButton(c, locales.ResearchCancel()).Disabled(a.researchBusy != "").Clicked() {
			a.researchEditing, a.researchErr = false, ""
		}
		a.researchBusyLine(c)
	})
}

func (a *Page) saveResearch() {
	if a.researchBusy != "" {
		return
	}
	draft := a.researchDraft
	a.researchBusy, a.researchErr, a.researchNote = a.host.DeferredText("researchSaving", nil), "", ""
	if draft.Status == "published" {
		a.researchBusy = a.host.DeferredText("researchSavingSite", nil)
	}
	ctx := a.host.Context()
	a.host.Run(func() {
		saved, failure := a.host.SaveResearch(ctx, draft.Slug, draft.Title, draft.Question, draft.Body)
		a.host.Update(func() {
			a.researchBusy, a.researchErr = "", failure
			if saved.Report.Slug == "" || a.researchOpen != draft.Slug {
				return
			}
			a.researchShown, a.researchEditing = saved.Report, false
			switch {
			case !saved.Changed:
				a.researchNote = a.host.DeferredText("researchUnchanged", nil)
			case saved.Deployed:
				a.researchNote = a.host.DeferredText("researchSavedSite", nil)
			default:
				a.researchNote = a.host.DeferredText("researchSaved", nil)
			}
		})
	})
}

// researchConfirm asks first (App.ask, which tests replace); on yes, work
// runs off the main thread with busy showing, and what it returns is applied
// on the main thread after.
func (a *Page) researchConfirm(danger bool, title, message, detail, yes, busy string, work func(ctx context.Context) func()) {
	if a.researchBusy != "" {
		return
	}
	a.researchBusy, a.researchErr, a.researchNote = busy, "", ""
	ctx := a.host.Context()
	a.host.Run(func() {
		var apply func()
		ask := a.host.Ask
		if danger {
			ask = a.host.AskDanger
		}
		if ask(title, message, detail, yes) {
			apply = work(ctx)
		}
		a.host.Update(func() {
			a.researchBusy = ""
			if apply != nil {
				apply()
			}
		})
	})
}

// deleteResearch asks first: the report goes with its notes, and a published
// one comes off the site.
func (a *Page) deleteResearch() {
	report := a.researchShown
	busy, detail := a.host.DeferredText("researchDeleting", nil), locales.ResearchDeleteDraftDetail()
	if report.Status == "published" {
		busy = a.host.DeferredText("researchDeletingSite", nil)
		detail = locales.ResearchDeletePublishedDetail()
	}
	a.researchConfirm(true, locales.ResearchDeleteTitle(), locales.ResearchDeleteQuestion(report.Title), detail, locales.ResearchDeleteYes(), busy, func(ctx context.Context) func() {
		removed, failure := a.host.DeleteResearch(ctx, report.Slug)
		return func() {
			if removed.OK && a.researchOpen == report.Slug {
				a.closeResearch()
			}
			a.researchErr = failure
			if removed.OK {
				done := a.host.DeferredText("researchDeleted", nil)
				if removed.Deployed {
					done = a.host.DeferredText("researchDeletedSite", nil)
				}
				a.researchNote = a.TakedownNote(done, removed)
			}
		}
	})
}

// publishResearch asks first, then puts the draft up on the site. No tweet:
// that is still drafted in a session and approved on its own card.
func (a *Page) publishResearch() {
	report := a.researchShown
	a.researchConfirm(false, locales.ResearchPublishTitle(), locales.ResearchPublishQuestion(report.Title),
		locales.ResearchPublishDetail(), locales.ResearchPublishYes(),
		a.host.DeferredText("researchPublishing", nil), func(ctx context.Context) func() {
			published, failure := a.host.PublishResearch(ctx, report.Slug)
			return func() {
				a.researchErr = failure
				if !published.OK {
					return
				}
				a.researchListed(report.Slug)
				a.researchNote = a.host.DeferredText("researchPublishedSite", nil)
				if !published.Live {
					a.researchNote = a.host.DeferredText("researchPublishedSlow", nil)
				}
			}
		})
}

// unpublishResearch asks first, then takes the report off the site, keeping
// it as a draft, and says what the site still shows of it.
func (a *Page) unpublishResearch() {
	report := a.researchShown
	a.researchConfirm(false, locales.ResearchUnpublishTitle(), locales.ResearchUnpublishQuestion(report.Title),
		locales.ResearchUnpublishDetail(), locales.ResearchUnpublishYes(),
		a.host.DeferredText("researchUnpublishing", nil), func(ctx context.Context) func() {
			removed, failure := a.host.UnpublishResearch(ctx, report.Slug)
			return func() {
				a.researchErr = failure
				if !removed.OK {
					return
				}
				a.researchListed(report.Slug)
				a.researchNote = a.TakedownNote(a.host.DeferredText("researchUnpublished", nil), removed)
			}
		})
}

// researchListed takes the open report's state, dates and address from the
// list as read again, keeping its body.
func (a *Page) researchListed(slug string) {
	if a.researchOpen != slug {
		return
	}
	for _, report := range a.host.Reports() {
		if report.Slug == slug {
			report.Body = a.researchShown.Body
			a.researchShown = report
		}
	}
}

// researchTakedownNote says what an unpublish or a delete left on the site,
// as heya's check after the deploy found it.
func (a *Page) TakedownNote(done string, removed heyaapi.ResearchTakedown) string {
	if !removed.Deployed {
		return done
	}
	switch removed.Site {
	case "still-up":
		return a.host.DeferredText("researchStillUp", map[string]any{"done": done})
	case "cached":
		until := a.host.DeferredText("researchWeek", nil)
		if at, err := time.Parse(time.RFC3339, removed.Expires); err == nil {
			until = a.host.DeferredText("researchUntil", map[string]any{"time": kit.StampOf(at.Local(), "2006-01-02 15:04")})
		}
		return a.host.DeferredText("researchCached", map[string]any{"done": done, "until": until})
	case "unknown":
		return a.host.DeferredText("researchUnknownCache", map[string]any{"done": done})
	}
	return done
}

// closeResearch goes back to the list, leaving edits not saved behind.
func (a *Page) closeResearch() {
	a.researchOpen, a.researchEditing, a.researchLoading = "", false, false
	a.researchShown, a.researchDraft = heyaapi.ResearchReport{}, heyaapi.ResearchReport{}
	a.researchErr, a.researchNote = "", ""
}
