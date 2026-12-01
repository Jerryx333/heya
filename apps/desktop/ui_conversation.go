package main

import (
	"cmp"
	"context"
	"fmt"
	stdimage "image"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// A session's conversation (docs/design.md「会话详情改成对话」) as blocks:
// one of the owner's messages, one reply, or the commands run or the
// thinking in a row, which fold into one line each.
type conversationBlock struct {
	role     string // owner, agent, command, note, thinking
	messages []heyaapi.SessionMessage
	// stamp is the time under a reply: the last one before the owner speaks.
	stamp bool
}

func conversationBlocks(messages []heyaapi.SessionMessage) []conversationBlock {
	var blocks []conversationBlock
	for i := 0; i < len(messages); {
		j := i + 1
		if role := messages[i].Role; role == "command" || role == "thinking" {
			for j < len(messages) && messages[j].Role == role {
				j++
			}
		}
		blocks = append(blocks, conversationBlock{role: messages[i].Role, messages: messages[i:j]})
		i = j
	}
	for i := range blocks {
		if blocks[i].role != "agent" {
			continue
		}
		next := i + 1
		for next < len(blocks) && (blocks[next].role == "command" || blocks[next].role == "note" || blocks[next].role == "thinking") {
			next++
		}
		blocks[i].stamp = next == len(blocks) || blocks[next].role == "owner"
	}
	return blocks
}

// sessionConversation is the conversation as a list that follows its end, as
// the main chat does: the owner's words on the right in the chat's bubble,
// replies as Markdown on the left.
func (a *App) sessionConversation(c *ui.Context, id string, messages []heyaapi.SessionMessage) ui.Element {
	blocks := conversationBlocks(messages)
	a.sessionList.Key = func(i int) any {
		first := blocks[i].messages[0]
		return fmt.Sprintf("%s:%d:%d", blocks[i].role, first.At, first.Seq)
	}
	a.sessionList.FollowEnd = true
	a.sessionList.FollowAnimation = &ui.Smooth
	// The block a search result opened, scrolled to once and ringed.
	ring := -1
	for i, block := range blocks {
		for _, message := range block.messages {
			at, block := i, block
			if a.findRings(sessionSel(id), message.At, "", message.Seq, func() {
				// Commands found open, so the match shows.
				if block.role == "command" {
					first := block.messages[0]
					a.commandsOpen[fmt.Sprintf("%d:%d", first.At, first.Seq)] = true
				}
				a.sessionList.ScrollTo(at, ui.Center)
			}) {
				ring = i
			}
		}
	}
	p := kit.Colors(c.Theme().Dark)
	// The right padding keeps the scroll bar off the owner's bubbles.
	return ui.List(c, &a.sessionList, len(blocks), func(i int) {
		ringed(ui.Column(c).FillWidth().MaxWidth(760).Margin(0, ui.Auto).Padding(9, 0), p, i == ring).Children(func() {
			a.conversationBlockView(c, id, blocks[i])
		})
	}).Padding(0, 16, 0, 4)
}

func (a *App) conversationBlockView(c *ui.Context, id string, block conversationBlock) {
	p := kit.Colors(c.Theme().Dark)
	first := block.messages[0]
	switch block.role {
	case "owner":
		body, paths := splitAttached(a.sessionFiles, first.Text)
		quote, body := splitQuote(body)
		a.messageBlock(c, id, first, body, func() {
			a.sessionBubble(c, clockText(first.At), "", quote, body, func() {
				a.attachedFiles(c, paths)
				if first.Ref != "" && first.Images > 0 {
					a.pastedImages(c, id, first)
				}
			})
		})
	case "note":
		// Something Claude Code noted itself, such as a background task done.
		a.textBlock(c, fmt.Sprintf("%s/%d:%d", id, first.At, first.Seq), ui.Column(c).FillWidth(), first.Text, func() {
			ui.Text(c, first.Text).FontSize(kit.FontBody).TextColor(p.Ink3).LineHeight(1.4).Pretty()
		})
	case "thinking":
		// The model's thinking, one Thinking line until opened (		// 「思考过程支持展开」), then its words, muted, behind a rule.
		key := fmt.Sprintf("thinking:%d:%d", first.At, first.Seq)
		open := a.commandsOpen[key]
		fold := ui.ButtonBase(c).Label(locales.ConversationThinking()).AlignSelf(ui.Start).Children(func() {
			ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
				ui.Text(c, locales.ConversationThinking()).FontSize(kit.FontBody).TextColor(p.Ink3)
				ui.Text(c, kit.FoldChevron(open)).FontSize(kit.FontBody).TextColor(p.Ink3)
			})
		})
		if fold.Clicked() {
			a.commandsOpen[key] = !open
		}
		if open {
			thought := ui.Column(c).Gap(8).FillWidth().Margin(6, 0, 0, 0).Padding(2, 0, 2, 12).BorderWidth(0, 0, 0, 2).BorderColor(p.Line)
			a.textBlock(c, id+"/"+key, thought, joinTexts(block.messages, "", "\n\n"), func() {
				for _, message := range block.messages {
					ui.Text(c, message.Text).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.45).Pretty()
				}
			})
		}
	case "command":
		key := fmt.Sprintf("%d:%d", first.At, first.Seq)
		open := a.commandsOpen[key]
		label := locales.ConversationCommands(len(block.messages))
		fold := ui.ButtonBase(c).Label(label).AlignSelf(ui.Start).Children(func() {
			ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
				ui.Icon(c, kit.IconTerminal).FontSize(12).TextColor(p.Ink3)
				ui.Text(c, locales.ConversationRanCommands(len(block.messages))).FontSize(kit.FontBody).TextColor(p.Ink3)
				ui.Text(c, kit.FoldChevron(open)).FontSize(kit.FontBody).TextColor(p.Ink3)
			})
		})
		if fold.Clicked() {
			a.commandsOpen[key] = !open
		}
		if open {
			commands := ui.Column(c).Gap(4).FillWidth().Margin(6, 0, 0, 0).Padding(8, 12).Radius(kit.RadiusBox).Background(p.Card)
			a.textBlock(c, id+"/commands:"+key, commands, joinTexts(block.messages, "$ ", "\n"), func() {
				for _, command := range block.messages {
					ui.Text(c, "$ "+command.Text).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink2)
				}
			})
		}
	default:
		a.messageBlock(c, id, first, first.Text, func() {
			a.markdownView(c, first.Text, true)
			if block.stamp {
				ui.Text(c, clockText(first.At)).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink3).Unselectable()
			}
		})
	}
}

