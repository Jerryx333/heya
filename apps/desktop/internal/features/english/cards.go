package english

import (
	"fmt"
	"runtime"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/features"
)

// entry is English's start: free practice at a level — carry on
// where the last round stopped, here or on the iPhone, or start a new one.
func (p *page) entry(c *ui.Context, col features.Colors) {
	m := p.m
	ui.Scroll(c).Fill().Children(func() {
		ui.Column(c).FillWidth().AlignItems(ui.Center).Children(func() {
			ui.Column(c).FillWidth().MaxWidth(entryOneWidth).Padding(16, 18, 24, 18).Gap(14).Children(func() {
				ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
					// The column's bar already says English: only today's numbers here.
					ui.Text(c, statLine(m.Today)).FontSize(13).TextColor(col.Ink2).Grow(1)
					if iconButton(c, col, "gear", iconGear, t().CardsSettings).Clicked() {
						if m.Circle != nil && m.Circle.Me != nil {
							m.CircleName = m.Circle.Me.Name
						}
						p.settings = true
					}
				})
				// The name comes first: friends can't see someone who
				// never named themselves, and the bottom card was too far down
				// to notice.
				if m.Circle != nil && m.Circle.Me != nil && !m.Circle.Me.Named {
					p.circleNamePrompt(c, col)
				}
				p.voiceGuide(c, col)
				switch m.Phase {
				case Empty:
					note(c, col, t().CardsEmpty)
				case Outdated:
					note(c, col, t().CardsOutdated)
				case Failed:
					note(c, col, describe(m.Failure))
					if wide(c, col, "retry", t().CardsRetry, false).Clicked() {
						m.Phase = Entry
						m.LoadEntry()
					}
				}
				p.freeCard(c, col)
				entryShortcuts(c, col, p.entryWidth(c))
				p.circle(c, col) // last: a long list of companions doesn't push the practice down
			})
		})
	})
}

// freeCard is 自由练.
func (p *page) freeCard(c *ui.Context, col features.Colors) {
	m := p.m
	card(c, col, func() {
		ui.Text(c, t().CardsFree).FontSize(15).FontWeight(600).TextColor(col.InkStrong)
		if m.CatalogLoaded && len(m.Courses) == 0 && len(m.Packs) == 0 {
			note(c, col, t().StoreEmpty)
			if wide(c, col, "chooseCourse", t().StoreChoose, true).Clicked() {
				p.openStore()
			}
			p.buildEntry(c, col)
			return
		}
		p.lessonChoices(c, col)
		p.buildEntry(c, col)
		chosen := 0
		for i, mode := range Modes {
			if mode == m.Mode {
				chosen = i
			}
		}
		levelRow, align := ui.Row, ui.Center
		narrow := p.entryWidth(c) < narrowWidth
		if narrow {
			levelRow, align = ui.Column, ui.Start
		}
		levelRow(c).FillWidth().Gap(6).AlignItems(align).Children(func() {
			ui.Text(c, t().CardsDifficulty).FontSize(13).TextColor(col.Ink2).Grow(1).SingleLine()
			if settingsSegment(c.Key("mode"), col, &chosen, []string{Modes[0].Title(), Modes[1].Title(), Modes[2].Title(), Modes[3].Title()}, narrow) {
				m.Mode = Modes[chosen]
			}
		})
		ui.Text(c, m.Mode.Line()).FontSize(12).TextColor(col.Ink2)
		if m.Mode == ModeCustom {
			s := m.Settings
			toggle(c, col, "stageWord", t().CardsWords, &s.Stages.Word)
			toggle(c, col, "stagePhrase", t().CardsPhrases, &s.Stages.Phrase)
			toggle(c, col, "stageSentence", t().CardsSentences, &s.Stages.Sentence)
			s.Stages = s.Stages.valid()
			if s != m.Settings {
				m.SetSettings(s)
			}
		}
		if pk := m.selectedPack(); pk != nil {
			if _, ok := m.Settings.lessonLimit(pk.Count); !ok {
				ui.Text(c, t().CardsSizeHelp).TextColor(col.Danger)
				return
			}
			ui.Row(c).FillWidth().Gap(8).Children(func() {
				if actionButton(c, col, "restart", t().CardsRestart, false, true, nil, "").Grow(1).Basis(0).Clicked() {
					m.Restart()
					p.focus = true
				}
				if actionButton(c, col, "resume", t().CardsResume(), true, true, nil, "").Grow(1).Basis(0).Clicked() {
					m.Resume()
					p.focus = true
				}
			})
		}

	})
}

func (p *page) entryWidth(c *ui.Context) float32 {
	if p.w > 0 {
		return p.w
	}
	w, _ := c.Size()
	return w
}

