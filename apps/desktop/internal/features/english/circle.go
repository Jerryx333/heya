package english

import (
	"context"
	"encoding/json"
	"os/user"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/features"
)

type CircleProfile struct {
	Key, Name     string
	Gifts         map[string]int
	Named, Hidden bool
	Throws        *bool // takes things thrown; nil from a cloud before it
}
type CirclePeer struct {
	Key, Name      string
	Gifts          map[string]int
	Online, Active bool
	Away           bool `json:"away"` // page open but idle/locked (here=2)
	Today, Streak  int
	Seen           int64 // when the page was last open with input, unix ms; 0 unknown
}
type CircleView struct {
	Log   []ThrowLog     `json:"log"`
	Me    *CircleProfile `json:"me"`
	Peers []CirclePeer   `json:"peers"`
	// Ammo is what I can throw; nil from a heya before it, which shows no throwing.
	Ammo  *int `json:"ammo"`
	Prefs struct {
		NotifyStarts bool `json:"notifyStarts"`
		// OnlineToast is the seconds Heya shows someone come online, 0 off
		//; nil from a heya before it, which has no such banner.
		OnlineToast *int `json:"onlineToast"`
	} `json:"prefs"`
}

func (v CircleView) Summary() string {
	names := []string{}
	for _, p := range v.Peers {
		if p.Online && !p.Away { // an away person is not counted as online
			names = append(names, p.Name)
		}
	}
	if len(names) == 0 {
		return t().CircleNobody
	}
	all := strings.Join(names, t().CircleSeparator)
	if len([]rune(all)) > 20 {
		all = t().CircleTruncated(string([]rune(all)[:16]), len(names))
	}
	return t().CircleSummary(len(names), all)
}

// circlePeerRank orders online, then away, then offline. The cloud
// already sends peers in that order and sorts names within a group; the stable
// sort here only regroups them, so an older cloud or a hand-made demo list
// still shows the right order without disturbing the names' order.
func circlePeerRank(p CirclePeer) int {
	if p.Online && !p.Away {
		return 0
	}
	if p.Away {
		return 1
	}
	return 2
}

// ToastSeconds are the choices for how long someone come online shows: off first.
var ToastSeconds = []int{0, 3, 5, 10}

func validCircleName(name string) bool {
	n := len([]rune(name))
	return n >= 1 && n <= 20 && !strings.ContainsFunc(name, unicode.IsControl)
}

// macAccountName is what the unnamed prompt starts with: the Mac
// account's full name, or its short one when the account has none.
var macAccountName = func() string {
	u, err := user.Current()
	if err != nil || u == nil {
		return ""
	}
	return cleanCircleName(u.Name, u.Username)
}

// cleanCircleName is a name the service takes: at most 20 characters,
// no control characters, and the short name where the full one is empty.
func cleanCircleName(full, short string) string {
	clean := func(s string) string {
		s = strings.Map(func(r rune) rune {
			if unicode.IsControl(r) {
				return -1
			}
			return r
		}, s)
		s = strings.TrimSpace(s)
		if rs := []rune(s); len(rs) > 20 {
			s = string(rs[:20])
		}
		return s
	}
	name := clean(full)
	if name == "" {
		name = clean(short)
	}
	return name
}

