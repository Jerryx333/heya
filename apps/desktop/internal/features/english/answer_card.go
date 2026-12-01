package english

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/features"
	"strings"
)

// answerCard floats above the prompt without participating in its layout.
func (p *page) answerCard(c *ui.Context, col features.Colors, q *Question) {
	ui.Column(c).Absolute().Left(18).Right(18).Top(4).AlignItems(ui.Center).Children(func() {
		ui.Column(c).MaxWidth(practiceMaxWidth-36).Padding(10, 16).Gap(4).
			Radius(features.BoxRadius).Background(col.Card).Border(1, col.Line).Children(func() {
			ui.Text(c, q.Step.Text).FontSize(18 * p.gameScale()).FontWeight(600).TextColor(col.InkStrong).TextAlign(ui.Center)
			var ipa []string
			for i := range p.m.Slots.Answer {
				if tok, ok := q.Token(i); ok && tok.IPA != "" {
					ipa = append(ipa, tok.IPA)
				}
			}
			if len(ipa) > 0 {
				ui.Text(c, "/"+strings.Join(ipa, " ")+"/").FontSize(12).TextColor(col.Ink2).TextAlign(ui.Center)
			}
		})
	})
}