func entryShortcuts(c *ui.Context, col features.Colors, width float32) {
	hints := []struct{ key, label string }{
		{cardShortcut("'", false), t().CardsRead}, {cardShortcut(";", false), t().CardsAnswerShortcut}, {cardShortcut("→", false), t().CardsNext}, {"Esc", t().CardsExitShortcut},
	}
	rows := 1
	if width < narrowWidth {
		rows = 2
	}
	ui.Column(c).Gap(5).Children(func() {
		ui.Text(c, t().CardsKeys).FontSize(11.5).TextColor(col.Ink2)
		perRow := (len(hints) + rows - 1) / rows
		for start := 0; start < len(hints); start += perRow {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				for _, hint := range hints[start:min(start+perRow, len(hints))] {
					ui.Row(c).Gap(4).AlignItems(ui.Center).Children(func() {
						keycap(c, col, hint.key, false)
						ui.Text(c, hint.label).FontSize(11.5).TextColor(col.Ink2).SingleLine()
					})
				}
			})
		}
	})
}

func statLine(today *Today) string {
	if today == nil {
		return t().CardsIntro
	}
	if today.Streak > 0 {
		return textsForStats(today.Typed, today.Seconds/60, today.Streak)
	}
	return textsForStats(today.Typed, today.Seconds/60, 0)
}

// done is a round finished (example.invalid's PracticeCompletionModal): first-try
// rate, time, streak, the last sentence, 再来一组 or 回到开始.
func (p *page) done(c *ui.Context, col features.Colors) {
	m := p.m
	r := m.Result
	if r == nil {
		return
	}
	ui.Scroll(c).Fill().Children(func() {
		ui.Column(c).FillWidth().Padding(32, 20, 24, 20).Gap(16).AlignItems(ui.Center).Children(func() {
			ui.Column(c).FillWidth().MaxWidth(doneMaxWidth).Gap(16).AlignItems(ui.Center).Children(func() { // not stretched in a wide window
				ui.Icon(c, iconCheck).FontSize(40).TextColor(col.Online)
				title := t().CardsComplete
				if m.LessonDone {
					title = t().CardsLessonDone
				}
				ui.Text(c, title).FontSize(20).FontWeight(600).TextColor(col.InkStrong)
				ui.Row(c).FillWidth().Padding(12, 0).Radius(features.BoxRadius).Background(col.Card).Border(1, col.Line).Children(func() {
					stat(c, col, fmt.Sprintf("%d%%", r.Accuracy), t().CardsFirstTry)
					stat(c, col, clock(r.Seconds), t().CardsTime)
					stat(c, col, t().CardsDays(r.Streak), t().CardsStreak)
				})
				if r.QuoteEn != "" {
					ui.Column(c).FillWidth().Gap(6).Padding(14, 16).Radius(features.BoxRadius).Background(col.Card2).Children(func() {
						ui.Text(c, r.QuoteEn).FontSize(15).FontWeight(500).TextColor(col.InkStrong).Selectable() // l10n:content 服务端课程内容，保留原文
						ui.Text(c, r.QuoteZh).FontSize(13).TextColor(col.Ink2)                                   // l10n:content 服务端课程内容，保留原文
					})
				}
				ui.Text(c, t().CardsSummary(r.Sentences, r.Screens, r.FirstTry)).FontSize(12.5).TextColor(col.Ink2)
				if m.SaveError != "" {
					ui.Text(c, m.saveError()).FontSize(12.5).TextColor(col.Danger)
				}
				if wide(c, col, "again", t().CardsAgain, true).Tooltip(t().CardsReturn).Clicked() {
					m.Again()
					p.focus = true
				}
				if wide(c, col, "home", t().CardsHome, false).Tooltip(t().CardsEsc).Clicked() {
					m.Home()
					p.focus = true
				}
			})
		})
	})
}

func stat(c *ui.Context, col features.Colors, value, label string) {
	ui.Column(c).Grow(1).AlignItems(ui.Center).Gap(3).Label(label + " " + value).Children(func() {
		ui.Text(c, value).FontSize(19).FontWeight(600).TextColor(col.InkStrong)
		ui.Text(c, label).FontSize(11.5).TextColor(col.Ink2)
	})
}

func clock(seconds int) string {
	if seconds < 60 {
		return t().CardsSeconds(seconds)
	}
	return fmt.Sprintf("%d:%02d", seconds/60, seconds%60)
}

