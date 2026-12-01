package english

import (
	"fmt"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/features"
)

// topLabel reads out the sentence and the step.
func (p *page) topLabel() string {
	m := p.m
	q := m.Question()
	if q == nil {
		return t().PageSentenceLabel(m.SentenceNumber(), m.SentenceCount())
	}
	kind := StepBox{Kind: q.BoxKind()}.Name()
	return t().PageStepLabel(m.SentenceNumber(), m.SentenceCount(), q.Position, q.Count, kind)
}

// topLine is 「第 N/M 句 · 这句第 i/k 步」 over the bar, one part per sentence
// so the bar says what the words do; the part being typed fills by its steps.
func (p *page) topLine(c *ui.Context, col features.Colors) {
	m := p.m
	ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
		ui.Text(c, t().PageSentence(m.SentenceNumber(), m.SentenceCount())).FontSize(13.5).FontWeight(500).TextColor(col.InkStrong)
		if q := m.Question(); q != nil { // 1/1 too
			ui.Text(c, "· "+t().PageStep(q.Position, q.Count)).FontSize(12.5).TextColor(col.Ink2)
		}
	})
	ui.Row(c).FillWidth().Height(3).Gap(3).Children(func() {
		for i, f := range m.Fills() {
			ui.Box(c.Key(fmt.Sprint("part", i))).Grow(1).Basis(0).FillHeight().Radius(1.5).Background(col.Line).Children(func() {
				ui.Box(c).WidthPercent(f * 100).FillHeight().Radius(1.5).Background(col.Accent)
			})
		}
	})
}

// splitHelp says how a sentence is cut, once: on the first sentence with
// words or phrases to type; 知道了 keeps it away in the settings.
func (p *page) splitHelp(c *ui.Context, col features.Colors) {
	m := p.m
	if m.Settings.HideSplitHelp {
		return
	}
	cut := false
	for _, b := range m.Boxes() {
		cut = cut || b.Kind == BoxWord || b.Kind == BoxPhrase
	}
	if !cut {
		return
	}
	ui.Row(c.Key("split-help")).FillWidth().Gap(10).AlignItems(ui.Start).Padding(9, 12).Radius(10).Background(col.Card2).Children(func() {
		ui.Text(c, t().SplitHelp).FontSize(13).TextColor(col.Ink).Wrap().Grow(1).Basis(0)
		ok := ui.ButtonBase(c.Key("split-help-ok")).Shrink(0).Label(t().SplitHelpOK)
		if ok.Clicked() {
			s := m.Settings
			s.HideSplitHelp = true
			m.SetSettings(s)
		}
		ok.Children(func() { ui.Text(c, t().SplitHelpOK).FontSize(13).FontWeight(600).TextColor(col.Accent) })
	})
}
