package main

import (
	"fmt"
	"strings"
	"time"
	"unicode"

	"github.com/egoist/mygo/i18n"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// clockOf is t's time of day: 24-hour in both languages (the owner's call,
// 2026-11-12). Every time of day the interface shows goes through it or
// stampOf, so the format is set in one place (locale key formatClock).
func clockOf(t time.Time) string { return kit.ClockOf(t) }

func stampOf(t time.Time, layout string) string { return kit.StampOf(t, layout) }

// clockText is clockOf for a millisecond timestamp, "" for none.
func clockText(ms int64) string {
	if ms <= 0 {
		return ""
	}
	return clockOf(time.UnixMilli(ms))
}

// relativeText is the short age the left column shows, as "33m ago".
func relativeText(ms int64, now time.Time) string {
	if ms <= 0 {
		return ""
	}
	at := time.UnixMilli(ms)
	age := now.Sub(at)
	switch {
	case age < time.Minute:
		return locales.FormatNow()
	case age < time.Hour:
		return locales.FormatMinutesAgo(int(age.Minutes()))
	case age < 24*time.Hour:
		return locales.FormatHoursAgo(int(age.Hours()))
	case age < 7*24*time.Hour:
		return locales.FormatDaysAgo(int(age.Hours() / 24))
	case at.Year() == now.Year():
		return i18n.FormatDate(formatLanguage(), at, i18n.DateOptions{Skeleton: "MMMd"})
	default:
		return i18n.FormatDate(formatLanguage(), at, i18n.DateOptions{Skeleton: "yMMMd"})
	}
}

func sameDay(a, b time.Time) bool { return kit.SameDay(a, b) }

// expiryText is when a card stops taking an answer.
func expiryText(ms int64, now time.Time) string {
	if ms <= 0 {
		return ""
	}
	at := time.UnixMilli(ms)
	if !at.After(now) {
		return locales.FormatExpired()
	}
	return locales.FormatExpiresAt(clockOf(at))
}

// elapsedNext is how long until elapsedText(ms) reads differently.
func elapsedNext(ms int64) time.Duration {
	step := int64(1000)
	if ms >= 60_000 {
		step = 60_000
	}
	return time.Duration(step-max(ms, 0)%step) * time.Millisecond
}

// elapsedText is a round's age: seconds under a minute, then minutes.
func elapsedText(ms int64) string {
	seconds := ms / 1000
	if seconds < 0 {
		seconds = 0
	}
	switch {
	case seconds < 60:
		return locales.FormatSeconds(int(seconds))
	case seconds < 3600:
		return locales.FormatMinutes(int(seconds / 60))
	default:
		minutes := (seconds % 3600) / 60
		if minutes == 0 {
			return locales.FormatHours(int(seconds / 3600))
		}
		return locales.FormatHoursMinutes(int(seconds/3600), int(minutes))
	}
}

// tookText is a finished round's duration, with seconds under an hour.
func tookText(ms int64) string {
	seconds := ms / 1000
	if seconds < 0 {
		seconds = 0
	}
	switch {
	case seconds < 60:
		return locales.FormatSeconds(int(seconds))
	case seconds < 3600:
		if seconds%60 == 0 {
			return locales.FormatMinutes(int(seconds / 60))
		}
		return locales.FormatMinutesSeconds(int(seconds/60), int(seconds%60))
	default:
		return elapsedText(ms)
	}
}

// approvalTitle is the heading of an approval the server did not name.
func approvalTitle(tool string) string {
	switch tool {
	case "Bash":
		return locales.FormatApproveCommand()
	case "Edit", "MultiEdit", "Write", "NotebookEdit":
		return locales.FormatApproveEdit()
	case "Read":
		return locales.FormatApproveRead()
	case "WebFetch":
		return locales.FormatApproveWeb()
	case "":
		return locales.FormatApproveStep()
	default:
		return locales.FormatApproveTool(tool)
	}
}

// outcomeText is a decided card's one line. The server's own sentence wins,
// without the emoji it puts first; an unknown status counts as handled.
func outcomeText(status, text string, approval bool) string {
	given := stripLeadingSymbols(text)
	if given != "" {
		return given
	}
	switch status {
	case "approved", "used":
		return locales.FormatApproved()
	case "rejected":
		return locales.FormatRejected()
	case "answered":
		return locales.FormatAnswered()
	case "expired":
		if approval {
			return locales.FormatApprovalExpired()
		}
		return locales.FormatQuestionExpired()
	case "voided":
		if approval {
			return locales.FormatApprovalVoided()
		}
		return locales.FormatVoided()
	case "ended":
		return locales.FormatEnded()
	default:
		return locales.FormatHandled()
	}
}

// stripLeadingSymbols drops the emoji and marks a server sentence may start
// with ("✅ 已批准" → "已批准").
func stripLeadingSymbols(text string) string {
	runes := []rune(strings.TrimSpace(text))
	i := 0
	for i < len(runes) && !unicode.IsLetter(runes[i]) && !unicode.IsDigit(runes[i]) {
		i++
	}
	return strings.TrimSpace(string(runes[i:]))
}

// cardSource is the warm-gray first line: who asks.
func cardSource(card appstate.Card) string {
	if card.Target == "approval" {
		if card.Approval != nil && card.Approval.Task != nil {
			return locales.FormatTask(fmt.Sprint(*card.Approval.Task))
		}
		if card.Approval == nil && card.Task != nil {
			return locales.FormatTask(fmt.Sprint(*card.Task))
		}
		return assistantNameText()
	}
	if card.Question != nil && card.Question.Kind == "plan" {
		return assistantNameText()
	}
	if card.Question != nil {
		header := strings.TrimSpace(card.Question.Item.Header)
		if header != "" {
			return assistantNameText() + " · " + header
		}
	}
	return assistantNameText()
}

// cardHeading is the card's title.
func cardHeading(card appstate.Card) string {
	if card.Target == "approval" && card.Approval != nil {
		if label := strings.TrimSpace(card.Approval.Label); label != "" {
			return label
		}
		if summary := strings.TrimSpace(card.Approval.Summary); summary != "" {
			return summary
		}
		return approvalTitle(card.Approval.Tool)
	}
	if card.Target == "approval" && card.Task != nil {
		return locales.FormatTask(fmt.Sprint(*card.Task))
	}
	if card.Question != nil {
		return card.Question.Item.Question
	}
	return locales.FormatNeedsYou()
}

// cardSummary is the approval's one-line explanation under its heading.
func cardSummary(card appstate.Card) string {
	if card.Approval == nil {
		return ""
	}
	summary := strings.TrimSpace(card.Approval.Summary)
	if summary == "" || summary == cardHeading(card) {
		return ""
	}
	return summary
}

// cardLine is what an approval or question event shows in the chat.
func cardLine(event heyaapi.Event) string {
	switch {
	case event.Type == "approval":
		return locales.FormatWaitingApproval()
	case event.Type == "question" && event.Question != nil && event.Question.Kind == "plan":
		return locales.FormatWaitingPlan()
	case event.Type == "question":
		return locales.FormatQuestion()
	default:
		return locales.FormatWaitingAction()
	}
}

// settledLine is what a settled card was about: the approval's summary, with
// its task, or the question. 「heya 等你批准 · 过期没批」 alone did not say what
// was not done.
func settledLine(event heyaapi.Event) string {
	switch {
	case event.Type == "approval" && event.Approval != nil && event.Approval.Summary != "":
		line := oneLine(event.Approval.Summary)
		if task := event.Approval.Task; task != nil && !strings.Contains(line, fmt.Sprintf("#%d", *task)) {
			line = fmt.Sprintf("#%d %s", *task, line)
		}
		return line
	case event.Type == "question" && event.Question != nil && strings.TrimSpace(event.Question.Item.Question) != "":
		return oneLine(event.Question.Item.Question)
	default:
		return cardLine(event)
	}
}

// sessionLine is the divider a new session writes.
func sessionLine(event heyaapi.Event) string {
	switch event.Reason {
	case "new":
		return locales.FormatNewSession()
	case "context":
		return locales.FormatLongSession()
	case "idle":
		return locales.FormatIdleSession()
	default:
		return locales.FormatSession()
	}
}

// commandText is the gray line a command leaves.
func commandText(event heyaapi.Event) string {
	return locales.FormatCommand(event.Text)
}

// timelineLabel names who wrote a task timeline entry (the label above it).
func timelineLabel(kind string) string {
	switch kind {
	case "report":
		return assistantNameText()
	case "heya":
		return assistantNameText()
	case "review":
		return locales.FormatReportReview()
	default:
		return locales.FormatNote()
	}
}

// formatLanguage uses the catalog's source when no language was selected.
func formatLanguage() string {
	return kit.Fallback(i18n.Locale(), locales.Catalog.Source())
}

// glue joins a sentence's words and a name, dropping the space between them
// when both sides there are Chinese characters (「先用 」+「订阅 AI」 →
// 「先用订阅 AI」; 「先用 」+「Claude」 keeps it). The name itself is left as
// written ( 细节普查).
func glue(a, b string) string {
	han := func(r rune) bool { return unicode.Is(unicode.Han, r) }
	ar, br := []rune(a), []rune(b)
	if len(ar) > 1 && ar[len(ar)-1] == ' ' && han(ar[len(ar)-2]) && len(br) > 0 && han(br[0]) {
		return string(ar[:len(ar)-1]) + b
	}
	if len(br) > 1 && br[0] == ' ' && han(br[1]) && len(ar) > 0 && han(ar[len(ar)-1]) {
		return a + string(br[1:])
	}
	return a + b
}

// fillName is a sentence (say, with \x00 where the name goes) around name,
// glued on both sides.
func fillName(say func(string) string, name string) string {
	before, after, _ := strings.Cut(say("\x00"), "\x00")
	return glue(glue(before, name), after)
}

// accountName is an account's name as shown: the names Heya gives a
// subscription when it adds one (「Claude 订阅」, "Claude Subscription")
// in the language shown now, whichever language it was added in, also where
// they are part of a longer name (「ChatGPT 订阅 · 工作号」, 「Claude Code ·
// Claude 订阅 · Opus」); the rest as it is ( 细节普查: Chinese in the
// English page). An owner who named an account so is shown it translated too:
// a name alone cannot tell them apart.
func accountName(label string) string {
	for _, def := range []struct {
		names []string
		say   func() string
	}{
		{[]string{"Claude 订阅", "Claude Subscription", "Claude subscription"}, locales.AccountsClaude},     // l10n:content 后台存下的默认名，拿来比对
		{[]string{"ChatGPT 订阅", "ChatGPT Subscription", "ChatGPT subscription"}, locales.AccountsChatGPT}, // l10n:content 后台存下的默认名，拿来比对
	} {
		for _, name := range def.names {
			if name != def.say() {
				label = strings.ReplaceAll(label, name, def.say())
			}
		}
	}
	// heya says a default name with the one of the language it was added in
	// after it (「ChatGPT 订阅 · ChatGPT Subscription」); once both are said
	// alike, once is enough.
	parts := strings.Split(label, " · ")
	kept := parts[:0]
	for i, part := range parts {
		if i > 0 && part == parts[i-1] {
			continue
		}
		kept = append(kept, part)
	}
	return strings.Join(kept, " · ")
}