func (m *Model) RefreshCircle() {
	m.circleEpoch++
	epoch := m.circleEpoch
	m.fc.Run(func() {
		// Away is a foreground page that is idle (>=5 min) or locked. An
		// unreadable idle time counts as recent input, so we never guess away
		//. API major 1 supports the v2 request including away.
		idle, locked := float64(-1), false
		if m.fc.InputIdle != nil {
			idle, locked = m.fc.InputIdle()
		}
		away := locked || (idle >= 0 && idle >= 300)
		path := "/api/circle?app=english&v=2"
		if away {
			path += "&away=1"
		}
		// The cloud keeps report time minus idle as Seen, so the polls of the
		// idle minutes before away do not move it.
		// More than a day idle is sent as a day (the most heya passes on), not
		// dropped: a missing idle would read as input just now (review 2).
		if idle >= 0 {
			path += "&idle=" + strconv.Itoa(int(min(idle, 86400)))
		}
		data, err := m.fc.Get(m.bg, path)
		var v CircleView
		if err == nil {
			err = json.Unmarshal(data, &v)
		}
		if err == nil {
			sort.SliceStable(v.Peers, func(i, j int) bool { return circlePeerRank(v.Peers[i]) < circlePeerRank(v.Peers[j]) })
		}
		m.fc.Update(func() {
			if epoch != m.circleEpoch {
				return
			}
			m.circleIn = true
			m.CircleError = err != nil
			if err != nil {
				m.Circle = nil
				return
			}
			m.Circle = &v
			if v.Me != nil && !v.Me.Named && !m.circleDraftFilled {
				// The prompt starts with the Mac account's name, once;
				// a name typed or cleared after that is left alone.
				m.CircleNameDraft, m.circleDraftFilled = macAccountName(), true
			}
			m.updateThrowReceipt()
		})
	})
}
func (m *Model) startCircle() {
	if m.circleStop != nil {
		m.circleStop()
	}
	ctx, cancel := context.WithCancel(m.bg)
	m.circleStop = cancel
	m.RefreshCircle()
	go func() {
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				m.fc.Update(func() {
					if ctx.Err() == nil {
						m.RefreshCircle()
					}
				})
			}
		}
	}()
}
func (m *Model) SaveCircle(path string, fields map[string]any) {
	if m.CircleSaving {
		return
	}
	if raw, ok := fields["name"].(string); ok && !validCircleName(raw) {
		m.CircleSaveError = "invalid"
		return
	}
	m.CircleSaving = true
	m.CircleSaveError = ""
	body, _ := json.Marshal(fields)
	m.fc.Run(func() {
		_, err := m.fc.Post(m.bg, path, body)
		m.fc.Update(func() {
			m.CircleSaving = false
			if err != nil {
				m.CircleSaveError = "failed"
			} else {
				m.RefreshCircle()
			}
		})
	})
}
func (p *page) circle(c *ui.Context, col features.Colors) {
	m := p.m
	if m.CircleError {
		note(c, col, t().CircleUnavailable)
		return
	}
	if m.Circle == nil || m.Circle.Me == nil {
		return
	}
	v := m.Circle
	card(c, col, func() {
		ui.Column(c).Gap(3).Children(func() {
			ui.Text(c, t().CircleTitle).FontSize(15).FontWeight(600).TextColor(col.InkStrong)
			ui.Text(c, v.Summary()).FontSize(12.5).TextColor(col.Ink2)
		})
		p.throwBar(c, col)
		if v.Me.Named && v.Me.Hidden {
			ui.Row(c).Children(func() {
				ui.Text(c, t().CircleHidden).FontSize(11.5).TextColor(col.Ink2).Padding(2, 8).Radius(5).Background(col.Card2)
			})
		}
		if len(v.Peers) == 0 {
			ui.Text(c, t().CircleEmpty).FontSize(13).TextColor(col.Ink2)
		}
		if len(v.Peers) > 0 {
			ui.Column(c).FillWidth().Radius(features.BoxRadius).Border(1, col.Line).Clip().Children(func() {
				for i, peer := range v.Peers {
					if i > 0 {
						ui.Box(c).FillWidth().Height(1).Background(col.Line)
					}
					p.circlePeer(c, col, peer)
				}
			})
		}
		p.throwDetails(c, col)
	})
}

// circlePeer is one companion: the name's first
// letter in a round badge with the state's dot on its corner, the name over
// today's count, and the state on the right — 正在练 in a tinted tag. Someone
// away is listed dimmer; the word on the right says so, not only the dot.
func (p *page) circlePeer(c *ui.Context, col features.Colors, peer CirclePeer) {
	tone, status := col.Ink3, seenAgo(peer.Seen, time.Now())
	switch {
	case peer.Away: // idle/locked: a grey-yellow dot, with when they were last seen in words
		tone, status = col.Amber, t().CircleAway(seenAgo(peer.Seen, time.Now()))
	case peer.Active:
		tone, status = col.Accent, t().CircleActive
	case peer.Online:
		tone, status = col.Accent, t().CircleOnline
	}
	row := ui.Row(c.Key(peer.Key)).FillWidth().Gap(10).Padding(8, 10).AlignItems(ui.Center)
	if !peer.Online && !peer.Away {
		row.Opacity(0.72)
	}
	row.Children(func() {
		badge := ui.Box(c).Size(34, 34).Radius(17).Background(col.Card2)
		if peer.Online {
			badge.Background(tone.Alpha(0.14))
		}
		if item, ok := ui.Drop[throwDrag](badge); ok {
			m := p.m
			m.Throw(peer.Key, peer.Name, string(item))
		}
		badge.Children(func() {
			ink := col.Ink2
			if peer.Online {
				ink = tone
			}
			ui.Text(c, initial(peer.Name)).FontSize(14).FontWeight(600).TextColor(ink).Margin(ui.Auto)
			ui.Box(c).Absolute().Right(-1).Bottom(-1).Size(11, 11).Radius(6).Background(tone).Border(2, col.Card).Label(status)
		})
		ui.Column(c).Grow(1).Gap(2).Children(func() {
			name := col.InkStrong
			if !peer.Online {
				name = col.Ink2
			}
			ui.Row(c).Gap(3).AlignItems(ui.Center).Children(func() {
				ui.Text(c, peer.Name).FontSize(14).FontWeight(500).TextColor(name).MaxLines(1)
				giftIcons(c, peer.Gifts, 8, 12)
			})
			stats := t().CircleStats(peer.Today, peer.Streak)
			if !peer.Active {
				stats = status + " · " + stats
			}
			ui.Text(c, stats).FontSize(12).TextColor(col.Ink2).Wrap()
		})
		if peer.Active {
			ui.Text(c, status).FontSize(12).TextColor(tone).FontWeight(500).Padding(2, 8).Radius(5).Background(tone.Alpha(0.12))
		}
		p.throwButton(c, col, peer)
	})
}

