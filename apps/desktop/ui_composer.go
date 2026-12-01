package main

import (
	"strings"

	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// composer is the one input box of the new task form, a task and the main
// chat: a field, and under it the bar of what it goes with and Send.
type composer struct {
	taskId      int64 // Zero for main chat and the new-task form.
	draft       *string
	placeholder string
	minLines    int
	maxLines    int
	autoFocus   bool
	// focus, when it points at true, gives the field the focus once in
	// this frame, though the field is not new.
	focus *bool
	// chips builds the bar's left side: the directory and the agent.
	chips func()
	// working is the round at work: Send reads Queue, as the server queues
	// what comes in meanwhile.
	working bool
	direct  bool // local terminals send immediately rather than queue
	// stop, when set, interrupts the round: an empty field while working
	// shows ■ instead of Send.
	stop func()
	busy bool // a send on its way
	// quiet keeps Send's label while the send is young (see quietly).
	quiet   bool
	enabled bool
	// held takes words but does not send them yet: a friend's Heya still
	// being set up  keeps the first task's words for when it is.
	held bool
	// private asks no model for grey text: a locked task's words.
	private bool
	// suggest, when set, is a reply sent in one click from an empty box
	// while the round is not at work.
	suggest string
	// asks are words sent the same way; built-in labels follow the UI
	// language when drawn (quickReplyLabel).
	asks []quickReply
	// attach adds the paperclip, dropping files and pasting images; send then
	// gets the uploaded IDs, and may have no text.
	attach bool
	send   func(text string, attachments []string)
}

// composerView draws the box. Return (or ⌘↩) sends; Shift+Return is a new
// line, and Return while an input method composes is its own.
func (a *App) composerView(c *ui.Context, spec composer) {
	p := kit.Colors(c.Theme().Dark)
	var files *attachDraft
	ids, uploaded := []string(nil), true
	if spec.attach {
		files = a.attachFor(spec.draft)
		ids, uploaded = files.ready()
	}
	// Words or attachments, every attachment uploaded.
	sendable := func(text string) bool {
		return (strings.TrimSpace(text) != "" || len(ids) > 0) && uploaded && spec.enabled && !spec.busy && !spec.held
	}
	// Keyed by its draft, the box and its field keep the focus and the caret
	// while lines above them come and go (a status line, a note, a pending
	// message), which would otherwise build them anew mid-typing.
	box := ui.Column(c).Key(spec.draft).FillWidth().Radius(kit.RadiusBox).Background(p.Card).Border(1, p.ButtonLine)
	if files != nil {
		for _, path := range box.DroppedFiles() {
			a.addPath(files, path)
		}
	}
	box.Children(func() {
		a.copiedHint(c, p)
		if files != nil {
			a.attachStrip(c, files)
		}
		field := ui.TextArea(c.Key(spec.draft), spec.draft).
			Placeholder(spec.placeholder).
			Lines(spec.minLines, spec.maxLines).
			Background(ui.Color{}).Border(0, ui.Color{}).
			Padding(12, 14, 6, 14).FontSize(kit.FontBody)
		// Consume navigation focus once, after asynchronous task details arrive.
		// Arrow browsing and approval cards keep their own keyboard focus.
		selected := a.focusComposer == a.sel && a.focusComposer != ""
		a.focusComposer = ""
		if spec.focus != nil && *spec.focus {
			*spec.focus = false
			field.Focus()
		} else if selected && spec.enabled && !a.arrowed && a.selCard == "" {
			field.Focus()
		} else if spec.autoFocus && !a.arrowed {
			field.AutoFocus()
		}
		if !spec.enabled {
			field.Disabled(true)
		}
		if files != nil {
			field.OnPaste(func(text string) bool { return text == "" && a.pasted(files) })
		}
		completion := a.composerGhost(c, field, spec)
		field.OnTextKey(func(k ui.TextKey) bool {
			if k.Mods == 0 && (k.Key == ui.KeyTab || k.Key == ui.KeyRight) {
				if text, ok := completion.accept(k.Text()); ok {
					k.SetText(text)
					return true
				}
			}
			if k.Key != ui.KeyEnter || (k.Mods != 0 && k.Mods != ui.Cmd) {
				return false // Shift+Return breaks the line
			}
			// The editor holds what was typed last, ahead of the draft; the
			// draft takes it before the send, and the editor takes back what
			// the send left there (cleared, most often): written to the draft
			// alone, the editor would write its own words over it.
			*spec.draft = k.Text()
			text := strings.TrimSpace(*spec.draft)
			if !sendable(text) {
				return true
			}
			before := *spec.draft
			spec.send(text, ids)
			if *spec.draft != before {
				k.SetText(*spec.draft)
			}
			return true
		})
		ui.Box(c).Height(1).Margin(0, 12).Background(p.Line)
		bar := ui.Row(c).Gap(8).AlignItems(ui.Center).Padding(8, 10, 8, 12)
		// A box too narrow for the chips and the quick replies on one line
		// (three columns, a small window) leaves the replies out rather than
		// push the chips onto a second line ( 细节普查:「默认」掉到第二行):
		// the width they wrapped at is kept, with what the replies took; they
		// come back above that width, or once the chips leave room for them
		// (a chip gone, a shorter model name).
		width := bar.LayoutBounds().W
		tight := a.composerTight
		roomy := width == 0 || tight.draft != spec.draft || width > tight.width
		var chips, words ui.Element
		bar.Children(func() {
			// The chips wrap onto more lines rather than push Send out of a
			// narrow window. words is as wide as they are on one line.
			chips = ui.Row(c).Grow(1).Shrink(1).Basis(0).MinWidth(0).AlignItems(ui.Center)
			chips.Children(func() {
				words = ui.Row(c).Gap(8).Wrap().AlignItems(ui.Center).Shrink(1).MinWidth(0)
				words.Children(func() {
					if files != nil && kit.IconButton(c, iconClip, locales.ComposerAttachFiles()).Disabled(!spec.enabled).Clicked() {
						a.chooseFiles(files)
					}
					if spec.chips != nil {
						spec.chips()
					}
				})
			})
			empty := strings.TrimSpace(*spec.draft) == "" && len(ids) == 0 && (files == nil || len(files.items) == 0)
			// No key hint by Send:.
			if spec.working {
				ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
					a.spinner(c)
					ui.Text(c, locales.ComposerWorking()).FontSize(kit.FontBody).TextColor(p.Ink2)
				})
			}
			asksW := float32(0)
			for _, ask := range spec.asks {
				if !roomy || !empty {
					continue
				}
				label := quickReplyLabel(ask)
				reply := kit.OutlineButton(c, label).Label(label).Disabled(!spec.enabled || spec.busy).Tooltip(locales.ComposerSendWords(ask.text))
				if w := reply.LayoutBounds().W; w > 0 {
					asksW += w + 8 // with the bar's gap
				}
				if reply.Clicked() {
					field.Focus()
					spec.send(ask.text, nil)
				}
			}
			// Decided on the last frame's layout, the chips' and the
			// replies' alike.
			switch {
			case roomy && width > 0 && asksW > 0 && words.LayoutBounds().H > composerLineH:
				a.composerTight = composerTightness{spec.draft, width, asksW}
				c.After(0) // draw again without them
			case !roomy && words.LayoutBounds().H <= composerLineH && tight.asks > 0 &&
				chips.LayoutBounds().W-words.LayoutBounds().W > tight.asks:
				a.composerTight = composerTightness{}
				c.After(0) // room again: draw them
			}
			if spec.suggest != "" && empty {
				label := locales.ComposerSuggested()
				if kit.OutlineButton(c, label).Label(label).Disabled(!spec.enabled || spec.busy).
					Tooltip(locales.ComposerSendWords(spec.suggest)).Clicked() {
					field.Focus()
					spec.send(spec.suggest, nil)
				}
			}
			// The quick replies stay while it works.
			if spec.working && empty && spec.stop != nil {
				stop := ui.ButtonBase(c).Label(locales.ComposerInterrupt()).Tooltip(locales.ComposerInterruptTurn()).
					Size(32, 32).Radius(kit.RadiusControl).Background(p.Accent).Disabled(!spec.enabled || spec.busy)
				stop.Children(func() {
					ui.Box(c).Size(10, 10).Radius(2).Background(p.OnAccent).Margin(ui.Auto)
				})
				// One spinner is enough: Working already turns, and the button
				// is off while an action is on its way (				// 「这里怎么有两个 loading」).
				if stop.Clicked() {
					spec.stop()
				}
				return
			}
			label := locales.ComposerSend()
			if spec.working && !spec.direct {
				label = locales.ComposerQueue()
			}
			if spec.busy && !spec.quiet {
				label = locales.ComposerSending()
			}
			if kit.PrimaryButton(c, label).Label(label).Disabled(!sendable(*spec.draft)).Clicked() {
				// Return the caret now, not when the request completes: by then
				// the owner may have moved to another control or conversation.
				field.Focus()
				spec.send(strings.TrimSpace(*spec.draft), ids)
			}
		})
	})
}

