package today

import (
	"fmt"
	"math"
	"strings"
	"time"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

var iconToday = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 3"/></svg>`))

func todayDuration(ms float64) string {
	secs := int(math.Round(max(0, ms) / 1000))
	if secs < 60 {
		return locales.TodaySeconds(fmt.Sprint(secs))
	}
	// 59.5–60 秒四舍五入到 60 秒，改说「1 分」，别出现「60 秒」。
	m := int(math.Round(ms / 60000))
	if m < 60 {
		return locales.TodayMinutes(fmt.Sprint(m))
	}
	if m%60 == 0 {
		return locales.TodayHours(fmt.Sprint(m / 60))
	}
	return locales.TodayHoursMinutes(fmt.Sprint(m/60), fmt.Sprint(m%60))
}

func todayName(key, name string) string {
	if key == "other" {
		return locales.TodayOther()
	}
	return name
}

func todaySmall(c *ui.Context, text string) ui.Element {
	return ui.Text(c, text).FontSize(kit.FontCaption).TextColor(kit.Colors(c.Theme().Dark).Ink2)
}

func todayCard(c *ui.Context, weight float32) ui.Element {
	p := kit.Colors(c.Theme().Dark)
	return ui.Column(c).Width(0).Grow(weight).Padding(16).Gap(8).Radius(kit.RadiusBox).Background(p.Card).Border(1, p.Line)
}

func (a *Page) View(c *ui.Context, visible bool, pageSide float32) {
	if visible {
		a.Refresh(a.host.Now())
		c.After(max(time.Millisecond, a.next.Sub(a.host.Now())))
	}
	p := kit.Colors(c.Theme().Dark)
	v := a.data
	ui.Scroll(c).Grow(1).Background(p.Ground).Padding(24, pageSide).Children(func() {
		ui.Column(c).FillWidth().Gap(16).Children(func() {
			ui.Row(c).FillWidth().MinHeight(60).AlignItems(ui.Start).Children(func() {
				ui.Column(c).Grow(1).Gap(5).Children(func() {
					ui.Text(c, locales.TodayTitle()).FontSize(kit.FontDisplay).Bold().TextColor(p.InkStrong)
					todaySmall(c, locales.TodayIntro())
					at := a.host.Now()
					if v.From > 0 {
						at = time.UnixMilli(v.From).In(a.host.Now().Location())
					}
					weekdays := strings.Split(locales.TodayWeekdays(), ",")
					todaySmall(c, locales.TodayDate(fmt.Sprint(int(at.Month())), fmt.Sprint(at.Day()), weekdays[at.Weekday()]))
				})
				ui.Column(c).Gap(8).AlignItems(ui.End).Children(func() {
					if a.ready {
						todaySmall(c, locales.TodayUpdated(time.UnixMilli(v.UpdatedAt).In(a.host.Now().Location()).Format("15:04")))
					}
					if a.ready {
						for _, machine := range v.Machines {
							if line := MachineNote(machine, a.host.Now().Location()); line != "" {
								todaySmall(c, line).TextColor(p.Amber).MaxWidth(550).TextAlign(ui.End)
							}
						}
					}
					if a.ready && !v.Complete {
						todaySmall(c, locales.TodayPartialData()).TextColor(p.Amber)
					} else {
						kit.TagText(c, locales.TodayNav(), p.Ink2, ui.Color{}, p.Line)
					}
				})
			})
			if a.failed {
				kit.ErrorRowWith(c, locales.TodayReadFailed(), "", func() {
					if kit.CompactOutlineButton(c, locales.CommonRetry()).Clicked() {
						a.next = time.Time{}
					}
				})
			}
			if !a.ready {
				if !a.failed {
					todaySmall(c, locales.TodayLoading())
				}
				return
			}
			todayStats(c, v)
			// Each card as tall as what it holds: 谁用了多久 is not stretched to
			// the clock's height with an empty half ( 细节普查).
			ui.Row(c).FillWidth().Gap(18).AlignItems(ui.Start).Children(func() {
				todayCard(c, 1.25).Padding(0).Children(func() {
					ui.Column(c).Gap(9).Padding(15, 22, 0, 22).Children(func() {
						ui.Text(c, locales.TodayClockTitle()).FontSize(kit.FontSection).Bold().TextColor(p.Ink)
						todaySmall(c, locales.TodayClockCaption())
					})
					todayClock(c, v, a.host.Now())
					ui.Column(c).FillWidth().Padding(12, 22, 15, 22).Gap(8).BorderWidth(1, 0, 0, 0).BorderColor(p.Line).Children(func() {
						todaySmall(c, locales.TodayClockFoot())
						if todayHasWork(v) {
							todayLegend(c, v.Levels)
						}
					})
				})
				todayCard(c, 1).Children(func() { todayRanking(c, v) })
			})
		})
	})
}

func todayStats(c *ui.Context, v heyaapi.TodayView) {
	p := kit.Colors(c.Theme().Dark)
	r := v.Results
	ui.Row(c).FillWidth().Gap(14).AlignItems(ui.Stretch).Children(func() {
		todayCard(c, 1).MinHeight(118).Children(func() {
			todaySmall(c, locales.TodayDelegated())
			count := r.Done + r.Partial + r.NotStarted + r.Unknown + r.Running
			ui.Row(c).Gap(6).AlignItems(ui.Baseline).Children(func() {
				ui.Text(c, fmt.Sprint(count)).FontSize(kit.FontNumber).FontWeight(600).TextColor(p.Ink)
				todaySmall(c, locales.TodayRunUnit(count)).FontSize(kit.FontBody)
			})
			todaySmall(c, locales.TodayFamilies(v.AgentCount))
		})
		todayCard(c, 1).Children(func() {
			todaySmall(c, locales.TodayWorkTime())
			var total float64
			for _, agent := range v.Agents {
				total += agent.Ms
			}
			ui.Text(c, locales.TodayAgentTime(todayDuration(total))).FontSize(kit.FontEmphasis).FontWeight(600).TextColor(p.Ink)
			ui.Text(c, locales.TodayHeyaTime(todayDuration(v.Heya.WorkMs))).FontSize(kit.FontEmphasis).FontWeight(600).TextColor(p.Ink)
			todaySmall(c, locales.TodayParallel())
		})
		todayCard(c, 2.25).Children(func() {
			todaySmall(c, locales.TodayResults())
			counts := []int{r.Done, r.Partial, r.NotStarted}
			inks := []ui.Color{p.Accent, p.Accent.Alpha(.5), p.Ink2.Alpha(.28)}
			ui.Row(c).FillWidth().Height(10).Gap(2).Radius(5).Clip().Background(p.Card2).Margin(5, 0, 2, 0).Children(func() {
				for i, count := range counts {
					if count > 0 {
						ui.Box(c).Width(0).Grow(float32(count)).FillHeight().Background(inks[i])
					}
				}
			})
			ui.Row(c).Gap(18).Wrap().Children(func() {
				for i, label := range []string{locales.TodayDone(), locales.TodayPartial(), locales.TodayNotStarted()} {
					ui.Row(c).Gap(5).AlignItems(ui.Baseline).Children(func() {
						ui.Text(c, fmt.Sprint(counts[i])).FontSize(kit.FontEmphasis).FontWeight(600).TextColor(p.Ink)
						ui.Text(c, label).FontSize(kit.FontBody).TextColor(p.Ink)
					})
				}
			})
			todaySmall(c, locales.TodayReasons(fmt.Sprint(r.Reasons.Quota), fmt.Sprint(r.Reasons.Network), fmt.Sprint(r.Reasons.Other)))
			if extra := todayExtra(r); extra != "" {
				todaySmall(c, extra)
			}
		})
	})
}

func todayExtra(r heyaapi.TodayResults) string {
	var items []string
	if r.Unknown > 0 {
		items = append(items, locales.TodayUnknown(r.Unknown))
	}
	if r.Running > 0 {
		items = append(items, locales.TodayRunning(r.Running))
	}
	if len(items) == 0 {
		return ""
	}
	return locales.TodayExtra(strings.Join(items, locales.CommonListSeparator()))
}

func todayRanking(c *ui.Context, v heyaapi.TodayView) {
	p := kit.Colors(c.Theme().Dark)
	ui.Text(c, locales.TodayRank()).FontSize(kit.FontSection).Bold().TextColor(p.Ink).Margin(0, 0, 12, 0)
	ui.Text(c, locales.TodayHeyaTasks(len(v.Heya.Tasks)+v.Heya.OtherTasks)).FontSize(kit.FontBody).TextColor(p.Ink)
	if v.Heya.Main {
		todaySmall(c, locales.TodayMainChat())
	}
	for i, label := range []string{locales.TodaySelf(), locales.TodayWaitAgent(), locales.TodayWaitApproval()} {
		ms := []float64{v.Heya.WorkMs, v.Heya.WaitAgentMs, v.Heya.WaitApprovalMs}[i]
		ui.Row(c).FillWidth().Children(func() {
			ui.Text(c, label).FontSize(kit.FontBody).TextColor(p.Ink).Grow(1)
			ui.Text(c, todayDuration(ms)).FontSize(kit.FontBody).TextColor(p.Ink)
		})
	}
	todaySmall(c, locales.TodayAgents()).FillWidth().Margin(16, 0, 0, 0).Padding(9, 0, 0, 0).BorderWidth(1, 0, 0, 0).BorderColor(p.Line)
	var most float64
	for _, agent := range v.Agents {
		most = max(most, agent.Ms)
	}
	for _, agent := range v.Agents {
		ui.Column(c).FillWidth().Gap(7).Padding(3, 0, 7, 0).BorderWidth(0, 0, 1, 0).BorderColor(p.Line).Children(func() {
			ui.Row(c).Gap(7).AlignItems(ui.Center).Children(func() {
				ui.Box(c).Size(7, 7).Radius(4).Background(p.Accent)
				ui.Text(c, todayName(agent.Key, agent.Name)).FontSize(kit.FontBody).TextColor(p.Ink).Grow(1)
				ui.Text(c, todayDuration(agent.Ms)).FontSize(kit.FontBody).TextColor(p.Ink)
				todaySmall(c, locales.TodayRuns(agent.Runs)).FontSize(kit.FontCaption)
			})
			ui.Box(c).FillWidth().Height(4).Radius(3).Background(p.Card2).Children(func() {
				if agent.Ms > 0 && most > 0 {
					ui.Box(c).WidthPercent(float32(agent.Ms / most * 100)).MinWidth(2).Height(4).Radius(3).Background(p.Accent)
				}
			})
		})
	}
	todaySmall(c, locales.TodayRankFoot()).LineHeight(1.5).Margin(5, 0, 0, 0)
}

// 没有采样时刻时不编造 HH:MM；正常电脑和仅本地读源缺失都不显示断连提示。
func MachineNote(machine heyaapi.TodayMachine, location *time.Location) string {
	if machine.OK || machine.Why == "" {
		return ""
	}
	if machine.Why == "pending" {
		return locales.TodayComputerPending()
	}
	if machine.Why == "unsupported" {
		return locales.TodayComputerUnsupported(machine.Name)
	}
	if machine.Why == "clock" {
		if machine.AsOf == 0 {
			return locales.TodayComputerClockEmpty(machine.Name)
		}
		return locales.TodayComputerClock(machine.Name, time.UnixMilli(machine.AsOf).In(location).Format("15:04"))
	}
	if machine.AsOf == 0 {
		return locales.TodayComputerUnavailable(machine.Name)
	}
	return locales.TodayComputerOffline(machine.Name, time.UnixMilli(machine.AsOf).In(location).Format("15:04"))
}
