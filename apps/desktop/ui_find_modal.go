package main

import (
	"fmt"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// findSide shows the chosen row's hits, its own and its task's others,
// newest first, to read; 去会话 opens the conversation at the newest, a
// hit's 跳到这条 at that one (老板 「点击默认展示右边，然后右边来个按钮
// 点击去会话」).
func (a *App) findSide(c *ui.Context, hit findHit, terms []string, p kit.Palette) *findHit {
	var chosen *findHit
	all := findEntries(hit)
	record := hit.day != "" // a work record, from heya's digests
	ui.Column(c).Width(480).FillHeight().MinHeight(0).Gap(10).Padding(14).Radius(kit.RadiusBox).Background(p.Card2).Children(func() {
		ui.Text(c, locales.FindModalPreview()).FontSize(kit.FontCaption).TextColor(p.Ink2)
		ui.Row(c).Gap(10).AlignItems(ui.Start).Children(func() {
			ui.Column(c).Gap(3).Grow(1).Shrink(1).Children(func() {
				num, where, _ := findRowTitle(hit)
				if num != "" {
					where = num + " " + where
				}
				if where == "" {
					where = a.findPlace(a.state.Snapshot())
				}
				ui.Text(c, where).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong).LineHeight(1.35).MaxLines(2)
				ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
					if hit.shut {
						pill(c, locales.FindModalClosed(), false).FontSize(kit.FontCaption).SingleLine().Shrink(0)
					}
					ui.Text(c, locales.FindModalMatches(len(all))).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine()
				})
			})
			if record { // nothing to open: the words are all there is
				return
			}
			if kit.PrimaryButton(c, locales.FindModalOpenConversation()).FontSize(kit.FontBody).Padding(5, 14).Tooltip(locales.FindModalOpenConversationTip()).Clicked() {
				chosen = &all[0]
			}
		})
		if record {
			ui.Text(c, locales.FindModalRecordNote(hit.who)).FontSize(kit.FontCaption).TextColor(p.Ink2).LineHeight(1.4).Pretty()
		}
		ui.Scroll(c).FillWidth().Grow(1).Shrink(1).MinHeight(0).Children(func() {
			ui.Column(c).Gap(8).FillWidth().Children(func() {
				for i, h := range all {
					text := h.long
					if text == "" {
						text = h.snippet
					}
					ui.Column(c).Gap(5).FillWidth().Padding(11, 12).Radius(kit.RadiusBox).Background(p.Card).Border(1, p.Line).Children(func() {
						ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
							ui.Text(c, h.who).FontSize(kit.FontCaption).Bold().TextColor(p.Ink2).SingleLine()
							ui.Text(c, a.hitWhen(h)).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink2)
							ui.Column(c).Grow(1)
							if !record {
								jump := ui.ButtonBase(c).Label(locales.FindModalJumpLabel(h.who, a.hitWhen(h))).Padding(4, 8).Radius(kit.RadiusControl).Children(func() {
									ui.Text(c, locales.FindModalJump()).FontSize(kit.FontCaption).TextColor(p.Accent)
								})
								if jump.Hovered() {
									jump.Background(p.AccentSoft)
								}
								if jump.Clicked() {
									chosen = &all[i]
								}
							}
						})
						spans := findSpans(text, terms, p)
						for k := range spans {
							spans[k].Size = kit.FontBody
						}
						text := ui.RichText(c, spans...).LineHeight(1.5).MaxLines(10)
						if record {
							text.Selectable() // to copy from: it opens nowhere
						}
					})
				}
			})
		})
	})
	return chosen
}

// findBodyHeight is the results' height under the filters, whatever they
// hold.
const findBodyHeight = 500

// findRowTitle is a result card's head: the task's number and title, or the
// place; sub stands for the words under it when the title itself matched
// (the folder it was found by, if that).
func findRowTitle(hit findHit) (num, title, sub string) {
	if hit.task != 0 {
		num = taskNumber(hit.task)
		if hit.key == "" {
			if hit.place != "" {
				sub = locales.FindModalFolderPath(hit.place)
			}
			return num, hit.snippet, sub
		}
		title = hit.place
		if title == "" {
			title, num = locales.FindTaskNumber(fmt.Sprint(hit.task)), ""
		}
		return num, title, ""
	}
	return "", kit.Fallback(hit.place, hit.who), ""
}