// composerTightness is a box's bottom bar too narrow for its chips and
// quick replies on one line: the box, by its draft, and the width.
type composerTightness struct {
	draft *string
	width float32
	asks  float32 // what the quick replies took on the bar
}

// composerLineH is the most one line of the bar's chips is high.
const composerLineH = 40

// copiedHint is Copied on the box's top right corner, just above it, for a
// moment after a selection was copied (「提示在输入框右上角
// 就可以了」: a toast at the bottom of the window covered the box).
func (a *App) copiedHint(c *ui.Context, p kit.Palette) {
	left := copiedShown - c.Now().Sub(a.copiedAt)
	if a.copiedAt.IsZero() || left <= 0 {
		return
	}
	c.After(left)
	// A small chip with a tick, not loose words over the box ( 细节普查).
	ui.Row(c).Gap(4).AlignItems(ui.Center).Padding(2, 8).Radius(kit.RadiusControl).Background(p.Card).Border(1, p.Line).
		Attach(ui.AnchorTopRight, ui.AnchorBottomRight).Bottom(6).Right(4).Children(func() {
		ui.Icon(c, kit.IconCheck).FontSize(11).TextColor(p.Online)
		ui.Text(c, locales.CommonCopied()).FontSize(kit.FontCaption).TextColor(p.Ink2).Unselectable()
	})
}

