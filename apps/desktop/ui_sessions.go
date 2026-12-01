package main

import (
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/egoist/mygo/ui"
)

func sessionSel(id string) string        { return "session:" + id }
func waitingSessionSel(id string) string { return "waiting-session:" + id }
func agentName(agent string) string {
	switch agent {
	case "claude":
		return "Claude"
	case "codex":
		return "Codex"
	}
	return agent
}
func sessionState(state string) string {
	switch state {
	case "waiting":
		return locales.SessionsWaiting()
	case "working":
		return locales.SessionsWorking()
	case "done":
		return locales.SessionsDone()
	}
	return state
}
func (a *App) selectOwnerSession(session heyaapi.OwnerSession) {
	a.needsReport = 0
	defer a.updateTray()
	a.openedHere[session.ID] = session.Since
	if a.sel != sessionSel(session.ID) {
		a.sessionImages = map[string]*sessionImage{}
	}
	a.clearTaskTerminalError()
	a.sel, a.selCard, a.cardFocusKey, a.arrowed = sessionSel(session.ID), "", "", false
	// Every session opens at its last message: the list
	// is shared, and where the last one was scrolled to says nothing here.
	a.sessionList = ui.ListState{}
	a.sessionList.ScrollToEnd()
	a.state.CloseTaskView()
	if !a.terminalHidden {
		a.state.ShowTerminal(session.ID)
	}
	a.run(func() { a.state.MarkSessionSeen(a.context(), session) })
}
func (a *App) sessionsGroup(c *ui.Context, s appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	if foldHeading(c, a.sessionsClosed, kit.IconTerminal, locales.SessionsTitle(), len(s.OwnerSessions), false, nil) {
		a.sessionsClosed = !a.sessionsClosed
	}
	if a.sessionsClosed {
		return
	}
	navList(c, func() {
		switch {
		case len(s.OwnerSessions) > 0:
		case s.SessionsError != "":
		case !s.SessionsLoaded:
			a.skeleton(c, kit.SkeletonList, locales.SessionsLoading()).Padding(10, 12)
		default:
			ui.Text(c, locales.SessionsEmpty()).FontSize(kit.FontBody).TextColor(p.Ink2).Padding(10, 12)
		}
		// A failed refresh says so; the list, if any, is the last one read.
		if s.SessionsError != "" {
			kit.ErrorRowWith(c, locales.SessionsRefreshFailed(s.SessionsError), "", func() {
				if kit.CompactOutlineButton(c, locales.SessionsRetry()).Label(locales.SessionsRetrySessions()).Clicked() {
					a.run(func() { a.state.RefreshSessions(a.context()) })
				}
			})
		}
		labels := sessionLabels(s.OwnerSessions)
		shown, earlier := a.splitSessions(s.OwnerSessions)
		for i, session := range shown {
			if i == 0 || shown[i-1].Repo != session.Repo {
				if i > 0 {
					kit.NavRule(c)
				}
				repoHeading(c, session.Repo)
			}
			a.ownerSessionRow(c, session, false, labels)
		}
		if len(earlier) > 0 {
			if len(shown) > 0 {
				kit.NavRule(c)
			}
			fold := ui.ButtonBase(c).FillWidth().Padding(8, 12).Children(func() {
				ui.Row(c).Gap(6).AlignItems(ui.Center).Grow(1).Children(func() {
					ui.Text(c, locales.SessionsEarlier(len(earlier))).FontSize(kit.FontBody).TextColor(p.Ink3)
					ui.Spacer(c)
					chevron := "›"
					if a.earlierOpen {
						chevron = "⌄"
					}
					ui.Text(c, chevron).FontSize(kit.FontBody).TextColor(p.Ink3)
				})
			})
			if fold.Clicked() {
				a.earlierOpen = !a.earlierOpen
			}
			if a.earlierOpen {
				// Under their directories too.
				for i, session := range earlier {
					kit.NavRule(c)
					if i == 0 || earlier[i-1].Repo != session.Repo {
						repoHeading(c, session.Repo)
					}
					a.ownerSessionRow(c, session, false, labels)
				}
			}
		}
		for _, host := range s.Unreachable {
			ui.Text(c, locales.SessionsUnreachable(host)).FontSize(kit.FontCaption).TextColor(p.Ink3).Padding(8, 12)
		}
	})
}
func waitingSessionText(session heyaapi.OwnerSession, labels sessionLabelSet) (title, line string) {
	return locales.SessionsAgentWaiting(agentName(session.Agent), labels.names[session.ID]),
		strings.TrimSpace(session.Tool + " · " + session.Summary)
}

