package main

import (
	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
)

// markdownOptions is the App's Markdown look, held by the App and shared by
// every plan, task report and chat reply: one Options keeps the parse of
// each view across frames.
type markdownOptions = markdown.Options

// markdownTheme warms the default Markdown theme, which otherwise takes the
// window theme it is given. Body text is a touch larger than the chrome
// around it, and code, tables and quotes sit on the card colour.
func markdownTheme(t *ui.Theme) *markdown.Theme {
	p := kit.Colors(t.Dark)
	theme := markdown.DefaultTheme(t)
	theme.FontSize = kit.FontBody
	theme.LineHeight = 1.5
	theme.Text = p.Ink
	theme.Muted = p.Ink2
	theme.Strong = p.InkStrong
	theme.Link = p.Accent
	theme.Code = p.Ink
	theme.CodeBackground = p.Card2
	theme.CodeBlockBackground = p.Card2
	theme.CodeBlockBorder = p.Line
	theme.TableBorder = p.Line
	theme.TableHeader = p.Card2
	theme.QuoteBar = p.ButtonLine
	theme.QuoteText = p.Ink2
	theme.Rule = p.Line
	theme.Checkbox = p.Accent
	return theme
}

// markdownView shows text with the App's Markdown look. shared leaves the
// selection to a Selectable container around it, as a conversation's
// message block; otherwise the view selects and copies on its own. The one
// Options is shared, so every view says which: a task report left to
// inherit a conversation's shared selection could not be selected at all
//.
func (a *App) markdownView(c *ui.Context, text string, shared bool) {
	a.md.Theme = markdownTheme(c.Theme())
	a.md.ShareSelection = shared
	markdown.View(c, text, &a.md)
}