// foldChevron is a folded line's mark: › shut, ⌄ open.
// joinTexts is the words of messages shown one under another, each after
// prefix.
func joinTexts(messages []heyaapi.SessionMessage, prefix, sep string) string {
	texts := make([]string, len(messages))
	for i, message := range messages {
		texts[i] = prefix + message.Text
	}
	return strings.Join(texts, sep)
}

// messageBlock is one message of the conversation, its text selectable as
// one: a selection copies itself once it settles (// 「支持选择就复制到剪切板」), with Copy on the context menu.
// Nothing shows on hover, so the list never moves under the
// pointer.
func (a *App) messageBlock(c *ui.Context, id string, message heyaapi.SessionMessage, text string, children func()) {
	key := fmt.Sprintf("%s/%d:%d", id, message.At, message.Seq)
	block := ui.Column(c).Key(key).Gap(4).FillWidth().Selectable()
	kit.MenuOn(c, block, func(m *kit.Menu) {
		a.copyItem(c, m, block, text)
	})
	block.Children(children)
	a.copySettled(c, key, block)
}

// textBlock is text other than a session's message — a note, the commands
// run, the last reply, the terminal's screen, the main chat's and a task's
// messages — selectable as one block that copies itself as a message does,
// with Copy on its context menu (:
// only messages copied themselves, the rest needed ⌘C). text is all its words,
// for Copy All.
func (a *App) textBlock(c *ui.Context, key string, block ui.Element, text string, children func()) ui.Element {
	kit.MenuOn(c, block.Key(key).Selectable(), func(m *kit.Menu) { a.copyItem(c, m, block, text) })
	block.Children(children)
	a.copySettled(c, key, block)
	return block
}