func (a *App) ownerSessionRow(c *ui.Context, session heyaapi.OwnerSession, waiting bool, labels sessionLabelSet) {
	p := kit.Colors(c.Theme().Dark)
	id := sessionSel(session.ID)
	if waiting {
		id = waitingSessionSel(session.ID)
	}
	when := a.relative(session.Since)
	if labels.hosts {
		when = session.Host + " · " + when
	}
	// navCurrent prefers Needs you when a session appears in both groups.
	row := a.navRow(c, id)
	if waiting {
		row.Children(func() {
			ui.Column(c).Grow(1).Gap(3).Children(func() {
				title, line := waitingSessionText(session, labels)
				ui.Text(c, title).FontSize(kit.FontBody).TextColor(p.Ink).SingleLine()
				ui.Text(c, line).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine()
				a.dispatchCount(c, a.state.Snapshot(), heyaapi.DispatchOwner{Kind: "session", Session: session.ID})
				ui.Text(c, when).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
			})
		})
	} else {
		// Three lines beside a square for the state (chose the
		// Ikaga-like rows and the three-way icons): what it is about and the
		// time, its last words or what it waits for, and the state in words.
		yours := session.State == "waiting" || session.State == "done" && !session.Seen
		row.Tooltip(agentName(session.Agent) + " · " + sessionState(session.State)).Children(func() {
			ui.Row(c).Grow(1).Gap(10).AlignItems(ui.Start).Children(func() {
				a.sessionTile(c, session, yours)
				ui.Column(c).Grow(1).Gap(4).Children(func() {
					ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
						ui.Text(c, labels.title(session)).FontSize(kit.FontBody).Bold().TextColor(p.Ink).SingleLine().Grow(1)
						ui.Text(c, when).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
					})
					if last := strings.TrimSpace(session.Summary); last != "" {
						line := ui.Text(c, last).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine()
						if session.State == "waiting" && session.Tool == "Bash" {
							line.Font("monospace").FontSize(kit.FontCaption)
						}
					}
					ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
						line, color, fill := p.Line, p.Ink2, ui.Color{}
						if yours {
							line, color, fill = p.AccentLine, p.Accent, p.AccentSoft
						}
						kit.TagText(c, sessionChip(session), color, fill, line).Bold()
						// The agent as a small mark, its name on hover (						// 「claude 这种改成图标占位小一些」).
						agentMark(c, session.Agent)
						a.dispatchCount(c, a.state.Snapshot(), heyaapi.DispatchOwner{Kind: "session", Session: session.ID})
					})
				})
			})
		})
	}
	if row.Clicked() {
		a.selectOwnerSession(session)
	}
}
func (a *App) ownerSessionPane(c *ui.Context, s appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	var session heyaapi.OwnerSession
	for _, item := range s.OwnerSessions {
		if sessionSel(item.ID) == a.sel {
			session = item
			break
		}
	}
	if session.ID == "" {
		a.state.ShowTerminal("")
		ui.Text(c, locales.SessionsUnavailable()).Padding(24)
		return
	}
	// Resume conversation reads after a list refresh or window reopening.
	if !a.terminalHidden {
		a.state.ShowTerminal(session.ID)
	}
	view := s.Terminal
	if view.ID != session.ID {
		view = appstate.TerminalView{}
	}
	// Show the conversation, or its unavailable reason and summary.
	conversation := len(view.Messages) > 0
	// What it is about as the heading when known; the directory then leads
	// the line under it.
	heading, subtitle := session.Repo, agentName(session.Agent)+" · "+sessionState(session.State)+" · "+a.relative(session.Since)
	if session.Title != "" {
		heading, subtitle = session.Title, session.Repo+" · "+subtitle
	}
	if sessionLabels(s.OwnerSessions).hosts {
		subtitle += " · " + session.Host
	}
	ui.Column(c).Fill().Padding(24, 28).Gap(14).Children(func() {
		ui.Row(c).Gap(10).AlignItems(ui.Center).Children(func() {
			ui.Column(c).Gap(4).Grow(1).Children(func() {
				ui.Text(c, heading).FontSize(kit.FontTitle).Bold().TextColor(p.Ink).SingleLine()
				ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
					stateDot(c, session.State)
					ui.Text(c, subtitle).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine()
				})
			})
		})
		if session.State == "waiting" {
			// Heya only reads sessions: the answer is given where it runs.
			ui.Text(c, locales.SessionsHandleInTerminal()).FontSize(kit.FontBody).TextColor(p.Ink2)
		}
		if conversation {
			a.sessionConversation(c, session.ID, view.Messages).Grow(1).FillWidth()
		} else {
			ui.Scroll(c).Grow(1).FillWidth().Children(func() {
				ui.Column(c).Gap(12).FillWidth().Children(func() {
					if view.MessagesLoaded && len(view.Messages) == 0 && view.MessagesUnavailable != "" {
						ui.Text(c, conversationNote(view.MessagesUnavailable, session.State == "done")).FontSize(kit.FontBody).TextColor(p.Ink3)
					}
					if session.Summary != "" {
						// heya keeps only the first 120 characters of the last words.
						caption := locales.SessionsLastReply()
						if utf8.RuneCountInString(session.Summary) >= 120 {
							caption = locales.SessionsLastReplyTruncated()
						}
						ui.Column(c).Gap(6).FillWidth().Padding(12, 14).Radius(kit.RadiusBox).Background(p.Card).Children(func() {
							ui.Text(c, caption).FontSize(kit.FontCaption).TextColor(p.Ink3)
							a.textBlock(c, session.ID+"/summary", ui.Column(c).FillWidth(), session.Summary, func() {
								ui.Text(c, session.Summary).TextColor(p.Ink2).LineHeight(1.4).Pretty()
							})
						})
					}
				})
			})
		}
		a.dispatchStatus(c, s, heyaapi.DispatchOwner{Kind: "session", Session: session.ID})
	})
}