// seenAgo is what an away companion's row says:
// how long since their page was last open, or 离线 when the cloud has no time.
func seenAgo(seen int64, now time.Time) string {
	if seen <= 0 {
		return t().CircleOffline
	}
	ago := now.Sub(time.UnixMilli(seen))
	switch {
	case ago < time.Minute:
		return t().CircleSeenNow
	case ago < time.Hour:
		return t().CircleSeenMinutes(int(ago / time.Minute))
	case ago < 24*time.Hour:
		return t().CircleSeenHours(int(ago / time.Hour))
	}
	return t().CircleSeenDays(int(ago / (24 * time.Hour)))
}

// initial is the first letter of a name, upper-cased, for its badge.
func initial(name string) string {
	for _, r := range strings.TrimSpace(name) {
		return string(unicode.ToUpper(r))
	}
	return "?"
}

// circleNamePrompt asks for a name at the top of the entry page (// 「朋友不知道要起名，因为输入框在页面最底下」): the card sits under the
// numbers and above today's sentences, with the Mac account's name already in
// the field; the bottom companions card keeps only the title and the list.
// It looks like the other cards: a
// companion-style badge with the draft's first letter, the words, and a
// compact field and button — beside them in a wide window, under them in the
// column, where the two would otherwise be squeezed.
func (p *page) circleNamePrompt(c *ui.Context, col features.Colors) {
	m := p.m
	card(c, col, func() {
		inline := p.namePromptInline()
		ui.Row(c).FillWidth().Gap(10).AlignItems(ui.Center).Children(func() {
			ui.Box(c).Size(34, 34).Radius(17).Background(col.Card2).Children(func() {
				ui.Text(c, initial(m.CircleNameDraft)).FontSize(14).FontWeight(600).TextColor(col.Ink2).Margin(ui.Auto)
			})
			ui.Column(c).Grow(1).Gap(2).MinWidth(namePromptWordsMin).Children(func() {
				ui.Text(c, t().CircleNameTitle).FontSize(15).FontWeight(600).TextColor(col.InkStrong)
				ui.Text(c, t().CircleNameWhy).FontSize(12).TextColor(col.Ink2)
			})
			if inline {
				p.namePromptForm(c, col)
			}
		})
		if !inline {
			ui.Column(c).FillWidth().Padding(0, 0, 0, 44).Children(func() { p.namePromptForm(c, col) })
		}
	})
}

// namePromptInline is when the field and button fit beside the words: a page
// in its own wide window, not the 420-wide column.
func (p *page) namePromptInline() bool {
	return p.w <= 0 || p.w >= namePromptInlineFrom
}

const (
	namePromptInlineFrom = 620 // the field, button and words side by side
	namePromptWordsMin   = 160 // the words keep at least this before wrapping
	namePromptFieldWidth = 180 // a compact field, still room for a name
)