// replyBlock is a report's textBlock whose context menu answers it (// 「mac 回复块支持右键回复…支持选中后回复」, in place of a Reply
// button under each): Reply answers all of it, Reply to Selection only what
// is selected in it.
func (a *App) replyBlock(c *ui.Context, key string, block ui.Element, text string, answer func(quote string), children func()) {
	kit.MenuOn(c, block.Key(key).Selectable(), func(m *kit.Menu) {
		if m.Item(locales.ConversationReply()).Chosen() {
			m.AfterClose(func() { answer("") })
		}
		if quote := strings.TrimSpace(selectionText(block.SelectedTexts())); quote != "" {
			if m.Item(locales.ConversationReplySelection()).Chosen() {
				m.AfterClose(func() { answer(quote) })
			}
		}
		m.Separator()
		a.copyItem(c, m, block, text)
	})
	block.Children(children)
	a.copySettled(c, key, block)
}

// copyItem ends a block's context menu: Copy with words selected in it, Copy
// All without, which copies text, all of it (「copy 为啥禁用
// 了？」: the editing items' Copy was off until something was selected, and
// Select All only led to it).
func (a *App) copyItem(c *ui.Context, m *kit.Menu, block ui.Element, text string) {
	label, words := locales.CommonCopy(), strings.TrimSpace(selectionText(block.SelectedTexts()))
	if words == "" {
		label, words = locales.ConversationCopyAll(), strings.TrimSpace(text)
	}
	if m.Item(label).Disabled(words == "").Chosen() {
		c.WriteClipboard(words)
		a.copiedAt = c.Now()
		c.After(0)
	}
}

// copySettled puts block's selection on the clipboard once it settles and
// says Copied over the box (copiedHint), as nothing else shows it was. A selection is told by where
// it lies, not by its words: the terminal's lines change under one held
// still, and are not copied again each read.
func (a *App) copySettled(c *ui.Context, key string, block ui.Element) {
	parts := block.SelectedTexts()
	selected, span := selectionText(parts), selectionSpan(parts)
	switch {
	case selected == "":
		if a.copiedFrom == key {
			a.copiedFrom, a.copied = "", ""
		}
		if a.selecting.key == key {
			a.selecting = pendingCopy{}
		}
	case a.copiedFrom == key && a.copied == span:
	case a.selecting.key != key || a.selecting.span != span:
		// Still moving, as while dragging: wait for it to settle.
		a.selecting = pendingCopy{key, span, c.Now()}
		c.After(selectionSettle)
	case c.Now().Sub(a.selecting.since) >= selectionSettle:
		c.WriteClipboard(selected)
		a.copiedAt = c.Now()
		c.After(0) // the box may be built before the block, this frame
		a.copiedFrom, a.copied = key, span
		a.selecting = pendingCopy{}
	default:
		c.After(selectionSettle - c.Now().Sub(a.selecting.since))
	}
}

// selectionSettle is how long a selection stays as it is before it is
// copied, so a drag copies once, where it ends.
const selectionSettle = 300 * time.Millisecond

// copiedShown is how long Copied shows.
const copiedShown = 1500 * time.Millisecond

// pendingCopy is a selection waiting to settle.
type pendingCopy struct {
	key, span string
	since     time.Time
}

// selectionSpan is where a selection lies: each paragraph's and the runes
// of it held.
func selectionSpan(parts []ui.SelectedText) string {
	var b strings.Builder
	for _, part := range parts {
		fmt.Fprintf(&b, "%d:%d-%d;", part.ID, part.Start, part.End)
	}
	return b.String()
}