// fixedChip is what a task or the chat already goes with: shown, not chosen.
func fixedChip(c *ui.Context, icon *ui.SVG, text string, mono bool) ui.Element {
	return tintedChip(c, icon, text, mono, kit.Colors(c.Theme().Dark).Ink3)
}

// tintedChip is a fixedChip in a color of its own: red for a model Opus's
// safeguards put in, which the owner should not miss.
func tintedChip(c *ui.Context, icon *ui.SVG, text string, mono bool, color ui.Color) ui.Element {
	// Small and with no box.
	return ui.Row(c).Gap(4).AlignItems(ui.Center).Padding(3, 2).Children(func() {
		if icon != nil {
			ui.Icon(c, icon).FontSize(11).TextColor(color)
		}
		label := ui.Text(c, text).FontSize(kit.FontCaption).TextColor(color).SingleLine().MaxWidth(220)
		if mono {
			label.Font("monospace")
		}
	})
}

// chipButton is the outlined control shared by dropdowns and task undo.
func chipButton(c *ui.Context, icon *ui.SVG, text string, dropdown, disabled bool) ui.Element {
	p := kit.Colors(c.Theme().Dark)
	chip := ui.ButtonBase(c).Label(text).Padding(6, 9).Radius(kit.RadiusControl).Border(1, p.ButtonLine).
		Gap(5).Disabled(disabled)
	if chip.Hovered() && !disabled {
		chip.Background(p.Card2)
	}
	chip.Children(func() {
		if icon != nil {
			ui.Icon(c, icon).FontSize(12).TextColor(p.Ink2)
		}
		ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Ink).SingleLine().MaxWidth(220)
		if dropdown {
			ui.Icon(c, iconChevronDown).FontSize(12).TextColor(p.Ink3)
		}
	})
	return chip
}

// menuChip is a chip that opens a short menu of choices under it.
func menuChip(c *ui.Context, icon *ui.SVG, text string, open *bool, tip string, items func()) {
	chip := chipButton(c, icon, text, true, false).Tooltip(tip)
	if chip.Clicked() {
		*open = !*open
	}
	kit.ChipMenu(c, chip, open, items)
}

