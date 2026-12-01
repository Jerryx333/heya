package main

import (
	"heya/apps/desktop/locales"
	"regexp"
	"strings"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

var handoffHeading = regexp.MustCompile(`(?i)^([\t >]*(?:\*\*)?)交给 ?heya([：:](?:\*\*)?[\t ]*)$`) // l10n:content 固定协议标题

// Only relabel the protocol heading; command contents and stored reports stay intact.
func handoffDisplayText(text string) string {
	lines := strings.Split(text, "\n")
	fence := ""
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if fence != "" {
			if strings.HasPrefix(trimmed, fence) && strings.TrimSpace(strings.TrimPrefix(trimmed, fence)) == "" {
				fence = ""
			}
			continue
		}
		if strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~") {
			fence = trimmed[:3]
			for len(fence) < len(trimmed) && trimmed[len(fence)] == fence[0] {
				fence += string(fence[0])
			}
			continue
		}
		lines[i] = handoffHeading.ReplaceAllStringFunc(line, func(line string) string {
			parts := handoffHeading.FindStringSubmatch(line)
			return parts[1] + locales.TasksHandoff() + parts[2]
		})
	}
	return strings.Join(lines, "\n")
}

// handoffState is where a 「交给 heya」 click stands: on its way, sent, or why it failed.
type handoffState struct {
	sending, sent bool
	err           string
}

// handoffButton sends heya what a report hands to it (「类似的需要去主会话
// 操作的，都改为按钮，直接发送过去」「主会话就不需要我再点击确认了」): the click is the
// approval, so heya runs the command without another card. Sent, it says so and stays put.
func (a *App) handoffButton(c *ui.Context, id int64, entry heyaapi.TaskTimelineEntry) {
	if entry.Handoff == "" || entry.Ref == "" || a.child.recordOnly {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	state := a.handoffs[entry.Ref]
	ui.Row(c).Gap(8).AlignItems(ui.Center).Padding(2, 0, 0, 0).Children(func() {
		if state.sent {
			ui.Text(c, locales.TasksHandoffSent()).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine()
			return
		}
		label := locales.TasksHandoff()
		if state.sending {
			label = locales.TasksSendingChinese()
		}
		if kit.PrimaryButton(c, label).Disabled(state.sending).Tooltip(locales.TasksHandoffTip(entry.Handoff)).Clicked() {
			a.handoffs[entry.Ref] = handoffState{sending: true}
			ctx, ref, command := a.context(), entry.Ref, entry.Handoff
			a.run(func() {
				err := a.state.Handoff(ctx, id, ref, command)
				a.uiUpdate(func() {
					if err != nil {
						a.handoffs[ref] = handoffState{err: err.Error()}
					} else {
						a.handoffs[ref] = handoffState{sent: true}
					}
				})
			})
		}
		if state.err != "" {
			ui.Text(c, locales.TasksSendFailed(state.err)).FontSize(kit.FontBody).TextColor(p.Danger).SingleLine()
		}
	})
}