// selectionText joins what a selection holds of each paragraph, as Copy does.
func selectionText(parts []ui.SelectedText) string {
	var lines []string
	for _, part := range parts {
		runes := []rune(part.Text)
		start, end := max(0, part.Start), min(len(runes), part.End)
		if start < end {
			lines = append(lines, string(runes[start:end]))
		}
	}
	return strings.Join(lines, "\n")
}

// sessionBubble is the owner's message: the quote it replies to, the words
// and what it carried, in one bubble.
func (a *App) sessionBubble(c *ui.Context, at, status, quote, text string, files func()) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Gap(8).Justify(ui.End).Children(func() {
		ui.Column(c).Gap(3).MaxWidth(520).AlignItems(ui.End).Children(func() {
			ui.Row(c).Gap(6).AlignItems(ui.Center).Unselectable().Children(func() {
				if at != "" {
					ui.Text(c, at).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink2)
				}
				if status != "" {
					ui.Text(c, status).FontSize(kit.FontCaption).TextColor(p.Ink2)
				}
			})
			ui.Column(c).Gap(8).Padding(8, 12).Radius(kit.RadiusBox).Background(p.Sand).Border(1, p.Line).Children(func() {
				if quote != "" {
					quoteView(c, quote, p)
				}
				// Pictures first, the words under them.
				ui.Row(c).Gap(8).Wrap().Children(files)
				if text != "" {
					ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.4).Pretty()
				}
			})
		})
	})
}

// quoteLimit is how much of a message a reply carries.
const quoteLimit = 600

// quoteView is a quoted message: muted, a few lines.
func quoteView(c *ui.Context, text string, p kit.Palette) ui.Element {
	return ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.35).MaxLines(3).
		Padding(6, 10).Radius(kit.RadiusControl).Background(p.Card).Border(1, p.Line)
}

// withQuote puts the message replied to before the words, as a Markdown
// quote the agent reads as one, at most quoteLimit characters of it.
func withQuote(quote, text string) string {
	quote = strings.TrimSpace(quote)
	if quote == "" {
		return text
	}
	if runes := []rune(quote); len(runes) > quoteLimit {
		quote = string(runes[:quoteLimit]) + "…"
	}
	lines := strings.Split(quote, "\n")
	for i, line := range lines {
		lines[i] = strings.TrimRight("> "+line, " ")
	}
	return strings.Join(lines, "\n") + "\n\n" + text
}

// splitQuote takes a reply's quote back off the top of a message.
func splitQuote(text string) (string, string) {
	if !strings.HasPrefix(text, ">") {
		return "", text
	}
	lines := strings.Split(text, "\n")
	var quote []string
	i := 0
	for ; i < len(lines) && strings.HasPrefix(lines[i], ">"); i++ {
		quote = append(quote, strings.TrimPrefix(strings.TrimPrefix(lines[i], ">"), " "))
	}
	return strings.Join(quote, "\n"), strings.TrimSpace(strings.Join(lines[i:], "\n"))
}

// sessionImage is one pasted image: loading, its thumbnail, or failed for
// good; load reads the picture again to show it large.
type sessionImage struct {
	bitmap *ui.Bitmap
	failed bool
	load   func(context.Context) ([]byte, error)
	// box is the pixels its thumbnail keeps, when not a pasted image's:
	// with X 0, Y is its shorter side (messageThumbBox).
	box stdimage.Point
	// used is the frame that last showed it (App.imageFrame).
	used uint64
}

// thumbBudget is the most the thumbnails keep in all (//): past it, those shown longest ago go, to load again if shown.
const thumbBudget = 48 << 20

// touch marks image shown in this frame, and returns it.
func (a *App) touch(image *sessionImage) *sessionImage {
	image.used = a.imageFrame
	return image
}

