package github

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo/i18n"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// The GitHub page (docs/design.md「Heya 的 GitHub 页」): heya's daily GitHub
// picks, under Research in the Review group (老板 「我不怎么看
// Discord，希望在 heya 里加一个模块用来看每日的推送」). The days run along the
// top, newest first; a day opens with its numbers, then its picks as cards,
// each with a few sentences on what it does when the job wrote them.
// New task, on a card or for the whole day, opens the new task form with it
// filled in.

// Host connects the GitHub page to the main window.
type Host interface {
	// Markdown renders the fallback digest on the UI thread.
	Markdown(c *ui.Context, text string)
	// StartTask opens a task draft on the UI thread.
	StartTask(text string)
	// TabNote draws the shared tab subtitle on the UI thread.
	TabNote(c *ui.Context, note string)
	// LanguagePill draws a repository language label on the UI thread.
	LanguagePill(c *ui.Context, language string)
}

type Page struct {
	host Host
	day  string
}

func New(h Host) *Page { return &Page{host: h} }

// Left clears the selected day so the next visit opens on the newest one.
func (p *Page) Left() { p.day = "" }

// githubIndex is where day is in days: the newest for "" or a day no longer
// listed, -1 when there are none.
func githubIndex(days []heyaapi.GitHubDay, day string) int {
	for i, item := range days {
		if item.Date == day {
			return i
		}
	}
	if len(days) == 0 {
		return -1
	}
	return 0
}

// githubText is a day's text without its first line when that is only the
// title (「GitHub 精选 <date>」, bold or not): the page shows the date already.
func githubText(day heyaapi.GitHubDay) string {
	first, rest, _ := strings.Cut(strings.TrimLeft(day.Text, "\n"), "\n")
	if strings.TrimSpace(strings.Trim(strings.TrimSpace(first), "*")) == "GitHub 精选 "+day.Date { // l10n:content 匹配服务端发来的文字
		return strings.TrimLeft(rest, "\n")
	}
	return day.Text
}

// githubBody is a day's text as Discord shows it, each line on its own:
// Markdown would run a pick's three lines into one. For a day the cards
// can't be read from.
func githubBody(day heyaapi.GitHubDay) string {
	lines := strings.Split(githubText(day), "\n")
	for i := range len(lines) - 1 {
		if strings.TrimSpace(lines[i]) != "" && strings.TrimSpace(lines[i+1]) != "" {
			lines[i] = strings.TrimRight(lines[i], " ") + "  "
		}
	}
	return strings.Join(lines, "\n")
}

// githubPick is one repository as heya writes it: 「owner/repo（语言，今日 +N★）」,
// a line on what it is, its link.
type githubPick struct {
	Repo, Lang, Stars, About, URL string
}

type githubSection struct {
	Title string
	Picks []githubPick
}

// githubDigest is a day's text read into its groups (「和你相关」「综合热门」)
// and the lines outside any pick, such as the day's trend.
type githubDigest struct {
	Sections []githubSection
	Notes    []string
}

func (d githubDigest) picks() int {
	n := 0
	for _, section := range d.Sections {
		n += len(section.Picks)
	}
	return n
}

var (
	githubRepoLine = regexp.MustCompile(`^(?:[-*]\s+)?\**([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)\**\s*(?:[（(]([^）)]*)[）)])?\s*$`)
	githubLink     = regexp.MustCompile(`^(?:[-*]\s+)?<?(https?://\S+?)>?$`)
	githubHeading  = regexp.MustCompile(`^(?:#+\s*)?\*\*([^*]+)\*\*$|^#+\s+(.+)$`)
)

// markdownMarks are what a preview line drops, so「**安全速报**」reads as
// 安全速报.
var markdownMarks = strings.NewReplacer("**", "", "__", "", "`", "")

// parseGitHub reads the picks out of a day's text; a text in another shape
// gives none, and the page shows it as Markdown.
func parseGitHub(text string) githubDigest {
	var d githubDigest
	var pick *githubPick
	for _, raw := range strings.Split(text, "\n") {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		if m := githubHeading.FindStringSubmatch(line); m != nil && !strings.Contains(line, "/") {
			d.Sections = append(d.Sections, githubSection{Title: strings.TrimSpace(m[1] + m[2])})
			pick = nil
			continue
		}
		if m := githubRepoLine.FindStringSubmatch(line); m != nil {
			if len(d.Sections) == 0 {
				d.Sections = append(d.Sections, githubSection{})
			}
			lang, stars := githubMeta(m[2])
			section := &d.Sections[len(d.Sections)-1]
			section.Picks = append(section.Picks, githubPick{Repo: m[1], Lang: lang, Stars: stars})
			pick = &section.Picks[len(section.Picks)-1]
			continue
		}
		if m := githubLink.FindStringSubmatch(line); m != nil && pick != nil && pick.URL == "" {
			pick.URL = m[1]
			continue
		}
		if pick != nil && pick.URL == "" {
			pick.About = strings.TrimSpace(pick.About + " " + markdownMarks.Replace(line))
			continue
		}
		d.Notes = append(d.Notes, markdownMarks.Replace(line))
		pick = nil
	}
	for i := range d.Sections {
		for j := range d.Sections[i].Picks {
			if p := &d.Sections[i].Picks[j]; p.URL == "" {
				p.URL = "https://github.com/" + p.Repo
			}
		}
	}
	return d
}

