package english

import (
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/features"
)

// memoryColors are the blocks' colours, one a block in English order: the
// greens, ambers and blues of the design (老板 saw it), a plum from
// the fourth on, then round again.
func memoryColors(col features.Colors) []ui.Color {
	return []ui.Color{col.Online, col.Amber, ui.Hex("#4F6A8C"), ui.Hex("#8A5A7E")}
}

func memoryColor(col features.Colors, b int) ui.Color {
	cs := memoryColors(col)
	return cs[b%len(cs)]
}

// memoryCard is 这句怎么记, pinned over the toolbar so
// the slots wrapping never moves it: the Chinese with each block's pieces in
// its colour; the blocks in English order, their English once typed on an
// earlier screen, else a dashed box with a short line a word, the one being
// typed circled; then the notes, each after its block's dot, kept back until
// its block is typed, independently of the answer overlay.
func (p *page) memoryCard(c *ui.Context, col features.Colors) {
	// Gives way to the slots in a short window, and scrolls; from its top on each screen.
	ui.Scroll(c.Key(fmt.Sprint("memory-scroll", p.m.Turn()))).Fill().Padding(0, 12, 10, 12).Children(func() {
		p.memoryCardBody(c, col)
	})
}

func (p *page) memoryCardBody(c *ui.Context, col features.Colors) {
	m := p.m
	st, ok := m.Memory()
	if !ok || !m.Settings.ShowMemory {
		return
	}
	mem := st.Memory
	ui.Column(c.Key("memory")).FillWidth().Gap(9).Padding(12, 14).Radius(features.BoxRadius).
		Background(col.Card).Border(1, col.Line).Label(t().MemoryCardTitle).Children(func() {
		ui.Row(c).FillWidth().Height(20).Shrink(0).AlignItems(ui.Center).Children(func() {
			ui.Text(c, t().MemoryCardTitle).NoWrap().FontSize(13).FontWeight(600).TextColor(col.InkStrong).Grow(1)
			ui.Text(c, memoryCount(st)).FontSize(11.5).NoWrap().Shrink(0).TextColor(col.Ink3)
		})
		ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Start).Children(func() {
			ui.Text(c, t().MemoryCardChinese).FontSize(11).TextColor(col.Ink3).Width(14).Padding(3, 0, 0, 0)
			spans := make([]ui.Span, 0, len(mem.Zh))
			for _, z := range mem.Zh {
				s := ui.Span{Text: z.Text, Size: 14, Color: col.InkStrong} // l10n:content 服务端课程内容，保留原文
				if z.Block >= 0 {
					tone := memoryColor(col, z.Block)
					s.Background, s.Radius, s.PaddingX = tone.Alpha(0.14), 3, 2
					s.Underline, s.DecorationColor, s.DecorationThickness, s.UnderlineOffset = true, tone, 2, 3
				}
				spans = append(spans, s)
			}
			ui.RichText(c, spans...).Grow(1).Label(memoryZhLabel(mem))
		})
		ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Start).Children(func() {
			ui.Text(c, t().MemoryCardEnglish).FontSize(11).TextColor(col.Ink3).Width(14).Padding(5, 0, 0, 0)
			ui.Row(c).Grow(1).Wrap().GapX(6).GapY(8).Children(func() {
				for b, block := range mem.Blocks {
					p.memoryBlock(c, col, b, block, st.Typed[b], st.Typing[b])
				}
			})
		})
		ui.Box(c).FillWidth().Height(1).Background(col.Line)
		ui.Text(c, t().MemoryCardNotes).FontSize(11.5).TextColor(col.Ink3)
		for _, note := range mem.Notes {
			memoryNote(c, col, memoryColor(col, note.Block), !st.Typed[note.Block], note.Text, t().MemoryCardWait(mem.BlockZh(note.Block)))
		}
	})
}