// trimImages lets the thumbnails shown longest ago go while all of them
// keep more than thumbBudget; those this frame shows stay.
func (a *App) trimImages() {
	type kept struct {
		images map[string]*sessionImage
		key    string
		image  *sessionImage
	}
	var all []kept
	total := 0
	for _, images := range []map[string]*sessionImage{a.attachmentThumbs, a.sessionImages} {
		for key, image := range images {
			if image.bitmap != nil {
				w, h := image.bitmap.Size()
				total += w * h * 4
				all = append(all, kept{images, key, image})
			}
		}
	}
	if total <= thumbBudget {
		return
	}
	slices.SortFunc(all, func(x, y kept) int { return cmp.Compare(x.image.used, y.image.used) })
	for _, k := range all {
		if total <= thumbBudget || k.image.used >= a.imageFrame {
			return
		}
		w, h := k.image.bitmap.Size()
		total -= w * h * 4
		delete(k.images, k.key)
	}
}

// loadThumb reads image's picture off the main thread and keeps its
// thumbnail, or that it failed.
func (a *App) loadThumb(image *sessionImage) {
	ctx := a.context()
	a.run(func() {
		data, err := image.load(ctx)
		var bitmap *ui.Bitmap
		switch {
		case err != nil:
		case image.box.X == 0 && image.box.Y > 0:
			bitmap, err = queuedThumbnailShort(data, image.box.Y, messageThumbPixels)
		case image.box != (stdimage.Point{}):
			bitmap, err = queuedThumbnailIn(data, image.box.X, image.box.Y)
		default:
			bitmap, err = queuedThumbnail(data)
		}
		a.uiUpdate(func() {
			image.bitmap, image.failed = bitmap, err != nil
			a.trimImages()
		})
	})
}

// showImage shows a picture large: its thumbnail at once, then the picture
// itself, read again with load and decoded at full size, unless the view
// closed or moved to another meanwhile.
func (a *App) showImage(thumb *ui.Bitmap, load func(context.Context) ([]byte, error)) {
	a.imageSet, a.imageAt = nil, 0
	a.imageShown, a.imageOpen, a.imageLoad, a.imageZoom = thumb, true, load, imageZoom{}
	a.loadFullImage()
}

// showImages shows set[at] large, with ← → and the bar's ‹ › stepping to
// the others of set.
func (a *App) showImages(set []*sessionImage, at int) {
	image := set[at]
	a.showImage(image.bitmap, image.load)
	if len(set) > 1 {
		a.imageSet, a.imageAt = set, at
	}
}

// stepImage shows the picture by of the set from the one shown, if there
// is one there; at an end it stays.
func (a *App) stepImage(by int) {
	at := a.imageAt + by
	if at < 0 || at >= len(a.imageSet) {
		return
	}
	set := a.imageSet
	a.showImages(set, at)
}

// loadFullImage reads the picture shown large again at full size, saying
// so while it loads and when it failed: shown on as its thumbnail, it
// read as blurred.
func (a *App) loadFullImage() {
	thumb, load := a.imageShown, a.imageLoad
	if load == nil {
		a.imageFull = imageFullDone
		return
	}
	a.imageFull = imageFullLoading
	a.imageRequest++
	request := a.imageRequest
	ctx := a.context()
	a.run(func() {
		data, err := load(ctx)
		var full *ui.Bitmap
		if err == nil {
			full, err = ui.DecodeBitmap(data)
		}
		if err != nil {
			a.log.Warn("full image", "err", err)
		}
		a.uiUpdate(func() {
			// Closed, or opened again since: the answer is another's.
			if !a.imageOpen || a.imageRequest != request || a.imageShown != thumb {
				return
			}
			if err != nil {
				a.imageFull = imageFullFailed
				return
			}
			// Zoomed on the thumbnail, the full picture keeps its size.
			if a.imageZoom.scale != 0 && thumb != nil {
				tw, _ := thumb.Size()
				fw, _ := full.Size()
				a.imageZoom.scale *= float32(tw) / float32(max(fw, 1))
			}
			a.imageShown, a.imageFull = full, imageFullDone
		})
	})
}

