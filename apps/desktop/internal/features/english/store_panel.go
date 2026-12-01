package english

import (
	"strings"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/features"
)

func (p *page) openStore() {
	p.storeOpen, p.storeRemove = true, ""
	p.m.LoadStore()
}

func (p *page) storePanel(c *ui.Context, col features.Colors) {
	m := p.m
	ui.Column(c).FillWidth().Padding(14, 16, 0, 16).AlignItems(ui.Center).Children(func() {
		ui.Row(c).FillWidth().MaxWidth(entryOneWidth).AlignItems(ui.Center).Children(func() {
			ui.Text(c, t().StoreTitle).FontSize(15).FontWeight(600).TextColor(col.InkStrong).Grow(1)
			if iconButton(c, col, "storeClose", iconClose, t().StoreClose).Clicked() {
				p.storeOpen, p.storeRemove = false, ""
			}
		})
	})
	ui.Scroll(c).Fill().Children(func() {
		ui.Column(c).FillWidth().AlignItems(ui.Center).Padding(16).Gap(10).Children(func() {
			if m.Store.Loading {
				ui.Spinner(c)
				note(c, col, t().PageLoading)
			}
			if m.Store.Unavailable {
				note(c, col, t().StoreUnavailable)
				if wide(c, col, "storeRetry", t().CardsRetry, false).Disabled(m.Store.Loading || m.Store.Busy != "").Clicked() {
					m.LoadStore()
				}
			} else if !m.Store.Loading && len(m.Store.Courses) == 0 {
				note(c, col, t().StoreNone)
			}
			if len(m.Store.Courses) > 0 {
				ui.Column(c).FillWidth().MaxWidth(entryOneWidth).Radius(features.BoxRadius).Background(col.Card).Border(1, col.Line).Clip().Children(func() {
					for i, course := range m.Store.Courses {
						if i > 0 {
							ui.Box(c).FillWidth().Height(1).Background(col.Line)
						}
						p.storeCourseRow(c.Key(course.ID), col, course)
					}
				})
			}
		})
	})
}

func (p *page) storeCourseRow(c *ui.Context, col features.Colors, course StoreCourse) {
	m := p.m
	disabled := m.Store.Busy != "" || m.Store.Loading || m.Store.NeedsCatalog
	ui.Column(c).FillWidth().Padding(8, 12).Gap(6).Children(func() {
		ui.Row(c).FillWidth().AlignItems(ui.Center).Gap(8).Children(func() {
			ui.Column(c).Grow(1).Basis(0).MinWidth(0).Gap(3).Children(func() {
				ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
					ui.Text(c, course.Title).FontSize(13.5).FontWeight(600).TextColor(col.InkStrong).SingleLine().Shrink(1).MinWidth(0)
					if course.Installed > 0 {
						label, ink, bg := t().StoreInstalled, col.Ink2, col.Card2
						if course.Update {
							label, ink, bg = t().StoreNew, col.Accent, col.Accent.Alpha(0.12)
						}
						ui.Text(c, label).FontSize(11.5).TextColor(ink).Padding(2, 5).Radius(5).Background(bg).SingleLine().Shrink(0)
					}
				})
				info := t().StoreInfo(course.Lessons, course.Sentences, course.Size)
				if course.Description != "" {
					info = strings.TrimRight(strings.TrimSpace(course.Description), "。.") + " · " + info
				}
				ui.Text(c, info).FontSize(12).TextColor(col.Ink2).Wrap()
			})
			switch {
			case m.Store.Busy == course.ID:
				ui.Spinner(c)
			case m.Store.FailedID == course.ID:
				if actionButton(c, col, "retry", t().CardsRetry, true, true, nil, "").Disabled(m.Store.Loading || m.Store.Busy != "").Clicked() {
					m.StoreChange(course.ID, m.Store.FailedAction)
				}
			case p.storeRemove != course.ID:
				p.storeCourseActions(c, col, course, disabled)
			}
		})
		switch {
		case m.Store.Busy == course.ID:
			note(c, col, t().StoreBusy)
		case m.Store.FailedID == course.ID:
			note(c, col, t().StoreFailed)
		case p.storeRemove == course.ID:
			note(c, col, t().StoreConfirm)
			ui.Row(c).Gap(8).Children(func() {
				if small(c, col, "confirm", t().StoreRemove).Disabled(disabled).Clicked() {
					p.storeRemove = ""
					m.StoreChange(course.ID, "remove")
				}
				if small(c, col, "cancel", t().StoreCancel).Clicked() {
					p.storeRemove = ""
				}
			})
		}
	})
}

func (p *page) storeCourseActions(c *ui.Context, col features.Colors, course StoreCourse, disabled bool) {
	if course.action() != "remove" {
		if actionButton(c, col, "action", course.label(), course.Installed == 0, true, nil, "").Disabled(disabled).Clicked() {
			p.m.StoreChange(course.ID, "install")
		}
	}
	if course.Installed > 0 {
		if menuChip(c, col, "more", t().StoreActions+" · "+course.Title, "⋯", false, disabled, "", "", []Pick{{ID: "remove", Name: t().StoreRemove}}) == "remove" {
			p.storeRemove = course.ID
		}
	}
}