// namePromptForm is the name field, its compact button and the small word
// while saving or after a failure, under the field.
func (p *page) namePromptForm(c *ui.Context, col features.Colors) {
	m := p.m
	ui.Column(c).Gap(4).Children(func() {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Wrap().Children(func() {
			input := ui.TextInput(c.Key("circle-name-prompt"), &m.CircleNameDraft).Label(t().CircleName).
				Placeholder(t().CircleName).Width(namePromptFieldWidth).Height(34).FontSize(13.5).
				TextColor(col.Ink).Background(col.Card).Border(1, col.ButtonLine).
				Radius(features.ControlRadius).Padding(7, 10)
			if input.Changed() {
				m.circleDraftFilled = true
			}
			claim := ui.ButtonBase(c.Key("circle-name-claim")).Height(34).Padding(0, 11).
				Radius(features.ControlRadius).Border(1, col.ButtonLine).Label(t().CircleClaim)
			if claim.Hovered() {
				claim.Background(col.Card2)
			}
			claim.Children(func() {
				ui.Text(c, t().CircleClaim).FontSize(12.5).FontWeight(500).TextColor(col.Ink).Unselectable()
			})
			if !m.CircleSaving && claim.Clicked() {
				m.SaveCircle("/api/circle/profile", map[string]any{"name": strings.TrimSpace(m.CircleNameDraft), "hidden": false})
			}
		})
		if m.CircleSaving {
			ui.Text(c, t().CircleSaving).FontSize(11.5).TextColor(col.Ink2)
		}
		if m.CircleSaveError != "" {
			ui.Text(c, m.circleSaveError()).FontSize(11.5).TextColor(col.Danger)
		}
	})
}

func (p *page) circleName(c *ui.Context, col features.Colors, first bool) {
	m := p.m
	label := t().CircleName
	if first {
		label = t().CircleFirstName
	}
	ui.Text(c, label).FontSize(13).TextColor(col.Ink)
	ui.TextInput(c.Key("circle-name"), &m.CircleName).Placeholder(t().CircleName).FillWidth()
	if !m.CircleSaving && wide(c, col, "circle-save", t().CircleConfirm, true).Clicked() {
		fields := map[string]any{"name": strings.TrimSpace(m.CircleName)}
		if first {
			fields["hidden"] = false
		}
		m.SaveCircle("/api/circle/profile", fields)
	}
	if m.CircleSaving {
		ui.Text(c, t().CircleSaving).FontSize(12).TextColor(col.Ink2)
	}
	if m.CircleSaveError != "" {
		note(c, col, m.circleSaveError())
	}
	if first {
		ui.Text(c, t().CirclePrivacy).FontSize(12).TextColor(col.Ink2)
	}
}
func (p *page) circleSettings(c *ui.Context, col features.Colors) {
	m := p.m
	if m.Circle == nil || m.Circle.Me == nil {
		return
	}
	section(c, col, t().CircleTitle)
	p.circleName(c, col, !m.Circle.Me.Named)
	hidden, notify := m.Circle.Me.Hidden, m.Circle.Prefs.NotifyStarts
	toggle(c, col, "circle-hidden", t().CircleHide, &hidden)
	toggle(c, col, "circle-notify", t().CircleNotify, &notify)
	if in := m.Circle.Me.Throws; in != nil {
		takes := *in
		toggle(c, col, "circle-throws", tw().Settings, &takes)
		if takes != *in && !m.CircleSaving {
			m.SaveCircle("/api/circle/profile", map[string]any{"throws": takes})
		}
	}
	if m.Circle.Prefs.OnlineToast != nil {
		pickedToast := slices.Index(ToastSeconds, *m.Circle.Prefs.OnlineToast)
		if pickedToast < 0 {
			pickedToast = slices.Index(ToastSeconds, 5)
		}
		labels := []string{t().SoundOff}
		for _, n := range ToastSeconds[1:] {
			labels = append(labels, t().CardsSeconds(n))
		}
		ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
			ui.Text(c, t().CircleOnlineToast).FontSize(13.5).TextColor(col.Ink).Grow(1)
			if ui.Segmented(c.Key("circle-toast"), &pickedToast, labels...).Label(t().CircleOnlineToast).Changed() && !m.CircleSaving {
				m.SaveCircle("/api/circle/prefs", map[string]any{"onlineToast": ToastSeconds[pickedToast]})
			}
		})
	}
	if !m.CircleSaving {
		if hidden != m.Circle.Me.Hidden {
			m.SaveCircle("/api/circle/profile", map[string]any{"hidden": hidden})
		}
		if notify != m.Circle.Prefs.NotifyStarts {
			m.SaveCircle("/api/circle/prefs", map[string]any{"notifyStarts": notify})
		}
	}
}
