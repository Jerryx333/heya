package appstate

import (
	"context"
	"encoding/json"
	"errors"
	"heya/apps/desktop/locales"
	"slices"
	"strings"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// run keeps the device known and the event stream open until ctx ends. The
// stream itself retries; this loop handles the states before it: waiting
// for the terminal's confirmation, and reconnecting after a failure.
func (s *State) run(ctx context.Context) {
	attempt := 0
	for {
		if ctx.Err() != nil {
			return
		}
		s.mu.Lock()
		api := s.api
		s.mu.Unlock()
		if api == nil {
			return
		}
		wait := s.retryWait() << min(attempt, 5)
		if wait > 30*time.Second {
			wait = 30 * time.Second
		}
		me, err := api.Me(ctx)
		if err == nil && me.Status == "active" && me.Locked == "" {
			if s.learnLocalSocket(ctx, api, me) {
				continue
			}
			err = s.checkAPIVersion(ctx, api)
		}
		if ctx.Err() != nil {
			return
		}
		switch {
		case err == nil:
			switch {
			case me.Locked != "":
				s.setDeviceInfo(ctx, me)
				s.setLoopConnection(ctx, Locked, me.Locked)
				wait = s.pollInterval()
			case me.Status == "active":
				s.setDeviceInfo(ctx, me)
				s.setLoopConnection(ctx, Connected, "")
				attempt = 0
				go s.learnRelay(ctx, api)
				s.loadInitial(ctx)
				streamErr := s.stream(ctx, api)
				if ctx.Err() != nil {
					return
				}
				if locked := lockedError(streamErr); locked != "" {
					s.setLoopConnection(ctx, Locked, locked)
				} else if !revokedOrPending(streamErr) {
					s.setLoopConnection(ctx, connectionForError(streamErr), keepError("describe", streamErr))
				}
			case me.Status == "pending":
				s.setDeviceInfo(ctx, me)
				s.setLoopConnection(ctx, WaitingForOwner, "")
				wait = s.pollInterval()
			default:
				s.setLoopConnection(ctx, Reconnecting, "")
			}
		case ctx.Err() != nil:
			return
		case lockedError(err) != "":
			s.setLoopConnection(ctx, Locked, lockedError(err))
			wait = s.pollInterval()
		case revokedOrPending(err):
			var failure *heyaapi.Error
			_ = errors.As(err, &failure)
			if failure != nil && failure.Code == "revoked" {
				s.setLoopConnection(ctx, Revoked, locales.Message("streamDeviceRevoked"))
				return
			}
			s.setLoopConnection(ctx, WaitingForOwner, "")
			wait = s.pollInterval()
		default:
			s.setLoopConnection(ctx, connectionForError(err), keepError("describe", err))
		}
		if !sleep(ctx, wait) {
			return
		}
		attempt++
	}
}

// stream keeps GET /api/events open until it fails for good or ctx ends.
func (s *State) stream(ctx context.Context, api API) error {
	pollCtx, cancelPoll := context.WithCancel(ctx)
	defer func() { cancelPoll() }()
	s.streamOpened()
	go s.pollSessions(pollCtx)
	err := api.Events(ctx, heyaapi.EventHandlers{
		Connection: func(online bool) {
			cancelPoll()
			if online {
				s.setLoopConnection(ctx, Connected, "")
				s.streamOpened()
				pollCtx, cancelPoll = context.WithCancel(ctx)
				go s.pollSessions(pollCtx)
			} else {
				s.setLoopConnection(ctx, Reconnecting, "")
			}
		},
		Event: func(event heyaapi.StreamEvent) { s.HandleEvent(event) },
		Frame: func(frame heyaapi.StreamFrame) { s.HandleFrame(ctx, frame.Name, frame.Data) },
		Reset: func() { s.HandleReset(ctx) },
	})
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if revokedOrPending(err) {
		var failure *heyaapi.Error
		if errors.As(err, &failure) && failure.Code == "revoked" {
			s.setLoopConnection(ctx, Revoked, locales.Message("streamDeviceRevoked"))
			return err
		}
		s.setLoopConnection(ctx, WaitingForOwner, "")
	}
	return err
}

// lockedError is "removed", "offline" or "unjoined" when heya turned the request away for its lock
// (403 account-…): a Mac dropped from its account answers so even to Heya's own pairing,
// which the account's roster revoked with it.
func lockedError(err error) string {
	var failure *heyaapi.Error
	if errors.As(err, &failure) && failure.Status == 403 && strings.HasPrefix(failure.Code, "account-") {
		return strings.TrimPrefix(failure.Code, "account-")
	}
	return ""
}

func revokedOrPending(err error) bool {
	var failure *heyaapi.Error
	if !errors.As(err, &failure) {
		return false
	}
	return failure.Status == 403 && (failure.Code == "revoked" || failure.Code == "pending")
}

func sleep(ctx context.Context, wait time.Duration) bool {
	if wait <= 0 {
		return ctx.Err() == nil
	}
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func (s *State) setDeviceInfo(ctx context.Context, me heyaapi.MeResponse) {
	s.mu.Lock()
	if ctx.Err() != nil { // a cancelled loop's late answer: the pairing it was for may be gone (setLoopConnection)
		s.mu.Unlock()
		return
	}
	if me.DeviceID != "" {
		s.deviceName = me.Name
	}
	if me.Fingerprint != "" {
		s.finger = me.Fingerprint
	}
	s.mu.Unlock()
	s.changed()
}

// loadInitial reads what the stream does not carry as a snapshot: the
// pending list, the tasks, the newest history page, the seats, the task
// directories and the open items.
func (s *State) loadInitial(ctx context.Context) {
	s.RefreshPending(ctx)
	s.RefreshTasks(ctx)
	s.EnsureHistory(ctx)
	s.RefreshSeats(ctx)
	s.RefreshSeatStatus(ctx)
	s.RefreshTeam(ctx)
	s.RefreshSkills(ctx)
	s.RefreshTaskDirs(ctx)
	s.RefreshTodos(ctx)
}

// streamOpened starts a new subscription: GET registers interest in the
// current daemon, so retry until its first pushed list arrives.
func (s *State) streamOpened() {
	s.mu.Lock()
	s.streamEpoch++
	s.sessionsPushed, s.seatsPushed = false, false
	s.mu.Unlock()
}

// pushedLag is how long before a sessions frame arrives heya may have read
// that list (the daemon reads remote Macs with a 3-second timeout): newlyDone
// takes a list's time as when it was asked for.
const pushedLag = 5 * time.Second

// HandleFrame applies one live SSE frame (hello, pending, tasks, progress,
// session, sessions, seat-status, or one this client does not know, which
// is ignored).
func (s *State) HandleFrame(ctx context.Context, name string, data json.RawMessage) {
	switch name {
	case "notice":
		var n struct {
			Title string `json:"title"`
			Body  string `json:"body"`
		}
		if json.Unmarshal(data, &n) == nil && n.Title != "" && s.deps.NotifyCircle != nil {
			s.deps.NotifyCircle(n.Title, n.Body)
		}
	case "circle-online":
		var n struct {
			Name    string `json:"name"`
			Title   string `json:"title"`
			Seconds int    `json:"seconds"`
		}
		if json.Unmarshal(data, &n) == nil && n.Name != "" && n.Seconds > 0 && s.deps.CircleOnline != nil {
			s.deps.CircleOnline(n.Name, n.Title, min(n.Seconds, 60))
		}
	case "hello":
		var hello struct {
			Watermark int64 `json:"watermark"`
		}
		if json.Unmarshal(data, &hello) == nil {
			s.mu.Lock()
			s.chatBoundary = hello.Watermark
			s.chatReady = true
			s.mu.Unlock()
		}
		s.setLoopConnection(ctx, Connected, "")
	case "pending":
		var frame struct {
			Count int `json:"count"`
		}
		if json.Unmarshal(data, &frame) != nil {
			return
		}
		s.mu.Lock()
		s.frameCount = frame.Count
		s.mu.Unlock()
		s.changed()
		s.highlightsStale(ctx)
		s.refreshOff(ctx, "pending", s.readPending)
	case "queue":
		var queue heyaapi.Queue
		if json.Unmarshal(data, &queue) != nil {
			return
		}
		s.mu.Lock()
		open := s.taskID
		// What left the open task's queue went in: its timeline shows it
		// now, not after the task's next step (the queue bar no longer does).
		moved := open != 0 && !sameItems(s.queue.Task(open), queue.Task(open))
		s.queue = queue
		s.mu.Unlock()
		s.changed()
		if moved {
			s.refreshOff(ctx, "task", s.refreshOpenTask)
		}
	case "tasks":
		var list heyaapi.TaskList
		if json.Unmarshal(data, &list) != nil {
			return
		}
		reported := s.newReports(list.Tasks)
		s.setTasks(list.Tasks)
		// A task's report may have closed or added open items, and a
		// scheduled turn's is one of today's digests.
		s.refreshOff(ctx, "todos", s.readTodos)
		if reported {
			s.highlightsStale(ctx)
		}
		s.refreshOff(ctx, "task", s.refreshOpenTask)
	case "progress":
		var progress Progress
		if json.Unmarshal(data, &progress) != nil {
			return
		}
		s.mu.Lock()
		s.progress = progress
		s.mu.Unlock()
		s.changed()
	case "sessions":
		// The same as GET /api/sessions; once one came, the list is no
		// longer polled on this stream.
		var list heyaapi.SessionsResponse
		if json.Unmarshal(data, &list) != nil {
			return
		}
		s.mu.Lock()
		s.sessionsPushed = true
		s.mu.Unlock()
		s.applySessions(list, nil, s.now().Add(-pushedLag).UnixMilli())
	case "seat-status":
		var status heyaapi.SeatStatusResponse
		if json.Unmarshal(data, &status) != nil {
			return
		}
		s.mu.Lock()
		s.seatsPushed = true
		// The frame comes every 15 seconds; the team snapshot is read again only
		// when what it says changed, here, not on a goroutine left running.
		changed := string(data) != s.team.seatFrame
		s.team.seatFrame = string(data)
		s.mu.Unlock()
		s.applySeatStatus(status)
		if changed {
			s.RefreshTeam(ctx)
		}
	case "alerts":
		var frame heyaapi.AlertsFrame
		if json.Unmarshal(data, &frame) != nil {
			return
		}
		s.setAlerts(frame.Alerts)
		s.changed()
		s.highlightsStale(ctx)
	case "feedback":
		s.feedbackFrame(data)
	case "settings":
		// A setting changed anywhere, `heya team` in a task included:
		// read the settings pages anew, off the stream. heya sends none until a
		// setting first changed; a reconnect's frame with the same count reads nothing.
		var frame struct {
			Rev int64 `json:"rev"`
		}
		if json.Unmarshal(data, &frame) != nil {
			return
		}
		s.mu.Lock()
		changed := frame.Rev != s.team.settingsRev
		s.team.settingsRev = frame.Rev
		s.mu.Unlock()
		if changed {
			s.changed()
			go func() {
				s.RefreshTeam(ctx)
				s.RefreshSeats(ctx)
				s.RefreshAccounts(ctx)
				s.RefreshSkills(ctx)
			}()
		}
	case "session":
		var frame struct {
			State  string `json:"state"`
			Reason string `json:"reason"`
		}
		if json.Unmarshal(data, &frame) != nil {
			return
		}
		s.mu.Lock()
		rotated := s.session.Rotating && frame.State == "ready"
		s.session = Session{Rotating: frame.State == "rotating", Reason: frame.Reason}
		s.mu.Unlock()
		s.changed()
		// A new session may sit on another seat (/seat): read it again,
		// off the stream.
		if rotated {
			go s.RefreshSeats(ctx)
		}
	default:
		if s.deps.FeatureEvent != nil {
			s.deps.FeatureEvent(name, data)
		}
	}
}

// HandleEvent appends one persistent conversation event.
func (s *State) HandleEvent(streamed heyaapi.StreamEvent) {
	event := streamed.Event
	if event.ID <= 0 {
		return
	}
	s.mu.Lock()
	events := make([]heyaapi.Event, 0, len(s.events)+1)
	replaced := false
	for _, existing := range s.events {
		if existing.ID == event.ID {
			events = append(events, event)
			replaced = true
			continue
		}
		events = append(events, existing)
	}
	if !replaced {
		events = append(events, event)
	}
	s.events = events
	if event.ID > s.watermark {
		s.watermark = event.ID
	}
	if decision := event.Decision(); decision != nil {
		s.applyDecisionLocked(decision, event.Text)
	}
	if event.Kind == "in" && event.ClientID != "" {
		s.dropOutgoingLocked(event.ClientID)
	}
	ready := s.chatReady && event.ID > s.chatBoundary && event.Kind == "out" && event.Outlet == "app" && event.Text != "" && !s.chatNotified[event.ID]
	notify := ready && event.Type == "reply" && len(event.Tasks) == 0
	alert := ready && event.Type == "notice" && event.Category == "alert" && event.AlertKind == "local"
	if notify || alert {
		if s.chatNotified == nil {
			s.chatNotified = make(map[int64]bool)
		}
		s.chatNotified[event.ID] = true
	}
	s.mu.Unlock()
	s.changed()
	s.highlightsStale(nil)
	if notify && s.deps.NotifyChat != nil {
		s.deps.NotifyChat(event)
	}
	if alert && s.deps.NotifyAlert != nil {
		s.deps.NotifyAlert(event)
	}
}

// applyDecisionLocked records a decision event on the card it belongs to, so
// a card decided on Discord also loses its buttons here. It replaces the
// slice, because a Snapshot may still show the one it had.
func (s *State) applyDecisionLocked(decision *heyaapi.Decision, text string) {
	cards := make([]Card, len(s.pending))
	copy(cards, s.pending)
	for i := range cards {
		card := &cards[i]
		if card.Target != decision.Target || card.ID != decision.TargetID {
			continue
		}
		if decision.Target == "question" {
			if decision.Index == nil {
				// expired, voided and ended cover every open sub-question.
				if card.Open() {
					card.Status = decision.Status
					card.StatusText = text
				}
				continue
			}
			if *decision.Index != card.SubIndex() {
				continue
			}
		}
		card.Status = decision.Status
		card.StatusText = text
		if decision.Target == "question" && decision.Status == "answered" {
			card.Answered = true
		}
	}
	s.pending = cards
}

// HandleReset drops the cached events and reads the history again.
func (s *State) HandleReset(ctx context.Context) {
	s.mu.Lock()
	s.events = nil
	s.oldest = 0
	s.hasOlder = false
	s.historyLoaded = false
	s.historyError = ""
	s.mu.Unlock()
	s.changed()
	s.EnsureHistory(ctx)
	s.highlightsStale(ctx)
}

// RefreshPending reads GET /api/pending. A `pending` frame calls it, and so
// does every answer, to reconcile what the server has.
func (s *State) RefreshPending(ctx context.Context) { _ = s.readPending(ctx) }

// readPending is RefreshPending, with why the list was not read.
func (s *State) readPending(ctx context.Context) error {
	api := s.currentAPI()
	if api == nil {
		return nil
	}
	s.mu.Lock()
	s.frames.asked++
	read := s.frames.asked
	s.mu.Unlock()
	list, err := api.Pending(ctx)
	if err != nil {
		// Keep the list and its count as they were; the next frame or
		// answer tries again.
		return err
	}
	// A read asked before one already applied would bring back what that one
	// went without, as a card answered meanwhile (codex-sol 评审).
	s.mu.Lock()
	late := read < s.frames.applied
	if !late {
		s.frames.applied = read
	}
	s.mu.Unlock()
	if !late {
		s.applyPending(list.Items)
	}
	return nil
}

// applyPending merges a pending list, keeping the local answer state of the
// cards it knows, and reports cards that just appeared.
func (s *State) applyPending(items []heyaapi.PendingItem) {
	s.mu.Lock()
	previous := make(map[string]Card, len(s.pending))
	for _, card := range s.pending {
		previous[card.Key()] = card
	}
	firstLoad := !s.pendingReady
	next := make([]Card, 0, len(items))
	var appeared []Card
	for _, item := range items {
		card := Card{PendingItem: item}
		if old, ok := previous[card.Key()]; ok {
			card.Status = old.Status
			card.StatusText = old.StatusText
			card.Submitting = old.Submitting
			card.Error = old.Error
			card.Answered = card.Answered || old.Answered
		}
		next = append(next, card)
		if _, known := previous[card.Key()]; !known && card.Open() && !card.ClaudeAlert {
			appeared = append(appeared, card)
		}
	}
	s.pending = next
	s.pendingReady = true
	s.mu.Unlock()
	s.changed()
	if firstLoad || s.deps.Notify == nil {
		return
	}
	for _, card := range appeared {
		s.deps.Notify(Notice{Card: card})
	}
}

// RefreshTasks reads GET /api/tasks.
func (s *State) RefreshTasks(ctx context.Context) {
	api := s.currentAPI()
	if api == nil {
		return
	}
	list, err := api.Tasks(ctx)
	if err != nil {
		return
	}
	s.setTasks(list.Tasks)
}

func (s *State) setTasks(tasks []heyaapi.Task) {
	if tasks == nil {
		tasks = []heyaapi.Task{}
	}
	s.mu.Lock()
	// What each task was last noticed as, kept while a task is missing
	// from a list, so one that comes back is not news again.
	if s.taskNoticed == nil {
		s.taskNoticed = make(map[int64]string)
	}
	if s.taskInterim == nil {
		s.taskInterim = make(map[int64]interimHold)
	}
	now := time.Now()
	if s.deps.Now != nil {
		now = s.deps.Now()
	}
	held := make(map[int64]bool)
	for _, task := range tasks {
		hold, was := s.taskInterim[task.ID]
		switch {
		case task.Column != "":
			// heya's groups: a report while it is still 进行中 is not news nor
			// unread yet; heya says when the work it waited on ended, no grace here.
			delete(s.taskInterim, task.ID)
			held[task.ID] = task.Column == "running"
		case task.Interim():
			s.taskInterim[task.ID] = interimHold{report: task.LatestReport}
			held[task.ID] = true
		case was && task.Status == "idle" && task.DisplayState == "done" && !task.Decide && task.LatestReport == hold.report:
			// Its work just ended: the session wakes for the next turn a moment
			// later, so the report is not news until the grace passes without one.
			if hold.until.IsZero() {
				hold.until = now.Add(interimGrace)
				s.taskInterim[task.ID] = hold
				time.AfterFunc(interimGrace+50*time.Millisecond, s.recheckTasks)
			}
			if now.Before(hold.until) {
				held[task.ID] = true
			} else {
				delete(s.taskInterim, task.ID)
			}
		default:
			delete(s.taskInterim, task.ID)
		}
	}
	if s.attentionNoticed == nil {
		s.attentionNoticed = make(map[int64]map[taskAttention]string)
	}
	var notices []heyaapi.Task
	for _, task := range tasks {
		if !needsOwner(task) {
			delete(s.attentionNoticed, task.ID)
		}
		key := taskNoticeKey(task)
		if held[task.ID] {
			key = ""
		}
		fresh := key != "" && s.taskNoticed[task.ID] != key
		if key != "" && task.Column == "you" {
			source := task.ID
			if task.Activity != nil && task.Activity.Who != nil && task.Activity.Who.ID > 0 {
				source = task.Activity.Who.ID
			}
			reason := task.ColumnReason
			if task.Activity != nil && task.Activity.Reason != "" {
				reason = task.Activity.Reason
			}
			if task.WaitReason != nil && task.WaitReason.Kind == "auth" {
				reason = "auth:" + task.WaitReason.MachineName
			}
			report := ""
			if reason == "decide" || reason == "do" {
				if task.Activity != nil && task.Activity.ReportRef != "" {
					report = task.Activity.ReportRef
				} else if source == task.ID && task.LatestReport != "" {
					report = "report:" + task.LatestReport
				}
			}
			// Keep the reasons for the current Needs you visit, even when the row
			// is temporarily missing or shows a different child.
			seen := s.attentionNoticed[task.ID]
			if seen == nil {
				seen = make(map[taskAttention]string)
				s.attentionNoticed[task.ID] = seen
			}
			attention := taskAttention{source, reason}
			previous, known := seen[attention]
			fresh = !known || (report != "" && report != previous)
			if fresh {
				seen[attention] = report
			}
			// The local Claude outage is announced once by its live alert.
			if task.Activity != nil && task.Activity.ClaudeAlert {
				fresh = false
			}
		}
		if fresh && s.tasksReady {
			notices = append(notices, task)
		}
		s.taskNoticed[task.ID] = key
	}
	s.tasksReady = true
	s.forgetChimes(tasks)
	unread := make(map[int64]bool)
	for _, task := range tasks {
		// An interim report is not one to read yet: its task is still Running.
		if task.Unseen && !held[task.ID] {
			unread[task.ID] = true
		}
	}
	s.taskUnread = unread
	s.tasks = tasks
	s.mu.Unlock()
	s.changed()
	if s.deps.NotifyTask != nil {
		for _, task := range notices {
			s.deps.NotifyTask(task)
		}
	}
}

// newReports is whether a task in the list has a report the last list did
// not show.
func (s *State) newReports(tasks []heyaapi.Task) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	before := make(map[int64]string, len(s.tasks))
	for _, task := range s.tasks {
		before[task.ID] = task.LatestReport
	}
	for _, task := range tasks {
		if task.LatestReport != "" && task.LatestReport != before[task.ID] {
			return true
		}
	}
	return false
}

// interimGrace is how long a report stays interim after the work it waited on
// ended: the session's next turn starts within it.
const interimGrace = 20 * time.Second

type interimHold struct {
	report string
	until  time.Time
}

// recheckTasks reads the same list again once a grace has passed.
func (s *State) recheckTasks() {
	s.mu.Lock()
	tasks, ready := s.tasks, s.tasksReady
	s.mu.Unlock()
	if ready {
		s.setTasks(tasks)
	}
}

// taskNoticeKey is what a notification would be about: an error, or a new
// unseen report; "" for anything else. setTasks holds back an interim report
//: that one is noticed once its work ends without another turn.
// RefreshSeats reads GET /api/seats for the new task form and the main
// chat's seat.
func (s *State) RefreshSeats(ctx context.Context) {
	api := s.currentAPI()
	if api == nil {
		return
	}
	seats, err := api.Seats(ctx)
	if err != nil {
		return
	}
	s.mu.Lock()
	s.seats = seats.Seats
	s.mainSeat = seats.Main
	s.seatRoles = seats.Roles
	s.seatPlan = seats.SeatPlan
	s.seatModels = seats.Models
	s.mu.Unlock()
	s.changed()
}

// RefreshTaskDirs reads GET /api/tasks/dirs for the new task's directory
// menu. A failure keeps the list it had.
func (s *State) RefreshTaskDirs(ctx context.Context) {
	api := s.currentAPI()
	if api == nil {
		return
	}
	dirs, err := api.TaskDirs(ctx)
	if err != nil {
		return
	}
	s.mu.Lock()
	s.taskDirs = dirs.Dirs
	s.mu.Unlock()
	s.changed()
}

// sameItems is whether two queue views list the same messages.
func sameItems(a, b heyaapi.QueueView) bool {
	return slices.EqualFunc(a.Items, b.Items, func(x, y heyaapi.QueueItem) bool { return x.ID == y.ID })
}

func connectionForError(err error) Connection {
	var failure *heyaapi.Error
	if errors.As(err, &failure) && failure.Status == 426 {
		return Incompatible
	}
	return Reconnecting
}

// A transport failure cannot undo an earlier refusal of this API generation.
func (s *State) checkAPIVersion(ctx context.Context, api API) error {
	err := api.CheckAPIVersion(ctx)
	if err == nil {
		s.mu.Lock()
		cleared := ctx.Err() == nil && s.api == api && s.apiIncompatible
		if cleared {
			s.apiIncompatible = false
		}
		open := s.terminal.ID
		s.mu.Unlock()
		if cleared && open != "" {
			// The reader of the open session stopped while the API was refused.
			s.reopenTerminal(open)
		}
	}
	return err
}