// githubMeta splits「Rust，今日 +2275★」into the language and the stars.
func githubMeta(meta string) (lang, stars string) {
	parts := strings.FieldsFunc(meta, func(r rune) bool { return r == '，' || r == ',' })
	for _, part := range parts {
		part = strings.TrimSpace(part)
		switch {
		case strings.ContainsAny(part, "★⭐") || strings.Contains(part, "star"):
			stars = strings.TrimSpace(strings.Join([]string{stars, part}, " "))
		case lang == "":
			lang = part
		}
	}
	return lang, stars
}

func githubDayLabel(date string) (string, string) {
	t, err := time.Parse("2006-01-02", date)
	if err != nil {
		return date, ""
	}
	return t.Format("01-02"), i18n.FormatDate(kit.Fallback(i18n.Locale(), locales.Catalog.Source()), t, i18n.DateOptions{Skeleton: "EEE"})
}

func (page *Page) View(c *ui.Context, r appstate.ReviewView, side float32) {
	p := kit.Colors(c.Theme().Dark)
	days := r.GitHub
	i := githubIndex(days, page.day)
	ui.Column(c).Fill().Padding(16, side, 0, side).Gap(14).Children(func() {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Column(c).Grow(1).Children(func() {
				subtitle := locales.GithubDailyPicks()
				if i >= 0 {
					subtitle = locales.GithubDailyPicksDate(days[i].Date)
				}
				page.host.TabNote(c, subtitle) // the tab says 精选
			})
			if i >= 0 && kit.OutlineButton(c, locales.GithubNewTask()).Tooltip(locales.GithubDayTaskTip()).Clicked() {
				page.host.StartTask(githubDayPrompt(days[i]))
			}
		})
		if len(days) > 0 {
			page.githubDays(c, days, i)
		}
		if r.GitHubErr != "" {
			kit.ErrorRow(c, r.GitHubErr)
		}
		if r.GitHubReady && len(days) == 0 {
			ui.Text(c, locales.GithubNoPicks()).FontSize(kit.FontBody).TextColor(p.Ink2)
		}
		if i >= 0 {
			ui.Scroll(c).Grow(1).FillWidth().Children(func() {
				page.githubPicks(c, days[i])
			})
		}
	})
}

// githubDays is the row of days, newest on the left, the one shown filled.
func (page *Page) githubDays(c *ui.Context, days []heyaapi.GitHubDay, shown int) {
	p := kit.Colors(c.Theme().Dark)
	ui.ScrollHorizontal(c).FillWidth().Children(func() {
		ui.Row(c).Gap(6).Padding(0, 0, 4, 0).Children(func() {
			for j, day := range days {
				date, weekday := githubDayLabel(day.Date)
				chip := ui.ButtonBase(c).Padding(5, 11).Radius(kit.RadiusControl).Border(1, p.Line).Label(day.Date)
				ink, sub := p.Ink, p.Ink3
				if j == shown {
					chip.Background(p.Accent).Border(1, p.Accent)
					ink, sub = p.OnAccent, p.OnAccent
				} else if chip.Hovered() {
					chip.Background(p.Card2)
				}
				chip.Children(func() {
					ui.Row(c).Gap(5).AlignItems(ui.Center).Children(func() {
						ui.Text(c, date).FontSize(kit.FontBody).TextColor(ink)
						if weekday != "" {
							ui.Text(c, weekday).FontSize(kit.FontCaption).TextColor(sub)
						}
					})
				})
				if chip.Clicked() {
					page.day = day.Date
				}
			}
		})
	})
}

var githubStarCount = regexp.MustCompile(`\+?([0-9][0-9,]*)`)

// githubStat is one number of the summary: the number, what it counts, and
// the detail under it.
type githubStat struct{ value, label, detail string }

// githubStats are the summary's numbers: how many picks and how many for the
// owner, the pick that gained the most stars today, the most common language.
func githubStats(d githubDigest) []githubStat {
	total, mine := 0, 0
	var top githubPick
	topStars := -1
	langs := map[string]int{}
	for _, section := range d.Sections {
		for _, pick := range section.Picks {
			total++
			if strings.Contains(section.Title, "你") { // l10n:content 匹配服务端发来的文字
				mine++
			}
			if m := githubStarCount.FindStringSubmatch(pick.Stars); m != nil {
				if n, err := strconv.Atoi(strings.ReplaceAll(m[1], ",", "")); err == nil && n > topStars {
					top, topStars = pick, n
				}
			}
			if pick.Lang != "" {
				langs[pick.Lang]++
			}
		}
	}
	repos := githubStat{fmt.Sprint(total), locales.GithubRepositories(), ""}
	if mine > 0 {
		repos.detail = locales.GithubForYou(mine)
	}
	stats := []githubStat{repos}
	if topStars >= 0 {
		_, name, _ := strings.Cut(top.Repo, "/")
		stats = append(stats, githubStat{fmt.Sprintf("+%d★", topStars), locales.GithubTopGainer(), name})
	}
	lang, most := "", 0
	for name, n := range langs {
		if n > most || n == most && name < lang {
			lang, most = name, n
		}
	}
	if lang != "" {
		stats = append(stats, githubStat{lang, locales.GithubMostCommon(), locales.GithubOfTotal(most, total)})
	}
	return stats
}

