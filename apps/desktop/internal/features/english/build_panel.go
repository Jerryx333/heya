package english

import (
	"strings"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/features"
)

func (p *page) buildEntry(c *ui.Context, col features.Colors) {
	if !p.m.BuildSupported {
		return
	}
	if wide(c, col, "new-course", t().BuildPanelNew, false).Clicked() {
		p.buildOpen = true
	}
	p.buildJobs(c, col)
}
func (p *page) buildJobs(c *ui.Context, col features.Colors) {
	m := p.m
	if m.BuildFailure != "" {
		note(c, col, buildError(m.BuildFailure))
		if !m.BuildSaving && wide(c, col, "retry-build-submit", t().BuildPanelRetry, false).Clicked() {
			if m.buildRetryID != "" {
				m.RetryBuild(m.buildRetryID)
			} else {
				m.SubmitBuild()
			}
		}
	}
	if m.BuildPollError != "" {
		note(c, col, m.buildPollError())
	}
	for _, job := range m.BuildJobs {
		ui.Column(c.Key("build-" + job.ID)).FillWidth().Gap(6).Children(func() {
			if job.State != "done" && job.Title != "" {
				ui.Text(c, job.Title).FontSize(14).TextColor(col.InkStrong)
			}
			ui.Text(c, job.Progress()).FontSize(13).TextColor(col.Ink2)
			if job.State == "failed" && !m.BuildSaving && wide(c, col, "retry", t().BuildPanelRetry, false).Clicked() {
				m.RetryBuild(job.ID)
			}
		})
	}
}
func (p *page) buildPanel(c *ui.Context, col features.Colors) {
	m := p.m
	ui.Row(c).FillWidth().Padding(12, 18).AlignItems(ui.Center).Children(func() {
		ui.Text(c, t().BuildPanelNew).FontSize(16).FontWeight(600).TextColor(col.InkStrong).Grow(1)
		if ui.Button(c.Key("close-build"), t().BuildPanelClose).Clicked() {
			p.buildOpen = false
			p.focus = true
		}
	})
	ui.Scroll(c).Fill().Children(func() {
		ui.Column(c).FillWidth().Padding(16, 18).Gap(14).Children(func() {
			card(c, col, func() {
				if !m.BuildSupported {
					note(c, col, t().BuildPanelUnsupported)
					return
				}
				ui.Text(c, t().BuildPanelPaste).FontSize(14).TextColor(col.Ink)
				ui.TextArea(c.Key("build-text"), &m.BuildText).Label(t().BuildPanelPaste).Placeholder(t().BuildPanelPaste).Lines(4, 8).FillWidth().FontSize(14).TextColor(col.Ink).Background(col.Card2).Border(1, col.ButtonLine).Radius(features.ControlRadius).Padding(8, 10)
				ui.Text(c, t().BuildPanelSceneHelp).FontSize(13).TextColor(col.Ink2)
				ui.TextInput(c.Key("build-scene"), &m.BuildScene).Label(t().BuildPanelScene).Placeholder(t().BuildPanelSceneExample).FillWidth().FontSize(14).TextColor(col.Ink).Background(col.Card2).Border(1, col.ButtonLine).Radius(features.ControlRadius).Padding(8, 10)
				if strings.TrimSpace(m.BuildText) == "" {
					ui.Text(c, t().BuildPanelCount).FontSize(13).TextColor(col.Ink)
					count := m.BuildCount - 8
					if ui.Segmented(c.Key("build-count"), &count, "8", "9", "10", "11", "12").Label(t().BuildPanelCount).FillWidth().Changed() {
						m.BuildCount = count + 8
					}
				}
				if strings.TrimSpace(m.BuildText) != "" && strings.TrimSpace(m.BuildScene) != "" {
					note(c, col, t().BuildOneInput)
				}
				if m.BuildSaving {
					note(c, col, t().BuildPanelSubmitting)
				} else if wide(c, col, "submit-build", t().BuildPanelGenerate, true).Clicked() {
					m.SubmitBuild()
				}

			})
			p.buildJobs(c, col)
		})
	})
}
