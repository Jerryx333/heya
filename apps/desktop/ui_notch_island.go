package main

import (
	"math"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

var (
	islandBlack  = ui.RGB(0, 0, 0)
	islandYellow = ui.RGB(251, 199, 88)
	islandInk    = ui.RGB(243, 236, 227)
	islandMuted  = ui.RGB(168, 157, 146)
	islandTrack  = ui.RGB(58, 49, 44)
	islandMotion = ui.Animation{Duration: 220 * time.Millisecond, Ease: ui.EaseOut}
)

func (a *App) notchIslandView(c *ui.Context) mygo.Rectangle {
	s := &a.taskIsland
	if a.trialExpired() {
		return mygo.Rectangle{}
	}
	rows := s.rows()
	if len(rows) == 0 {
		if s.win != nil && s.visible {
			s.win.Update(a.refreshNotchIsland)
		}
		return mygo.Rectangle{}
	}
	kit.UsePalette(c)
	// Only the island is drawn: the root's theme background showed as light
	// corners around it.
	c.Root().Background(ui.Transparent)
	now := c.Now()
	var next time.Time
	for _, entry := range s.recent {
		if next.IsZero() || entry.until.Before(next) {
			next = entry.until
		}
	}
	if !next.IsZero() {
		if now.Before(next) {
			c.After(next.Sub(now))
		} else if s.win != nil {
			s.win.Update(a.expireNotchIsland)
		}
	}

	barHeight := notchBarHeight(s.display)
	measured := s.listContent.Bounds(c).H
	panel := ui.Column(c).Key("task-island")
	hover := panel.Hovered() && c.Preferences().Hover()
	width, body, radius := islandCompact, 0, float32(18)
	if s.expanded {
		width, body, radius = islandExpanded, s.bodyHeight(rows), 26
		if measured > 0 {
			body = int(math.Ceil(float64(measured))) + 2*islandListInset
		}
	} else if hover {
		width = islandHover
	}
	target := notchBounds(s.display, width, body)
	width = int(math.Round(float64(panel.AnimateTo("width", float32(target.Width), islandMotion))))
	height := int(math.Round(float64(panel.AnimateTo("height", float32(target.Height), islandMotion))))
	radius = panel.AnimateTo("radius", radius, islandMotion)
	display := s.display
	bounds := notchBounds(display, width, height-barHeight)
	if s.win != nil && s.bounds != bounds {
		s.win.Update(func() {
			if s.visible && s.display == display && s.expanded == (body > 0) {
				s.place(bounds)
			}
		})
	}
	c.OnShortcut(0, ui.KeyEscape, func() { s.dismiss() })
	// The native SetBounds is queued. Keep the panel and viewport on the same
	// animated bounds even if this frame still has the previous window size.
	panel.Size(float32(bounds.Width), float32(bounds.Height)).Shrink(0).Margin(0, notchEdge, notchEdge, notchEdge).
		Radius(0, 0, radius, radius).Background(islandBlack).Clip().Children(func() {
		a.taskIslandBar(c, rows, barHeight, hover, s.expanded)
		if s.expanded {
			firstTask := firstIslandTask(rows)
			labels := sessionLabels(s.snapshot.OwnerSessions)
			viewport := max(0, bounds.Height-barHeight-2*islandListInset)
			services := c.Services()
			ui.Scroll(c).FillWidth().Height(float32(viewport)).Shrink(0).Clip().
				Margin(islandListInset, 0, 0, 0).Children(func() {
				ui.Column(c).Bind(&s.listContent).FillWidth().Shrink(0).Padding(0, islandListInset).
					Gap(islandRowGap).Draw(func(_ *ui.Painter, r ui.Rect) {
					// Let the window follow changes in wrapped text and the reason field.
					if r.H != measured {
						services.Invalidate()
					}
				}).Children(func() {
					for i, row := range rows {
						a.taskIslandRow(c, row, labels, i == firstTask)
					}
				})
			})
		}
	})
	return bounds
}

func (a *App) taskIslandBar(c *ui.Context, rows []taskIslandRow, height int, hover, expanded bool) {
	label := locales.TaskIslandOpenPanel()
	if expanded {
		label = locales.TaskIslandClosePanel()
	}
	first := rows[0]
	bar := ui.ButtonBase(c).Key("task-island-toggle").Label(label).FillWidth().
		Height(float32(height)).Shrink(0).AlignItems(ui.Center).Background(islandBlack).Cursor(ui.CursorPointer)
	bar.Children(func() {
		ui.Row(c).Grow(1).Basis(0).MinWidth(0).Padding(0, 0, 0, 14).
			Gap(8).AlignItems(ui.Center).Children(func() {
			a.taskIslandLead(c, rows)
			if hover && !expanded {
				_, line := islandRowText(first, a.taskIsland.snapshot, sessionLabels(a.taskIsland.snapshot.OwnerSessions), a.now())
				islandLineText(c, line).Grow(1).Tooltip(line)
			}
		})
		ui.Box(c).Width(notchGap).Shrink(0)
		ui.Row(c).Grow(1).Basis(0).MinWidth(0).Padding(0, 14, 0, 0).
			Gap(4).AlignItems(ui.Center).Justify(ui.End).Children(func() {
			running := a.taskIsland.running
			for _, task := range running[:min(3, len(running))] {
				taskIslandRing(c, task.Plan, 14)
			}
			if !expanded && len(a.taskIsland.recent) > 0 {
				ui.Box(c).Size(10, 10).Shrink(0).Radius(5).
					Background(kit.Colors(c.Theme().Dark).Danger).Label(locales.TaskIslandUnread())
			}
		})
	})
	if bar.Clicked() {
		s := &a.taskIsland
		if expanded {
			s.dismiss()
		} else {
			s.expanded = true
			if s.win != nil {
				s.win.Focus()
			}
		}
		c.Invalidate()
	}
}

func (a *App) taskIslandLead(c *ui.Context, rows []taskIslandRow) {
	first := rows[0]
	ui.Row(c).Gap(6).AlignItems(ui.Center).Shrink(0).Children(func() {
		lead := taskNumber(first.task.ID)
		switch {
		case len(a.taskIsland.needs) > 0:
			islandNeedDot(c)
			lead = locales.TaskIslandNeedsCount(len(a.taskIsland.needs))
		case len(rows) > 1:
			a.taskIslandSpinner(c)
			lead = locales.TaskIslandCount(len(rows))
		case first.kind == islandDone:
			ui.Icon(c, kit.IconCheck).FontSize(11).TextColor(kit.Colors(c.Theme().Dark).Accent)
		default:
			a.taskIslandSpinner(c)
		}
		ui.Text(c, lead).FontSize(kit.FontBody).Bold().TextColor(islandInk).SingleLine()
	})
}

func (a *App) taskIslandSpinner(c *ui.Context) {
	accent := kit.Colors(c.Theme().Dark).Accent
	if len(a.taskIsland.running) != 0 && !c.Preferences().ReduceMotion {
		ui.Spinner(c).Size(11, 11).TextColor(accent)
	} else {
		ui.Icon(c, kit.IconSpinner).FontSize(11).TextColor(accent)
	}
}

func islandNeedDot(c *ui.Context) {
	ui.Box(c).Size(8, 8).Shrink(0).Radius(4).Background(islandYellow)
}

func taskIslandRing(c *ui.Context, plan *heyaapi.TaskPlan, size float32) {
	accent := kit.Colors(c.Theme().Dark).Accent
	ring := ui.Box(c).Size(size, size).Shrink(0).Radius(size / 2).Background(islandTrack)
	fraction, known := islandProgress(plan)
	if known && fraction == 1 {
		ring.Background(accent)
	} else if known && fraction > 0 {
		ring.ConicGradient(ui.ConicGradient{Stops: []ui.GradientStop{
			{Color: accent, At: 0},
			{Color: accent, At: fraction},
			{Color: islandTrack, At: fraction},
			{Color: islandTrack, At: 1},
		}})
	}
	ring.Children(func() {
		ui.Box(c).Size(size-4, size-4).Radius(size/2 - 2).Margin(ui.Auto).Background(islandBlack)
	})
}

func islandLineText(c *ui.Context, text string) ui.Element {
	return ui.Text(c, text).FontSize(kit.FontCaption).TextColor(islandMuted).SingleLine().MinWidth(0).Shrink(1)
}

func islandRowText(row taskIslandRow, snapshot appstate.Snapshot, labels sessionLabelSet, now time.Time) (title, line string) {
	if row.card != nil {
		card := *row.card
		owner := cardOwner(card, snapshot)
		if preview := cardPreview(card); preview != "" {
			owner = locales.TaskIslandStepLine(preview, owner)
		}
		return cardNavTitle(card, snapshot), owner
	}
	if row.session != nil {
		return waitingSessionText(*row.session, labels)
	}
	task := row.task
	if row.needsYou() {
		_, label, _, _, _ := taskNavStatus(task, false, snapshot.TaskUnread[task.ID], true)
		if reason := taskWaitWord(task); task.Column != "you" && reason != "" {
			label = reason
		}
		return task.Title, locales.TaskIslandStepLine(taskNumber(task.ID), label)
	}
	title = locales.TaskIslandTitleLine(taskNumber(task.ID), task.Title)
	if row.kind == islandDone {
		if task.Gist == "" {
			return title, locales.TaskIslandDone()
		}
		return title, locales.TaskIslandStepLine(locales.TaskIslandDone(), task.Gist)
	}
	line = taskUnderwayLine(task, now)
	if task.Activity != nil && task.Activity.Step != "" && (task.Step == nil || task.Step.Summary == "") {
		line = task.Activity.Step
	}
	if step := islandPlanStep(task.Plan); step != "" && step != line {
		line = locales.TaskIslandStepLine(step, line)
	}
	return title, line
}

func (a *App) openIslandRow(row taskIslandRow) {
	if a.trialExpired() {
		return
	}
	a.taskIsland.dismiss()
	if id, nav := row.destination(); id != 0 {
		a.openNotificationPage(func() { a.selectTask(id) })
	} else {
		if a.desktop {
			a.openMain()
		}
		a.uiUpdate(func() { a.navChoose(a.state.Snapshot(), nav) })
	}
}

func (a *App) taskIslandRow(c *ui.Context, row taskIslandRow, labels sessionLabelSet, showSteps bool) {
	s := &a.taskIsland
	task := row.task
	key := row.navID
	if key == "" {
		key = strconv.FormatInt(task.ID, 10)
	}
	ui.Column(c).Key(key).FillWidth().Shrink(0).Children(func() {
		title, line := islandRowText(row, s.snapshot, labels, a.now())
		if row.card != nil && row.card.Approval != nil {
			title, line = cardHeading(*row.card), cardOwner(*row.card, s.snapshot)
		}
		button := ui.ButtonBase(c).Label(title).FillWidth().Radius(12).Padding(8, 10).Gap(10).
			AlignItems(ui.Center).Height(islandRowHeight).Shrink(0).Background(islandBlack).Cursor(ui.CursorPointer)
		if button.Hovered() || button.Pressed() {
			button.Background(ui.RGB(31, 25, 22))
		}
		button.Children(func() {
			switch {
			case row.needsYou():
				ui.Box(c).Size(18, 18).Shrink(0).AlignItems(ui.Center).Justify(ui.Center).Children(func() { islandNeedDot(c) })
			case row.kind == islandDone:
				ui.Icon(c, kit.IconCheck).Size(18, 18).FontSize(14).TextColor(kit.Colors(c.Theme().Dark).Accent)
			default:
				taskIslandRing(c, task.Plan, 18)
			}
			ui.Column(c).Grow(1).MinWidth(0).Gap(1).Children(func() {
				ui.Text(c, title).FontSize(kit.FontBody).Bold().TextColor(islandInk).SingleLine().Tooltip(title)
				islandLineText(c, line).Tooltip(line)
			})
			if fraction, ok := islandProgress(task.Plan); ok && row.kind == islandRunning {
				islandLineText(c, locales.TaskIslandPercent(int(math.Round(float64(fraction)*100)))).Shrink(0)
			}
		})
		if button.Clicked() {
			a.openIslandRow(row)
			c.Invalidate()
		}
		if showSteps && islandHasSteps(task.Plan) {
			ui.Column(c).FillWidth().Height(islandPlanHeight).Padding(0, 10, 0, 38).Children(func() {
				taskIslandSteps(c, task.Plan)
			})
		}
		switch {
		case row.card != nil && row.card.Approval != nil:
			a.islandApproval(c, *row.card)
		case row.offersAdvice() && !s.adviceSent[task.ID]:
			ui.Row(c).Height(islandActionsHeight).Padding(4, 10, 8, 38).AlignItems(ui.Center).Children(func() {
				if islandAction(c, adviceButton(), true).Tooltip(locales.TasksSendAdvice(suggestReply())).Clicked() {
					if s.adviceSent == nil {
						s.adviceSent = make(map[int64]bool)
					}
					s.adviceSent[task.ID] = true
					a.sendTaskMessage(task.ID, suggestReply(), nil, nil, "action")
					c.Invalidate()
				}
			})
		case row.kind == islandDone:
			ui.Row(c).Height(islandActionsHeight).Padding(4, 10, 8, 38).AlignItems(ui.Center).Children(func() {
				if islandAction(c, locales.TaskIslandAcknowledge(), false).Clicked() {
					s.forget(task.ID)
					c.Invalidate()
				}
			})
		}
	})
}

func (a *App) islandApproval(c *ui.Context, card appstate.Card) {
	ui.Column(c).FillWidth().Gap(6).Padding(0, 10, 8, 38).Children(func() {
		line := func(text string, ink ui.Color, size float32) {
			if text != "" {
				ui.Text(c, text).FontSize(size).TextColor(ink).MaxLines(3).Ellipsis("…").Tooltip(text)
			}
		}
		line(cardSummary(card), islandInk, kit.FontBody)
		line(strings.TrimSpace(card.Approval.Why), islandMuted, kit.FontBody)
		if lines, plain := approvalLines(card); plain {
			line(strings.Join(lines, "\n"), islandInk, kit.FontBody)
		} else {
			line(card.Approval.Preview, islandInk, kit.FontCaption)
		}
		if card.ExpiresAt > 0 {
			line(expiryText(card.ExpiresAt, a.now()), islandMuted, kit.FontCaption)
		}
		if card.Error != "" {
			kit.ErrorRow(c, card.Error)
		}
		a.approvalControls(c, card, card.Key(), true)
	})
}

func islandAction(c *ui.Context, label string, primary bool) ui.Element {
	ink, fill := islandInk, ui.RGB(44, 36, 32)
	if primary {
		ink, fill = islandBlack, islandInk
	}
	b := ui.ButtonBase(c).Label(label).Height(32).Radius(16).Padding(0, 16).
		Background(fill).Cursor(ui.CursorPointer).AlignItems(ui.Center)
	b.Children(func() {
		ui.Text(c, label).FontSize(kit.FontBody).Bold().TextColor(ink).SingleLine().Unselectable()
	})
	return kit.PressFeedback(c, b)
}

func taskIslandSteps(c *ui.Context, plan *heyaapi.TaskPlan) {
	accent := kit.Colors(c.Theme().Dark).Accent
	steps := plan.Steps
	ui.Row(c).Gap(5).FillWidth().Height(islandPlanHeight - 8).Children(func() {
		for _, step := range steps {
			if step.Dropped {
				continue
			}
			fill := islandTrack
			if step.Done {
				fill = accent
			}
			ui.Column(c).Grow(1).Basis(0).MinWidth(0).Gap(4).Children(func() {
				ui.Box(c).FillWidth().Height(3).Radius(2).Background(fill)
				ui.Row(c).Gap(2).AlignItems(ui.Center).FillWidth().Children(func() {
					if step.Done {
						ui.Icon(c, kit.IconCheck).FontSize(9).TextColor(islandMuted)
					}
					islandLineText(c, step.Text).Tooltip(step.Text)
				})
			})
		}
	})
}

// notchIslandSettings is the local display preference in Settings → General.
func (a *App) notchIslandSettings(c *ui.Context) {
	if runtime.GOOS != "darwin" {
		return
	}
	label := locales.TaskIslandShowOnScreen()
	kit.SettingsSection(c, locales.TaskIslandSettingsTitle(), "", nil, func() {
		settingsRow(c, label, "", func() {
			on := !a.taskIsland.disabled
			ui.Switch(c, &on).Label(label).OnChange(func() { a.setNotchIslandEnabled(on) })
		})
	})
}
