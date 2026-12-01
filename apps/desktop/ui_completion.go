package main

import (
	"context"
	"strings"
	"time"

	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

// suggestDelay is the pause in typing before the model is asked; tests set 0.
var suggestDelay = 300 * time.Millisecond

type composerCompletion struct {
	completionState
	scroll ui.ScrollState
}

func (a *App) completionFor(draft *string) *composerCompletion {
	if a.completions == nil {
		a.completions = map[*string]*composerCompletion{}
	}
	if a.completions[draft] == nil {
		a.completions[draft] = &composerCompletion{}
	}
	return a.completions[draft]
}

// askGuess asks the model how text goes on once typing pauses. A newer
// draft cancels the wait or the question; an answer for an old draft still
// shows while the owner types along it.
func (a *App) askGuess(s *composerCompletion, text string, taskId int64) {
	s.asked = text
	if a.guessCancel != nil {
		a.guessCancel()
	}
	if a.state == nil {
		return
	}
	ctx, cancel := context.WithTimeout(a.context(), 15*time.Second)
	a.guessCancel = cancel
	a.run(func() {
		defer cancel()
		select {
		case <-ctx.Done():
			return
		case <-time.After(suggestDelay):
		}
		suffix, err := a.state.Suggest(ctx, text, taskId)
		if err != nil || suffix == "" {
			return
		}
		a.uiUpdate(func() {
			if s.asked == text {
				s.guessFor, s.guess = text, suffix
			}
		})
	})
}

// Elements are read only during construction. OnTextKey runs between frames
// and uses plain state, never an expired ui.Element.
func (a *App) composerGhost(c *ui.Context, field ui.Element, spec composer) *composerCompletion {
	s := a.completionFor(spec.draft)
	field.TrackScroll(&s.scroll)
	if s.accepted {
		field.SetTextSelection(s.caret, s.caret)
		s.accepted = false
	}
	start, end := field.TextSelection()
	composing := field.Composing()
	s.update(&a.completionHistory, *spec.draft, start, end, composing, spec.enabled && !spec.busy && field.Focused(), a.now())
	if s.wantsGuess() && !spec.private {
		a.askGuess(s, *spec.draft, spec.taskId)
	}
	// Shortcut runs during the build, where marked text and selection are
	// current. Esc closes menus, then ghost text, then leaves the field.
	if strings.TrimSpace(*spec.draft) != "" || composing {
		field.OnShortcut(0, ui.KeyEscape, func() {
			if composing || a.closeMenus() {
				return
			}
			if s.suffix != "" {
				s.dismissed, s.suffix = true, ""
				return
			}
			a.blur.Focus(c)
		})
	}
	if s.suffix != "" {
		text, suffix := s.text, strings.SplitN(s.suffix, "\n", 2)[0]
		font := ui.Font{Family: c.Theme().Font, Size: kit.FontBody} // the composer field's size: the suffix sits on its line
		color := kit.Colors(c.Theme().Dark).Ink2
		field.DrawOver(func(p *ui.Painter, r ui.Rect) {
			// Same content box, wrapping and scroll position as TextArea. The
			// whole text is laid out as it would be once accepted, and drawn
			// only right of the caret and on the lines below it, where the
			// suffix wraps on like the rest of the text.
			width := max(1, r.W-28)
			whole := ui.ShapeText(text+suffix, font, width)
			caret := whole.Caret(ui.UTF16Len(text))
			x, y := r.X+14, r.Y+12-s.scroll.Y
			line := ui.Rect{X: x + caret.X + 1, Y: y + caret.Y, W: max(0, r.X+r.W-14-x-caret.X-1), H: caret.H}
			below := ui.Rect{X: r.X, Y: y + caret.Y + caret.H, W: r.W, H: max(0, r.Y+r.H-(y+caret.Y+caret.H))}
			p.Clip(r, 0, func() {
				p.Clip(line, 0, func() { p.TextLayout(whole, x, y, color) })
				p.Clip(below, 0, func() { p.TextLayout(whole, x, y, color) })
			})
		})
	}
	return s
}