// githubStatsRow is the day's numbers over its picks.
func githubStatsRow(c *ui.Context, d githubDigest) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).FillWidth().Gap(10).Children(func() {
		for _, stat := range githubStats(d) {
			ui.Column(c).Grow(1).Shrink(1).Basis(0).Gap(2).Padding(12, 14).Radius(kit.RadiusBox).Background(p.Card).Border(1, p.Line).Children(func() {
				ui.Text(c, stat.label).FontSize(kit.FontCaption).TextColor(p.Ink3)
				ui.Text(c, stat.value).FontSize(kit.FontTitle).Bold().TextColor(p.InkStrong).SingleLine()
				if stat.detail != "" {
					ui.Text(c, stat.detail).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine()
				}
			})
		}
	})
}

// githubPicks is a day's numbers, then its picks as cards by group; a text
// the cards can't be read from is shown as it came. The trend line heya ends
// the day with is left out.
func (page *Page) githubPicks(c *ui.Context, day heyaapi.GitHubDay) {
	p := kit.Colors(c.Theme().Dark)
	digest := parseGitHub(githubText(day))
	ui.Column(c).FillWidth().Gap(18).Padding(2, 0, 24, 0).Children(func() {
		if digest.picks() == 0 {
			page.host.Markdown(c, githubBody(day))
			return
		}
		githubStatsRow(c, digest)
		for _, section := range digest.Sections {
			if len(section.Picks) == 0 {
				continue
			}
			ui.Column(c).FillWidth().Gap(8).Children(func() {
				if section.Title != "" {
					ui.Row(c).Gap(6).AlignItems(ui.Center).Padding(0, 2).Children(func() {
						ui.Text(c, section.Title).FontSize(kit.FontBody).Bold().TextColor(p.Ink2)
						ui.Text(c, fmt.Sprint(len(section.Picks))).FontSize(kit.FontBody).TextColor(p.Ink3)
					})
				}
				kit.NavGroup(c, func() {
					for j, pick := range section.Picks {
						if j > 0 {
							kit.NavRule(c)
						}
						page.githubPickRow(c, pick, day.Intros[pick.Repo])
					}
				})
			})
		}
	})
}

// githubPickRow is one repository: its name, language and stars, the line heya
// wrote on it, and the few sentences on what it does when the day has them
//.
func (page *Page) githubPickRow(c *ui.Context, pick githubPick, intro string) {
	p := kit.Colors(c.Theme().Dark)
	owner, name, _ := strings.Cut(pick.Repo, "/")
	ui.Column(c).FillWidth().Gap(5).Padding(12, 14, 8, 14).Children(func() {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Row(c).Gap(4).Grow(1).Shrink(1).AlignItems(ui.Baseline).Children(func() {
				ui.Text(c, owner+" /").FontSize(kit.FontEmphasis).TextColor(p.Ink3).SingleLine()
				ui.Text(c, name).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong).SingleLine().Shrink(1)
			})
			if pick.Lang != "" {
				page.host.LanguagePill(c, pick.Lang)
			}
			if pick.Stars != "" {
				ui.Text(c, pick.Stars).FontSize(kit.FontBody).TextColor(p.Accent)
			}
		})
		if pick.About != "" {
			about := ui.Text(c, pick.About).FontSize(kit.FontBody).LineHeight(1.45).Pretty().Selectable()
			if intro != "" {
				about.TextColor(p.Ink)
			} else {
				about.TextColor(p.Ink2)
			}
		}
		if intro != "" {
			ui.Text(c, intro).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.6).Pretty().Selectable().Padding(2, 0, 0, 0)
		}
		ui.Row(c).Gap(2).Padding(2, 0, 0, 0).Children(func() {
			if kit.AccentTextButton(c, locales.GithubOpenGitHub()).Tooltip(pick.URL).Clicked() {
				c.OpenURL(pick.URL)
			}
			if kit.CompactOutlineButton(c, locales.GithubNewTask()).Tooltip(locales.GithubRepoTaskTip()).Clicked() {
				page.host.StartTask(githubPickPrompt(pick))
			}
		})
	})
}

// githubPickPrompt starts a task about one repository; the owner writes
// what to do after it.
func githubPickPrompt(pick githubPick) string {
	if pick.About != "" {
		return locales.GithubPickPromptAbout(pick.Repo, pick.URL, pick.About)
	}
	return locales.GithubPickPrompt(pick.Repo, pick.URL)
}

// githubDayPrompt starts a task about a whole day: its text, then the
// owner's words.
func githubDayPrompt(day heyaapi.GitHubDay) string {
	return locales.GithubDayPrompt(day.Date, githubText(day))
}