// menuField is one row of the new task's options card: what the
// option is on the left, the choice and ⌄ on the right; the whole row opens
// its menu.
func menuField(c *ui.Context, icon *ui.SVG, label, value string, mono bool, open *bool, tip string, items func()) {
	p := kit.Colors(c.Theme().Dark)
	// Read out (and found by tests) as 「模型 · Opus 5.5」.
	row := kit.InsetRing(ui.ButtonBase(c).FillWidth().Padding(9, 12).Radius(7).Tooltip(tip).Label(label+" · "+value), 2)
	if *open || row.Hovered() {
		row.Background(p.Hover)
	}
	row.Children(func() {
		ui.Row(c).Gap(10).AlignItems(ui.Center).Grow(1).Children(func() {
			optionLabel(c, icon, label)
			v := ui.Text(c, value).FontSize(kit.FontBody).TextColor(p.Ink).SingleLine().Shrink(1).MinWidth(0).MaxWidth(340)
			if mono {
				v.Font("monospace")
			}
			ui.Text(c, "⌄").FontSize(kit.FontCaption).TextColor(p.Ink3)
		})
	})
	if row.Clicked() {
		*open = !*open
	}
	kit.ChipMenu(c, row, open, items)
}

// optionLabel is the left of an option row: its icon and what it is.
func optionLabel(c *ui.Context, icon *ui.SVG, label string) {
	p := kit.Colors(c.Theme().Dark)
	// The label keeps its width; a long value shortens instead.
	ui.Row(c).Gap(9).AlignItems(ui.Center).Grow(1).Shrink(0).MinWidth(100).Children(func() {
		ui.Row(c).Width(16).Justify(ui.Center).Children(func() {
			if icon != nil {
				ui.Icon(c, icon).FontSize(13).TextColor(p.Ink3)
			}
		})
		ui.Text(c, label).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine()
	})
}

// menuHeading is a quiet title over some of a menu's items.
func menuHeading(c *ui.Context, text string) {
	ui.Text(c, text).FontSize(kit.FontCaption).TextColor(kit.Colors(c.Theme().Dark).Ink3).Padding(6, 9, 2, 9)
}

// menuItem is one choice: its name, and a quiet note after it.
func menuItem(c *ui.Context, text, note string, mono, chosen bool) bool {
	p := kit.Colors(c.Theme().Dark)
	// Sized as the context menus are (internal/ui/kit/menu.go).
	row := kit.InsetRing(ui.ButtonBase(c).FillWidth().Padding(3, 9).Radius(5), 4)
	if chosen {
		row.Background(p.AccentSoft)
	} else if row.Hovered() {
		row.Background(p.Hover)
	}
	row.Children(func() {
		ui.Row(c).Gap(10).AlignItems(ui.Baseline).Grow(1).Children(func() {
			label := ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Ink).SingleLine().Grow(1)
			if mono {
				label.Font("monospace")
			}
			if note != "" {
				ui.Text(c, note).FontSize(kit.FontCaption).TextColor(p.Ink3)
			}
		})
	})
	return row.Clicked()
}

// menuItemOff is a choice that cannot be made now, greyed, with why.
func menuItemOff(c *ui.Context, text, note string) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).FillWidth().Padding(3, 9).Gap(10).AlignItems(ui.Baseline).Children(func() {
		ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Ink3).SingleLine().Grow(1)
		if note != "" {
			ui.Text(c, note).FontSize(kit.FontCaption).TextColor(p.Ink3)
		}
	})
}

// menuItemOffBelow is menuItemOff with a long why under the choice, for a narrow column.
func menuItemOffBelow(c *ui.Context, text, note string) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).FillWidth().Padding(3, 9).Gap(1).Children(func() {
		ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Ink3).SingleLine()
		ui.Text(c, note).FontSize(kit.FontCaption).TextColor(p.Ink3)
	})
}

func menuRule(c *ui.Context) {
	ui.Box(c).Height(1).Margin(5, 9).Background(kit.Colors(c.Theme().Dark).Line)
}

// quickReplyLabel resolves the built-in replies at draw time. The sent words
// remain the caller's content; custom replies keep their own label.
func quickReplyLabel(ask quickReply) string {
	switch ask.text {
	case "继续": // l10n:content 匹配 ui_tasks.go 内置快捷回复的消息内容
		return locales.ComposerContinue()
	case "怎么样了": // l10n:content 匹配 ui_tasks.go 内置快捷回复的消息内容
		return locales.ComposerProgress()
	case chineseAsk:
		return locales.ComposerChinese()
	}
	return ask.label
}