// splitSessions keeps the done sessions already looked at apart, for the
// Earlier fold, except the ones opened while the App runs: a click marks a
// session seen, and it must not fold away under the pointer. Both parts go
// waiting, working, done, newest first; seen or not never moves a row (heya
// sorts unseen first, which would move it on the next refresh).
func (a *App) splitSessions(all []heyaapi.OwnerSession) (shown, earlier []heyaapi.OwnerSession) {
	sorted := append([]heyaapi.OwnerSession(nil), all...)
	rank := map[string]int{"waiting": 0, "working": 1, "done": 2}
	// By project directory first, in
	// the order of their names, so a group never moves as states change.
	sort.SliceStable(sorted, func(i, j int) bool {
		x, y := sorted[i], sorted[j]
		if kx, ky := strings.ToLower(x.Repo), strings.ToLower(y.Repo); kx != ky {
			return kx < ky
		}
		if rank[x.State] != rank[y.State] {
			return rank[x.State] < rank[y.State]
		}
		if x.Since != y.Since {
			return x.Since > y.Since
		}
		return x.ID < y.ID
	})
	for _, session := range sorted {
		// Opened while the App runs, or open now: it stays, even when a turn
		// ends while the owner watches (a new since, seen at once).
		_, opened := a.openedHere[session.ID]
		if session.State == "done" && session.Seen && !opened && a.sel != sessionSel(session.ID) {
			earlier = append(earlier, session)
		} else {
			shown = append(shown, session)
		}
	}
	return shown, earlier
}

// sessionLabelSet is how rows name sessions: the repo, with the start of the
// session ID when two of one agent share it; hosts is whether rows name the
// Mac, which they do only when the list spans more than one.
type sessionLabelSet struct {
	names map[string]string
	hosts bool
}

func sessionLabels(all []heyaapi.OwnerSession) sessionLabelSet {
	count := map[string]int{}
	hosts := map[string]bool{}
	for _, session := range all {
		count[session.Repo+"\x00"+session.Agent]++
		hosts[session.Host] = true
	}
	labels := sessionLabelSet{names: map[string]string{}, hosts: len(hosts) > 1}
	for _, session := range all {
		name := session.Repo
		if count[session.Repo+"\x00"+session.Agent] > 1 {
			short := session.ID
			if len(short) > 4 {
				short = short[:4]
			}
			name += " #" + short
		}
		labels.names[session.ID] = name
	}
	return labels
}

// title is what a row calls a session: the owner's first words in it, else
// the agent's name with the start of its ID.
func (l sessionLabelSet) title(session heyaapi.OwnerSession) string {
	title := session.Title
	if title == "" {
		short := session.ID
		if len(short) > 4 {
			short = short[:4]
		}
		title = agentName(session.Agent) + " #" + short
	}
	return title
}