// pastedImages shows the owner's pasted images in the bubble, fetched
// once each; a click shows one large.
func (a *App) pastedImages(c *ui.Context, id string, message heyaapi.SessionMessage) {
	p := kit.Colors(c.Theme().Dark)
	set := make([]*sessionImage, message.Images)
	for n := range set {
		key := fmt.Sprintf("%s/%d", message.Ref, n)
		image := a.sessionImages[key]
		if image == nil {
			ref := message.Ref
			image = &sessionImage{load: func(ctx context.Context) ([]byte, error) { return a.state.SessionImage(ctx, id, ref, n) }}
			a.sessionImages[key] = image
			a.loadThumb(image)
		}
		set[n] = a.touch(image)
	}
	for n, image := range set {
		label := locales.ConversationImageNumber(n + 1)
		if image.bitmap == nil {
			text := locales.CommonLoading()
			if image.failed {
				text = locales.ConversationImage()
			}
			ui.Text(c, text).FontSize(kit.FontCaption).TextColor(p.Ink3).Padding(14, 18).Radius(kit.RadiusBox).Border(1, p.Line)
			continue
		}
		thumb := ui.ButtonBase(c).Label(locales.ConversationView(label)).Radius(kit.RadiusBox)
		bitmap := image.bitmap
		thumb.Children(func() { ui.Image(c, bitmap).MaxWidth(220).MaxHeight(160).Radius(kit.RadiusBox) })
		a.imageMenu(c, thumb, image.load)
		if thumb.Clicked() {
			a.showImages(set, n)
		}
	}
}

// attachedFiles shows the copies a message carried, read from the cache:
// images as thumbnails that open large, other files by name, and Removed
// once the cache let them go.
func (a *App) attachedFiles(c *ui.Context, paths []string) {
	if len(paths) == 0 {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	for _, path := range paths {
		name := filepath.Base(path)
		if _, rest, ok := strings.Cut(name, "-"); ok {
			name = rest
		}
		key := "file:" + path
		image := a.sessionImages[key]
		if image == nil {
			image = &sessionImage{load: func(context.Context) ([]byte, error) { return os.ReadFile(path) }}
			a.sessionImages[key] = image
			a.run(func() {
				var bitmap *ui.Bitmap
				data, err := os.ReadFile(path)
				if err == nil && imageName(path) {
					bitmap, _ = queuedThumbnail(data)
				}
				a.uiUpdate(func() {
					image.bitmap, image.failed = bitmap, err != nil
					a.trimImages()
				})
			})
		}
		a.touch(image)
		if image.bitmap != nil {
			thumb := ui.ButtonBase(c).Label(locales.ConversationView(name)).Radius(kit.RadiusBox)
			bitmap := image.bitmap
			thumb.Children(func() { ui.Image(c, bitmap).MaxWidth(220).MaxHeight(160).Radius(kit.RadiusBox) })
			a.imageMenu(c, thumb, image.load)
			if thumb.Clicked() {
				// The message's pictures shown so far, to step through.
				var set []*sessionImage
				at := 0
				for _, other := range paths {
					if shown := a.sessionImages["file:"+other]; shown != nil && shown.bitmap != nil {
						if shown == image {
							at = len(set)
						}
						set = append(set, shown)
					}
				}
				a.showImages(set, at)
			}
			continue
		}
		text := name
		if image.failed {
			text = locales.ConversationRemoved(name)
		}
		ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Ink2).Padding(8, 12).Radius(kit.RadiusControl).Border(1, p.Line).SingleLine().MaxWidth(240)
	}
}

// conversationNote explains why no conversation is available; a session
// that is done gets no next message to wait for.
func conversationNote(reason string, done bool) string {
	switch {
	case reason == "no-transcript" && done:
		return locales.ConversationNotFound()
	case reason == "no-transcript":
		return locales.ConversationNotRecorded()
	case reason == "unreadable":
		return locales.ConversationUnreadable()
	case reason == "local-only":
		return locales.ConversationLocalOnly()
	}
	return locales.ConversationLoadFailed(reason)
}