// settingsPanel is the page's settings (example.invalid's 偏好 and 体验).
func (p *page) settingsPanel(c *ui.Context, col features.Colors) {
	m := p.m
	s := m.Settings
	ui.Row(c).FillWidth().Height(52).Padding(0, 14, 0, 18).AlignItems(ui.Center).BorderWidth(0, 0, 1, 0).BorderColor(col.Line).Children(func() {
		ui.Text(c, t().CardsSettings).FontSize(15).FontWeight(600).TextColor(col.InkStrong).Grow(1)
		if ui.Button(c.Key("ok"), t().CardsOK).FontSize(13).Padding(4, 12).Radius(features.ControlRadius).Clicked() {
			p.settings = false
			p.focus = true
		}
	})
	ui.Scroll(c).Grow(1).FillWidth().Children(func() {
		ui.Column(c).FillWidth().Padding(12, 18, 24, 18).Gap(10).Children(func() {
			p.circleSettings(c, col)
			section(c, col, t().CardsRead)
			toggle(c, col, "autoRead", t().CardsAutoRead, &s.AutoRead)
			rate := 0
			for i, r := range Rates {
				if r == s.Rate {
					rate = i
				}
			}
			ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
				ui.Text(c, t().CardsRate).FontSize(13.5).TextColor(col.Ink).Grow(1)
				if ui.Segmented(c.Key("rate"), &rate, "1×", "0.75×", "0.5×").Label(t().CardsRate).Changed() {
					s.Rate = Rates[rate]
				}
			})
			times := s.ReadTimes - 1
			ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
				ui.Text(c, t().CardsReadTimes).FontSize(13.5).TextColor(col.Ink).Grow(1)
				if ui.Segmented(c.Key("times"), &times, "1", "2", "3").Label(t().CardsReadTimes).Changed() {
					s.ReadTimes = times + 1
				}
			})
			section(c, col, t().CardsHints)
			toggle(c, col, "ipa", t().CardsIPA, &s.ShowIPA)
			toggle(c, col, "memory", t().CardsMemory, &s.ShowMemory)
			section(c, col, t().CardsFeel)
			ui.Box(c).FillWidth().Children(func() {
				if pick(c, col, "key-effect", t().CardsKeyEffect, &s.KeyEffect, keyEffectPicks()) {
					p.previewKeyEffect(s.KeyEffect, c.Preferences().ReduceMotion)
				}
				p.keyEffectPreview(c)
			})
			// Picked, each heard at once (example.invalid's selectSoundPack).
			if pick(c, col, "key", t().CardsKeySound, &s.KeySound, KeyPacks()) {
				m.Sound.Load(s.KeySound)
				m.Sound.Key("a", s.KeySound)
			}
			toggle(c, col, "reward", t().CardsReward, &s.RewardSound)
			if pick(c, col, "error", t().CardsWrongSound, &s.ErrorSound, WrongSounds()) {
				m.Sound.Wrong(s.ErrorSound)
			}
			toggle(c, col, "combo", t().CardsCombo, &s.Combo)
			toggle(c, col, "particles", t().CardsParticles, &s.Particles)
			toggle(c, col, "shake", t().CardsShake, &s.Shake)
			toggle(c, col, "typing-cat", t().CardsTypingCat, &s.TypingCat) // 打字小猫
			section(c, col, t().CardsShortcuts)
			for _, k := range [][2]string{{t().CardsRead, cardShortcut("'", true)}, {t().CardsToggleAnswer, cardShortcut(";", true)}, {t().CardsNext, cardShortcut("→", true)}, {t().CardsPrevious, cardShortcut("←", true)}, {t().CardsExit, "Esc"}} {
				ui.Row(c).FillWidth().Children(func() {
					ui.Text(c, k[0]).FontSize(13).TextColor(col.Ink).Grow(1)
					ui.Text(c, k[1]).Font("monospace").FontSize(12).TextColor(col.Ink2)
				})
			}
		})
	})
	if s != m.Settings {
		m.SetSettings(s)
	}
}

func section(c *ui.Context, col features.Colors, title string) {
	ui.Text(c, title).FontSize(11.5).FontWeight(600).TextColor(col.Ink2).Padding(8, 0, 0, 0)
}

func toggle(c *ui.Context, col features.Colors, key, label string, on *bool) {
	ui.Row(c.Key(key)).FillWidth().AlignItems(ui.Center).Children(func() {
		ui.Text(c, label).FontSize(13.5).TextColor(col.Ink).Grow(1)
		ui.Switch(c, on).Label(label)
	})
}

func card(c *ui.Context, col features.Colors, fn func()) {
	ui.Column(c).FillWidth().Padding(14, 16).Gap(10).Radius(features.BoxRadius).Background(col.Card).Border(1, col.Line).Children(fn)
}

func cardShortcut(key string, spaced bool) string {
	if runtime.GOOS == "windows" {
		return "Ctrl+" + key
	}
	if spaced {
		return "⌘ " + key
	}
	return "⌘" + key
}