// stateDot is a session's state as a small dot, told apart by shape as well
// as color: waiting filled in the accent, working filled, done hollow.
func stateDot(c *ui.Context, state string) {
	p := kit.Colors(c.Theme().Dark)
	dot := ui.Column(c).Size(7, 7).Radius(4)
	switch state {
	case "waiting":
		dot.Background(p.Accent)
	case "working":
		dot.Background(p.Ink2)
	default:
		dot.Border(1.2, p.Ink3)
	}
}

// sessionTile is the row's square: a check when done (the accent while
// unseen), a spinner while it works, a raised hand while it waits.
func (a *App) sessionTile(c *ui.Context, session heyaapi.OwnerSession, yours bool) {
	if !yours && sessionDone(session.State) {
		a.taskTile(c, "done", false, false) // a task's done disc: done looks one way in the column
		return
	}
	a.statusTile(c, session.State, yours)
}

// sessionDone is whether a session's state is drawn as done: what statusTile
// draws with the check.
func sessionDone(state string) bool {
	switch state {
	case "working", "waiting", "error", "unknown":
		return false
	}
	return true
}

// statusTile is shared by Tasks and Sessions: the same square and glyph size.
// One that is yours (unseen, waiting, failed) is filled with the accent, so
// it stands out from the outlined rest at a glance (「已读未读
// 看不出来」).
func (a *App) statusTile(c *ui.Context, state string, yours bool) {
	p := kit.Colors(c.Theme().Dark)
	line, color, fill := p.Line, p.Ink3, ui.Color{}
	if yours {
		line, color, fill = p.Accent, p.OnAccent, p.Accent
	}
	ui.Box(c).Size(32, 32).Radius(kit.RadiusControl).Border(1, line).Background(fill).Unselectable().Children(func() {
		switch state {
		case "working":
			// The default muted spinner vanishes on the accent fill.
			a.spinner(c).TextColor(color).Margin(ui.Auto)
		case "waiting":
			ui.Icon(c, kit.IconHand).FontSize(18).TextColor(color).Margin(ui.Auto)
		case "error":
			ui.Icon(c, kit.IconStop).FontSize(18).TextColor(color).Margin(ui.Auto)
		case "unknown":
			ui.Icon(c, kit.IconQuestion).FontSize(18).TextColor(color).Margin(ui.Auto)
		default:
			ui.Icon(c, kit.IconCheck).FontSize(18).TextColor(color).Margin(ui.Auto)
		}
	})
}

// sessionChip is the state in words, and for one waiting, what it waits for.
func sessionChip(session heyaapi.OwnerSession) string {
	switch session.State {
	case "working":
		return locales.SessionsWorking()
	case "waiting":
		switch session.Tool {
		case "Bash":
			return locales.SessionsApproveCommand()
		case "AskUserQuestion":
			return locales.SessionsAnswerQuestion()
		case "ExitPlanMode":
			return locales.SessionsConfirmPlan()
		case "Edit", "Write", "MultiEdit", "NotebookEdit":
			return locales.SessionsApproveEdit()
		case "":
			return locales.SessionsWaiting()
		}
		return locales.SessionsApproveTool(session.Tool)
	}
	if !session.Seen {
		return locales.SessionsDoneNew()
	}
	return locales.SessionsDone()
}

// repoHeading is a directory's heading over its sessions: a band of its
// own, the name in bold, so it never reads as one of the rows (// 2026-10-29「目录看不太出来」).
func repoHeading(c *ui.Context, repo string) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Gap(6).AlignItems(ui.Center).FillWidth().Padding(7, 12).Background(p.Card2).Unselectable().Children(func() {
		ui.Icon(c, kit.IconFolder).FontSize(13).TextColor(p.Ink2)
		ui.Text(c, repo).FontSize(kit.FontBody).Bold().TextColor(p.Ink2).SingleLine()
	})
}

// agentMark is the agent as a 13-point glyph: Claude's burst, Codex's
// brackets, anything else its name.
func agentMark(c *ui.Context, agent string) {
	p := kit.Colors(c.Theme().Dark)
	icon := map[string]*ui.SVG{"claude": kit.IconClaude, "codex": kit.IconCodex}[agent]
	if icon == nil {
		ui.Text(c, agentName(agent)).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
		return
	}
	ui.Icon(c, icon).FontSize(13).TextColor(p.Ink3).Label(agentName(agent)).Tooltip(agentName(agent))
}