// memoryBlock is one block on the English line: its English, or a dashed
// box of short lines, a word each; circled in the accent while being typed.
func (p *page) memoryBlock(c *ui.Context, col features.Colors, b int, block string, shown, typing bool) {
	tone := memoryColor(col, b)
	w, h := c.MeasureText(0, ui.Span{Text: block, Size: 13.5})
	dash := float32(0)
	for i, word := range strings.Fields(block) {
		if i > 0 {
			dash += 5
		}
		dash += float32(min(28, max(10, 4*utf8.RuneCountInString(word))))
	}
	box := ui.Box(c).Width(max(w, dash)+20).Height(max(h, 18)+10).Shrink(0).Radius(features.ControlRadius).Padding(4, 9)
	label := t().MemoryCardUntyped(b + 1)
	switch {
	case shown:
		box.Background(tone.Alpha(0.12)).Border(1, tone.Alpha(0.45))
		label = t().MemoryCardBlock(b+1, block)
	default:
		box.Border(1, tone.Alpha(0.6)).BorderStyle(ui.BorderDashed)
		// The untranslated block stays hidden until typed.
	}
	if typing {
		box.Border(1, col.Accent).BorderStyle(ui.BorderSolid)
		if shown {
			label = t().MemoryCardBlockTyping(b+1, block)
		} else {
			label = t().MemoryCardUntypedTyping(b + 1)
		}
	}
	box.Label(label).Children(func() {
		// Both states share the maximum measured width and height.
		text := ui.Text(c, block).FontSize(13.5).NoWrap().TextColor(col.InkStrong).Absolute().Left(10).Top(5)
		if !shown {
			text.Invisible()
		}
		lines := ui.Row(c).Gap(5).Height(18).AlignItems(ui.Center).Absolute().Left(10).Top(5)
		if shown {
			lines.Invisible()
		}
		lines.Children(func() {
			for _, w := range strings.Fields(block) {
				ui.Box(c).Width(float32(min(28, max(10, 4*utf8.RuneCountInString(w))))).Height(1.5).Background(tone)
			}
		})
		if typing {
			ui.Text(c, t().MemoryCardTyping).FontSize(9.5).FontWeight(600).TextColor(col.Accent).Background(col.Card).Padding(0, 3).NoWrap().
				Absolute().Right(8).Top(-8)
		}
	})
}

// memoryNote is a line of the notes: a dot (hollow when the note waits) and its text.
func memoryNote(c *ui.Context, col features.Colors, tone ui.Color, waiting bool, text, wait string) {
	ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Start).Children(func() {
		ink := col.Ink
		if waiting {
			tone = col.Ink3
		}
		ui.Box(c).Padding(6, 0, 0, 0).Children(func() {
			dot := ui.Box(c).Size(7, 7).Radius(3.5)
			if waiting {
				dot.Border(1, tone).BorderStyle(ui.BorderDashed)
			} else {
				dot.Background(tone)
			}
		})
		if waiting {
			ink = col.Ink3
		}
		ui.Box(c).Grow(1).Children(func() {
			real := ui.Text(c, text).FontSize(12.5).TextColor(ink).FillWidth()
			if waiting {
				real.Invisible()
			}
			if waiting {
				ui.Text(c, wait).FontSize(12.5).TextColor(col.Ink3).Absolute().Left(0).Right(0).Top(0).MaxLines(1).Ellipsis("…")
			}
		})
	})
}

// memoryCount is the header's right: N 块 · 打过 M 块, or 都打过了.
func memoryCount(st MemoryState) string {
	n := len(st.Memory.Blocks)
	if st.TypedCount() == n {
		return t().MemoryCardAll(n)
	}
	return t().MemoryCardProgress(n, st.TypedCount())
}

// memoryZhLabel reads the Chinese line as its blocks: 「我」第 1 块，「在服务器上」第 2 块….
func memoryZhLabel(mem *Memory) string {
	var parts []string
	for _, z := range mem.Zh {
		if z.Block >= 0 {
			parts = append(parts, t().MemoryCardZhPart(z.Text, z.Block+1))
		}
	}
	return t().MemoryCardZhLabel(strings.Join(parts, t().MemoryCardSeparator))
}
