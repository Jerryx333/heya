package main

import (
	"fmt"
	"strings"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// Work orders fold in two steps: the whole block is one summary line;
// opening it shows one short row per order; opening a row shows that order's
// exported instructions as Markdown, so headings read as headings rather than
// literal # / ## marks, and the text stays selectable.
func (a *App) taskOrdersView(c *ui.Context, task heyaapi.Task) {
	p := kit.Colors(c.Theme().Dark)
	if a.orderOpen == nil {
		a.orderOpen = map[int64]bool{}
	}
	if a.orderListOpen == nil {
		a.orderListOpen = map[int64]bool{}
	}
	if len(task.Orders) == 0 {
		// No work-order block to fold; the last self-execution reason still
		// has its own line (internal unknown/error judgements never show).
		a.handsoffLine(c, task)
		return
	}
	summary := orderSummary(task.Orders)
	chevron := "›"
	if a.orderListOpen[task.ID] {
		chevron = "⌄"
	}
	line := ui.ButtonBase(c).Label(summary).FillWidth().Children(func() {
		ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
			ui.Text(c, summary).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine()
			ui.Text(c, chevron).FontSize(kit.FontCaption).TextColor(p.Ink3)
		})
	})
	if line.Clicked() {
		a.orderListOpen[task.ID] = !a.orderListOpen[task.ID]
	}
	if !a.orderListOpen[task.ID] {
		return
	}
	for _, order := range task.Orders {
		label := orderLine(order)
		ink := p.Ink2
		if order.Status == "fail" || order.Review == "fail" {
			ink = p.Danger
		}
		row := ui.ButtonBase(c).Label(label).FillWidth().Children(func() {
			ui.Text(c, label).FontSize(kit.FontCaption).TextColor(ink).SingleLine()
		})
		if row.Clicked() {
			a.orderOpen[order.ID] = !a.orderOpen[order.ID]
			if !a.orderOpen[order.ID] {
				delete(a.orderRunRecords, [2]int64{task.ID, order.ID})
			}
		}
		if a.orderOpen[order.ID] {
			a.markdownView(c, order.Body, false)
			if !a.orderRunsView(c, task.ID, order) {
				for _, run := range order.Runs {
					ui.Text(c, orderRunLine(run)).FontSize(kit.FontCaption).TextColor(p.Ink2)
				}
			}
		}
	}
	a.handsoffLine(c, task)
}

// handsoffLine is the last self-execution reason, at the bottom of the
// unfolded area. unknown/error are internal judgements, never shown;
// switch-off is the default state and not worth a line either.
func (a *App) handsoffLine(c *ui.Context, task heyaapi.Task) {
	if len(task.Handsoff) == 0 {
		return
	}
	event := task.Handsoff[len(task.Handsoff)-1]
	if handsoffHidden(event.Reason) {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	label := handsoffReason(event.Reason)
	if event.Detail != "" {
		label += " · " + event.Detail
	}
	ui.Text(c, label).FontSize(kit.FontCaption).TextColor(p.Ink2).LineHeight(1.4).Pretty()
}

// orderSummary is the one folded line: the count, then only the non-zero
// states. Each part is a whole localized sentence, joined for reading.
func orderSummary(orders []heyaapi.TaskOrder) string {
	counts := map[string]int{}
	for _, order := range orders {
		counts[order.Status]++
	}
	parts := []string{locales.TaskOrdersSummary(len(orders))}
	if n := counts["pass"]; n > 0 {
		parts = append(parts, locales.TaskOrdersPassed(n))
	}
	if n := counts["fail"]; n > 0 {
		parts = append(parts, locales.TaskOrdersFailed(n))
	}
	if n := counts["running"]; n > 0 {
		parts = append(parts, locales.TaskOrdersRunning(n))
	}
	if n := counts["waiting"]; n > 0 {
		parts = append(parts, locales.TaskOrdersWaiting(n))
	}
	return strings.Join(parts, " · ")
}

// orderLine is one unfolded row: id, short words for state/review/risk, the
// roster's seat label when known, then the first sentence of what to do.
func orderLine(order heyaapi.TaskOrder) string {
	parts := []string{fmt.Sprintf("#%d", order.ID), orderStatusWord(order.Status)}
	if order.Review != "" {
		parts = append(parts, orderReviewWord(order.Review))
	}
	if order.Seat != "" {
		parts = append(parts, order.Seat)
	}
	parts = append(parts, orderRisk(order.Risk), orderDoingBrief(order.Doing))
	return strings.Join(parts, " · ")
}

func orderRunLine(run heyaapi.TaskOrderRun) string {
	status, version := orderStatusWord(run.Result), run.ArtifactVersion
	if run.Result == "" {
		status = orderStatusWord("running")
	} else if run.Review != 0 {
		status = orderReviewWord(run.Result)
	}
	if run.ArtifactReason != "" {
		version = locales.CommonUnverified()
	}
	return strings.Join([]string{fmt.Sprintf("v%d", run.Version), run.Seat, status, version}, " · ")
}

func orderStatusWord(status string) string {
	switch status {
	case "running":
		return locales.TaskOrderStatusRunning()
	case "pass":
		return locales.TaskOrderStatusPass()
	case "fail":
		return locales.TaskOrderStatusFail()
	default:
		return locales.TaskOrderStatusWaiting()
	}
}

func orderReviewWord(review string) string {
	if review == "fail" {
		return locales.TaskOrderReviewFail()
	}
	return locales.TaskOrderReviewPass()
}

// orderDoingBrief takes the first sentence of doing: up to the first full
// stop, colon or line break, at most ~30 characters, with an ellipsis after.
func orderDoingBrief(doing string) string {
	text := strings.TrimSpace(strings.ReplaceAll(doing, "\n", " "))
	if end := strings.IndexAny(text, "。.：:"); end >= 0 {
		text = text[:end]
	}
	chars := []rune(strings.TrimSpace(text))
	if len(chars) > 30 {
		return string(chars[:30]) + "…"
	}
	return string(chars)
}

// handsoffHidden: reasons that never take a line on the task page.
func handsoffHidden(reason string) bool {
	return reason == "unknown" || reason == "error" || reason == "switch-off"
}

func handsoffReason(reason string) string {
	switch reason {
	case "blocked":
		return locales.TaskHandsOffBlocked()
	case "owner":
		return locales.TaskHandsOffOwner()
	case "no-other":
		return locales.TaskHandsOffUnavailable()
	case "dispatch-failed":
		return locales.TaskHandsOffFailed()
	case "unknown":
		return locales.TaskHandsOffUnknown()
	case "error":
		return locales.TaskHandsOffError()
	case "protected":
		return locales.TaskHandsOffProtected()
	case "switch-on":
		return locales.TaskHandsOffOn()
	case "switch-off":
		return locales.TaskHandsOffOff()
	default:
		return locales.TaskHandsOffSelf()
	}
}

func orderRisk(risk string) string {
	switch risk {
	case "high":
		return locales.TaskOrderHigh()
	case "medium":
		return locales.TaskOrderMedium()
	case "low":
		return locales.TaskOrderLow()
	default:
		return risk
	}
}