// findSegments is a segmented control of labels, on the chosen one; it
// says which was clicked, or -1. each, when given, dresses a segment.
func findSegments(c *ui.Context, p kit.Palette, labels []string, chosen int, each ...func(int, ui.Element)) int {
	clicked := -1
	ui.Row(c).Gap(2).Padding(2).Radius(kit.RadiusControl).Background(p.Card2).Border(1, p.Line).Children(func() {
		for i, label := range labels {
			on := i == chosen
			b := ui.ButtonBase(c).Label(label).Padding(4, 12).Radius(kit.RadiusControl - 2).Children(func() {
				t := ui.Text(c, label).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine()
				if on {
					t.Bold().TextColor(p.InkStrong)
				}
			})
			if on {
				b.Background(p.Card).Shadow(0, 1, 2, 0, kit.ShadowColor(p, 0.12))
			} else if b.Hovered() {
				b.Background(p.Hover)
			}
			for _, fn := range each {
				fn(i, b)
			}
			if b.Clicked() {
				clicked = i
			}
		}
	})
	return clicked
}

// findToggle is one of the box's 包含 switches: a check and the words,
// the accent's soft layer when on.
func findToggle(c *ui.Context, p kit.Palette, label string, on bool) ui.Element {
	b := ui.ButtonBase(c).Label(label).Padding(4, 10).Radius(kit.RadiusControl).Border(1, p.Line).Children(func() {
		ui.Row(c).Gap(5).AlignItems(ui.Center).Children(func() {
			mark, color := "○", p.Ink3
			if on {
				mark, color = "✓", p.Accent
			}
			ui.Text(c, mark).FontSize(kit.FontCaption).TextColor(color)
			t := ui.Text(c, label).FontSize(kit.FontBody).TextColor(p.Ink2)
			if on {
				t.TextColor(p.Accent).FontWeight(600)
			}
		})
	})
	if on {
		b.Background(p.AccentSoft).Border(1, p.AccentLine)
	} else if b.Hovered() {
		b.Background(p.Hover)
	}
	return b
}

// keyHint is a key in a little cap and what it does, for the box's foot.
func keyHint(c *ui.Context, p kit.Palette, key, does string) {
	ui.Row(c).Gap(5).AlignItems(ui.Center).Children(func() {
		kit.TagText(c, key, p.Ink2, p.Card2, p.Line)
		ui.Text(c, does).FontSize(kit.FontCaption).TextColor(p.Ink2)
	})
}

// findEntries are what the side lists for a row: its task's matching
// entries, newest first, without the title the row may lead with (a title
// first in the list, 去会话 would open the task at its end, not at the
// newest match); the row itself when it has none.
func findEntries(hit findHit) []findHit {
	var entries []findHit
	for _, h := range append([]findHit{hit}, hit.more...) {
		if strings.HasPrefix(h.key, "task:") {
			entries = append(entries, h)
		}
	}
	if len(entries) == 0 {
		return []findHit{hit}
	}
	sort.SliceStable(entries, func(i, j int) bool { return entries[i].at > entries[j].at })
	return entries
}

