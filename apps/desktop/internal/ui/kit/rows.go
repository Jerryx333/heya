package kit

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/egoist/mygo/ui"
)

// ErrorRow is a failure on a red ground (统一规范版: the task page's, Settings'
// and first use's one kind): the words before the first colon, when short,
// as its title, the rest, often the tool's own, under it; both can be
// selected and copied.
func ErrorRow(c *ui.Context, message string) { ErrorRowWith(c, message, "", nil) }

// ErrorRowWith is an ErrorRow with a quiet note under its words (what stayed
// as it was) and a way out at its end (重试), each when given ( 细节普查:
// every page's and section's failure is this one row).
func ErrorRowWith(c *ui.Context, message, note string, end func()) {
	p := Colors(c.Theme().Dark)
	title, detail := ErrorParts(message)
	ui.Row(c).FillWidth().Gap(10).Padding(10, 12).Radius(RadiusControl).
		Background(p.Danger.Alpha(0.08)).Border(1, p.Danger.Alpha(0.3)).Children(func() {
		ui.Box(c).Size(16, 16).Radius(8).Border(1.5, p.Danger).Margin(1, 0, 0, 0).Shrink(0).Children(func() {
			ui.Text(c, "!").FontSize(FontCaption).Bold().TextColor(p.Danger).Margin(ui.Auto) // l10n:content 图标
		})
		ui.Column(c).Gap(3).Grow(1).Shrink(1).Children(func() {
			ui.Text(c, title).FontSize(FontBody).FontWeight(600).TextColor(p.Danger).LineHeight(1.4).Pretty().Selectable()
			if detail != "" {
				ui.Text(c, detail).FontSize(FontBody).TextColor(p.Ink2).LineHeight(1.45).Pretty().Selectable()
			}
			if note != "" {
				ui.Text(c, note).FontSize(FontBody).TextColor(p.Ink2).LineHeight(1.45).Pretty()
			}
		})
		if end != nil {
			ui.Row(c).Shrink(0).Gap(8).AlignItems(ui.Center).AlignSelf(ui.Center).Children(end)
		}
	})
}

// ErrorParts splits a failure at its first colon when what comes before it
// is a short title (「Claude Code 没装上：npm ERR! …」); else it is all title.
func ErrorParts(message string) (title, detail string) {
	message = strings.TrimSpace(message)
	for from := 0; from < len(message); {
		at, width := -1, 0
		for _, sep := range []string{"：", ": "} {
			if i := strings.Index(message[from:], sep); i >= 0 && (at < 0 || from+i < at) {
				at, width = from+i, len(sep)
			}
		}
		if at <= 0 || utf8.RuneCountInString(message[:at]) > 32 {
			break
		}
		// 12：30 or 1：2 is a time or a ratio, not a title's end: look on.
		before, _ := utf8.DecodeLastRuneInString(message[:at])
		after, _ := utf8.DecodeRuneInString(message[at+width:])
		if unicode.IsDigit(before) && unicode.IsDigit(after) {
			from = at + width
			continue
		}
		if rest := strings.TrimSpace(message[at+width:]); rest != "" {
			return message[:at], rest
		}
		break
	}
	return message, ""
}

func Fallback(value, other string) string {
	if value == "" {
		return other
	}
	return value
}