// findModal is the box: the words, the two scopes, and the results, Up and
// Down choosing one, Return opening it, Escape or a click outside closing.
func (a *App) findModal(c *ui.Context, s appstate.Snapshot) {
	if !a.findOpen {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	place := a.findPlace(s)
	if place == "" {
		a.findScope = findAll
	}
	a.askFind(c)
	hits := a.findResults(s)
	a.findPick = max(0, min(a.findPick, len(hits)-1))
	var chosen *findHit
	kit.ThemedDialog(c, &a.findOpen, func(panel ui.Element) {
		panel.Label(locales.CommonSearch()).Padding(14).Gap(10)
		// One width, results or not, so typing does not make it jump.
		ui.Column(c).Width(1040).MaxWidthPercent(100).Gap(10).Children(func() {
			placeholder := locales.FindModalPlaceholder()
			if a.findScope == findHere {
				placeholder = locales.FindModalSearchIn(place)
			}
			field := kit.FieldInput(c, &a.findText, placeholder).FillWidth().FontSize(kit.FontEmphasis).Padding(11, 14).Bind(&a.findField)
			field.OnChange(func() { a.findPick, a.findTypedAt = 0, time.Now() })
			// The field keeps ⌘F for itself unless told: both change the scope here.
			a.onKey(func(m ui.Modifiers, k ui.Key, fn func()) { field.OnShortcut(m, k, fn) }, "search", func() { a.openFind(false) })
			a.onKey(func(m ui.Modifiers, k ui.Key, fn func()) { field.OnShortcut(m, k, fn) }, "findInConversation", func() { a.openFind(true) })
			field.OnShortcut(0, ui.KeyDown, func() { a.findPick, a.findReveal = min(a.findPick+1, len(hits)-1), true })
			field.OnShortcut(0, ui.KeyUp, func() { a.findPick, a.findReveal = max(a.findPick-1, 0), true })
			// Keys run between frames: Return opens the hit there and then.
			field.OnSubmit(func() {
				if a.findPick >= 0 && a.findPick < len(hits) {
					a.openHit(hits[a.findPick])
				}
			})
			if a.findFocus {
				a.findField.Focus(c)
				a.findFocus = false
			}
			if a.findSelect {
				field.SetTextSelection(0, utf8.RuneCountInString(a.findText))
				a.findSelect = false
			}
			ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
				// The two scopes as one segmented control.
				scope := 1
				if a.findScope == findHere {
					scope = 0
				}
				if pick := findSegments(c, p, []string{locales.FindModalHere(), locales.FindModalAll()}, scope, func(i int, b ui.Element) {
					if i == 0 && place == "" {
						b.Disabled(true).Tooltip(locales.FindModalOpenFirst())
					}
				}); pick >= 0 {
					a.findScope, a.findPick, a.findFocus = []string{findHere, findAll}[pick], 0, true
				}
				if a.findScope == findHere {
					ui.Text(c, place).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine().MaxWidth(360).Margin(0, 0, 0, 4)
				}
				if a.findScope == findAll || a.findWider {
					// Open tasks, closed ones too, or only closed ones (					// 「可以直接过滤出已关闭的吗」).
					with := locales.FindModalIncludeClosed()
					if !a.findClosed && a.findHidden > 0 {
						with = locales.FindModalIncludeClosedCount(a.findHidden)
					}
					status := 0
					if a.findOnlyClosed {
						status = 2
					} else if a.findClosed {
						status = 1
					}
					ui.Text(c, locales.FindModalTasks()).FontSize(kit.FontCaption).TextColor(p.Ink2).Margin(0, 0, 0, 12)
					if pick := findSegments(c, p, []string{locales.FindModalOpenTasks(), with, locales.FindModalOnlyClosed()}, status); pick >= 0 && pick != status {
						a.findClosed, a.findOnlyClosed, a.findPick, a.findFocus = pick > 0, pick == 2, 0, true
					}
					ui.Text(c, locales.FindModalInclude()).FontSize(kit.FontCaption).TextColor(p.Ink2).Margin(0, 0, 0, 12)
					label := locales.FindModalMainChat()
					if !a.findMain && a.findMainHidden > 0 {
						label = locales.FindModalMainChatCount(a.findMainHidden)
					}
					if findToggle(c, p, label, a.findMain).Tooltip(locales.FindModalMainChatTip()).Clicked() {
						a.findMain, a.findPick, a.findFocus = !a.findMain, 0, true
					}
					// A folder or 只看已关闭 lists tasks only: no records button then
					// (a greyed one could not say why, 复核).
					if reviewShown(s) && !a.findOnlyClosed && a.findDir == "" {
						label := locales.FindModalRecords()
						if !a.findRecords && a.findRecordsHidden > 0 {
							label = locales.FindModalRecordsCount(a.findRecordsHidden)
						}
						if findToggle(c, p, label, a.findRecords).Tooltip(searchHint(s.Review.Info)).Clicked() {
							a.findRecords, a.findPick, a.findFocus = !a.findRecords, 0, true
						}
					}
				}
			})
			// The folders row, open from the start: a click lists that
			// folder's tasks, no need to type its name.
			if folders := a.findFolders(s); len(folders) > 0 && (a.findScope == findAll || a.findWider) {
				ui.Row(c).Gap(6).Wrap().AlignItems(ui.Center).Children(func() {
					ui.Text(c, locales.FindModalFolder()).FontSize(kit.FontCaption).TextColor(p.Ink2).Margin(0, 2, 0, 0)
					for _, folder := range folders {
						button := kit.OutlineButton
						if folder.dir == a.findDir {
							button = kit.PrimaryButton
						}
						label := folder.label
						if folder.open > 0 {
							label = fmt.Sprintf("%s · %d", label, folder.open)
						}
						b := button(c, label).FontSize(kit.FontCaption).Padding(3, 9).Tooltip(shortPath(folder.dir))
						if b.Clicked() {
							if a.findDir == folder.dir {
								a.findDir = ""
							} else {
								a.findDir, a.findScope = folder.dir, findAll
							}
							a.findPick, a.findFocus = 0, true
						}
					}
				})
			}
			ui.Divider(c)
			// One height, results or not, a long preview or a short one, so
			// typing does not make the box jump (老板 「一会儿打一会儿小…
			// 固定高度吧」): the note and both sides scroll inside it.
			ui.Column(c).FillWidth().Height(findBodyHeight).Gap(8).Children(func() {
				if note := a.findNote(s, len(hits)); note != "" {
					ui.Text(c, note).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
				}
				if len(hits) > 0 {
					terms := findTerms(a.findText)
					ui.Row(c).Gap(14).FillWidth().Grow(1).Shrink(1).MinHeight(0).AlignItems(ui.Stretch).Children(func() {
						ui.Scroll(c).Grow(1).Shrink(1).FillHeight().Children(func() {
							// Each result a card of its own: where it is first, in the ink,
							// then who said what, lighter.
							ui.Column(c).Gap(8).FillWidth().Children(func() {
								for i, hit := range hits {
									num, title, sub := findRowTitle(hit)
									who := hit.who
									n := len(findEntries(hit))
									picked := i == a.findPick
									row := ui.ButtonBase(c).Label(hit.who+": "+hit.snippet).FillWidth().Padding(11, 12, 11, 14).Radius(kit.RadiusBox).Background(p.Card).Border(1, p.Line).Children(func() {
										if picked { // a bar of the accent on its left, as well as the ring
											ui.Column(c).Absolute().Left(4).Top(10).Bottom(10).Width(3).Radius(2).Background(p.Accent)
										}
										ui.Column(c).Gap(5).FillWidth().Children(func() {
											ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
												if num != "" {
													ui.Text(c, num).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine().Shrink(0)
												}
												ui.Text(c, title).FontSize(kit.FontBody).FontWeight(600).TextColor(p.InkStrong).SingleLine().Shrink(1)
												if hit.shut {
													pill(c, locales.FindModalClosed(), false).FontSize(kit.FontCaption).SingleLine().Shrink(0)
												}
												ui.Column(c).Grow(1)
												if n > 1 {
													kit.TagText(c, locales.FindModalMatches(n), p.Accent, p.AccentSoft, ui.Color{}).Shrink(0)
												}
												ui.Text(c, a.hitWhen(hit)).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine().Shrink(0)
											})
											spans := findSpans(hit.snippet, terms, p)
											titled := hit.task != 0 && hit.key == "" // the title is the head already
											if titled {
												spans, who = []ui.Span{{Text: sub}}, ""
											}
											for k := range spans {
												if spans[k].Weight == 0 {
													spans[k].Color = p.Ink2
												}
												spans[k].Size = kit.FontBody
											}
											if who != "" {
												spans = append([]ui.Span{{Text: who + "  ", Color: p.Ink2, Size: kit.FontCaption, Weight: 600}}, spans...)
											}
											if !titled || sub != "" {
												ui.RichText(c, spans...).LineHeight(1.45).MaxLines(2)
											}
										})
									})
									switch {
									case picked:
										// A bar of the accent on its left, as well as the ring.
										row.Background(p.Hover).Border(1, p.Accent.Alpha(0.65))
									case row.Hovered():
										row.Background(p.Card2)
									}
									if picked && a.findReveal {
										row.ScrollIntoView()
										a.findReveal = false
									}
									// A click shows its hits on the right; Return opens it.
									if row.Clicked() {
										a.findPick, a.findFocus = i, true
									}
								}
							})
						})
						chosen = a.findSide(c, hits[a.findPick], terms, p)
					})
				}
			})
			ui.Row(c).Gap(14).AlignItems(ui.Center).Wrap().Margin(6, 0, 0, 0).Children(func() {
				ui.Text(c, locales.FindModalPreviewHint()).FontSize(kit.FontCaption).TextColor(p.Ink2)
				for _, k := range [][2]string{{"↑↓", locales.FindModalSelect()}, {"↩", locales.CommonOpen()}, {"esc", locales.CommonClose()}, {shortcutSymbols(a.shortcut("search")), locales.FindModalAll()}, {shortcutSymbols(a.shortcut("findInConversation")), locales.FindModalHere()}} {
					keyHint(c, p, k[0], k[1])
				}
			})
		})
	})
	if chosen != nil {
		a.openHit(*chosen)
	}
}

// findNote says why there is nothing, or what was not searched.
func (a *App) findNote(s appstate.Snapshot, hits int) string {
	if utf8.RuneCountInString(strings.TrimSpace(a.findText)) == 0 {
		if a.findDir != "" && a.findScope == findAll {
			if hits > 0 {
				return ""
			}
			if a.findHidden > 0 {
				return locales.FindModalOnlyClosedHere(a.findHidden)
			}
			if a.findOnlyClosed {
				return locales.FindModalNoClosedInFolder(shortPath(a.findDir))
			}
			return locales.FindModalNoTasksInFolder(shortPath(a.findDir))
		}
		if a.findScope == findHere {
			return locales.FindModalEnterHere()
		}
		return locales.FindModalEnterAll()
	}
	query := strings.TrimSpace(a.findText)
	// Until heya answers these words, what is hidden is only what the App
	// has: say it is still looking, not that nothing else matched.
	// The work records count too: 只有工作记录命中 waits for them.
	if hits == 0 && (s.Find.Busy || a.findAsked != query || (reviewShown(s) && s.Review.Searching)) {
		return locales.FindModalSearching()
	}
	// The work records asked for and not searched: said over whatever else
	// is listed, the folder and closed notes too.
	if failed := a.findRecordFailed(s); failed != "" && a.findRecords && (a.findScope == findAll || a.findWider) {
		return locales.FindModalRecordsFailed(failed)
	}
	if hits == 0 && s.Find.Query == query && s.Find.Err != "" {
		return locales.FindModalNoResponse(s.Find.Err)
	}
	if hits == 0 && a.findHidden > 0 {
		return locales.FindModalOnlyClosedMatches(a.findHidden)
	}
	if hits == 0 && (a.findOnlyClosed || a.findDir != "") {
		if a.findDir != "" {
			if a.findOnlyClosed {
				return locales.FindModalNoClosedFolderMatches(shortPath(a.findDir))
			}
			return locales.FindModalNoFolderMatches(shortPath(a.findDir))
		}
		return locales.FindModalNoClosedMatches()
	}
	if hits == 0 && a.findMainHidden > 0 && a.findRecordsHidden > 0 {
		return locales.FindModalOnlyMainAndRecordMatches(a.findMainHidden, a.findRecordsHidden)
	}
	if hits == 0 && a.findMainHidden > 0 {
		return locales.FindModalOnlyMainMatches(a.findMainHidden)
	}
	if hits == 0 && a.findRecordsHidden > 0 {
		return locales.FindModalOnlyRecordMatches(a.findRecordsHidden)
	}
	if a.findWider {
		if hits == 0 {
			return locales.FindModalNoneAnywhere()
		}
		return locales.FindModalWiderResults()
	}
	answered := s.Find.Query == strings.TrimSpace(a.findText) && s.Find.Err == ""
	older := ""
	if !answered && s.HasOlder && (a.findScope == findAll || a.sel == selChat) {
		older = locales.FindModalOlderNote()
	}
	if hits == 0 {
		if older != "" {
			return locales.FindModalNoMatchesOlder()
		}
		return locales.FindModalNoMatches()
	}
	if hits >= findShown {
		if older != "" {
			return locales.FindModalLatestOnlyOlder(findShown)
		}
		return locales.FindModalLatestOnly(findShown)
	}
	return strings.TrimSpace(older)
}
