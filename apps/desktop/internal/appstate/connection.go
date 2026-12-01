package appstate

import (
	"context"
	"encoding/json"
	"errors"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
	"strings"
)

// Connection is what the App knows about its link to heya.
type Connection int

const (
	// Starting means the stored credentials are still being read: the
	// window shows nothing yet, so it does not flash the pairing page.
	Starting Connection = iota
	// Unpaired means there are no credentials yet, or they were deleted.
	Unpaired
	// WaitingForOwner means the device is paired but the terminal has not
	// confirmed its fingerprint.
	WaitingForOwner
	// Connecting means credentials are there and the first request runs.
	Connecting
	// Connected means the event stream is open (or was, a moment ago).
	Connected
	// Reconnecting means the link dropped and is being retried.
	Reconnecting
	// Revoked means heya no longer accepts this device.
	Revoked
	// Locked means heya in Heya for friends stopped working: its account was
	// switched off or this Mac removed (note "removed"), or no cloud node answered for
	// three days (note "offline"), or it never joined one (note "unjoined": Heya has it
	// join). heya answers /api/me only; it is asked again now and then.
	Locked
	// Incompatible means the connected backend speaks an unsupported API generation.
	Incompatible
)

// Label is the one-line state the top bar shows.
func (c Connection) Label() string {
	switch c {
	case Starting:
		return locales.ConnectionStarting()
	case WaitingForOwner:
		return locales.ConnectionWaiting()
	case Connecting:
		return locales.ConnectionConnecting()
	case Connected:
		return locales.ConnectionOnline()
	case Reconnecting:
		return locales.ConnectionReconnecting()
	case Revoked:
		return locales.ConnectionExpired()
	case Locked:
		return locales.ConnectionDisabled()
	case Incompatible:
		return locales.ConnectionNeedsUpdate()
	default:
		return locales.ConnectionUnpaired()
	}
}

// Online reports whether the link is up.
func (c Connection) Online() bool { return c == Connected }

// keepError retains the failure code, so switching language also updates old errors.
func keepError(kind string, err error) string {
	var failure *heyaapi.Error
	var account *heyaapi.AccountError
	ref := struct {
		Kind                 string
		Status               int
		Code, Found, Content string
		SafeguardCyber       bool `json:",omitempty"`
	}{Kind: kind}
	if errors.As(err, &failure) {
		ref.Status, ref.Code, ref.Found = failure.Status, failure.Code, failure.Found
		ref.SafeguardCyber = failure.SafeguardCyber
	}
	if errors.As(err, &account) {
		ref.Code, ref.Content = account.Code, account.Message
	}
	if failure == nil && account == nil {
		var transport *heyaapi.TransportError
		switch {
		case errors.Is(err, heyaapi.ErrPairingExpired):
			ref.Code = "pairing-expired"
		case errors.Is(err, heyaapi.ErrPairingMalformed):
			ref.Code = "pairing-malformed"
		case errors.Is(err, heyaapi.ErrPairingVersion):
			ref.Code = "pairing-version"
		case errors.Is(err, heyaapi.ErrPairingAddress):
			ref.Code = "pairing-address"
		case errors.As(err, &transport), errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
			ref.Code = "transport"
		default:
			ref.Code = "unknown"
		}
	}
	data, _ := json.Marshal(ref)
	return "\x00error:" + string(data)
}
func localized(value string) string {
	if !strings.HasPrefix(value, "\x00error:") {
		return locales.Text(resolveErrors(value))
	}
	var ref struct {
		Kind                 string
		Status               int
		Code, Found, Content string
		SafeguardCyber       bool `json:",omitempty"`
	}
	if json.Unmarshal([]byte(strings.TrimPrefix(value, "\x00error:")), &ref) != nil {
		return value
	}
	var err error = &heyaapi.Error{Status: ref.Status, Code: ref.Code, Found: ref.Found, SafeguardCyber: ref.SafeguardCyber}
	if ref.Status == 0 {
		switch ref.Code {
		case "pairing-expired":
			err = heyaapi.ErrPairingExpired
		case "pairing-malformed":
			err = heyaapi.ErrPairingMalformed
		case "pairing-version":
			err = heyaapi.ErrPairingVersion
		case "pairing-address":
			err = heyaapi.ErrPairingAddress
		case "transport":
			err = &heyaapi.TransportError{Err: context.Canceled}
		default:
			err = errors.New("unknown")
		}
	}
	switch ref.Kind {
	case "team":
		return teamError(err)
	case "describeAccount":
		return describeAccount(&heyaapi.AccountError{Code: ref.Code, Message: ref.Content})
	case "describeProvider":
		if ref.Content != "" {
			return ref.Content
		}
		return describeProvider(err)
	case "github":
		return describeGitHub(err)
	case "toolkit":
		return describeToolkit(err)
	case "research":
		return describeResearch(err)
	case "describeSwitch":
		return describeSwitch(err)
	case "describePairing":
		return locales.Text(describePairing(err))
	case "describeReview":
		return describeReview(err)
	default:
		return describe(err)
	}
}

func resolveErrors(value string) string {
	if !strings.HasPrefix(value, "\x00heya:") {
		return value
	}
	var ref struct {
		Key  string
		Args []any
	}
	if json.Unmarshal([]byte(strings.TrimPrefix(value, "\x00heya:")), &ref) != nil {
		return value
	}
	for i, arg := range ref.Args {
		if text, ok := arg.(string); ok {
			ref.Args[i] = localized(text)
		}
	}
	return locales.Message(ref.Key, ref.Args...)
}

func (s *State) Snapshot() Snapshot {
	s.mu.Lock()
	defer s.mu.Unlock()
	quiet := s.quietLocked()
	connection := s.connection
	if quiet {
		connection = Connected
	}
	unread := make(map[int64]bool, len(s.taskUnread))
	for id, value := range s.taskUnread {
		unread[id] = value
	}
	count := s.frameCount
	if s.pendingReady {
		count = 0
		for _, card := range s.pending {
			if card.Open() {
				count++
			}
		}
	}
	for _, session := range s.ownerSessions {
		if session.State == "waiting" {
			count++
		}
	}
	pending := s.pending
	if len(pending) > 0 {
		pending = append([]Card(nil), pending...)
	}
	for i := range pending {
		pending[i].Error = localized(pending[i].Error)
	}
	outgoing := s.outgoing
	if len(outgoing) > 0 {
		outgoing = append([]Outgoing(nil), outgoing...)
	}
	for i := range outgoing {
		outgoing[i].Error = localized(outgoing[i].Error)
	}
	review, team, highlights := s.review.ReviewView, s.team, s.highlights.HighlightsView
	review.TodosErr = localized(review.TodosErr)
	review.SearchErr = localized(review.SearchErr)
	review.ProjectsErr = localized(review.ProjectsErr)
	review.ResearchErr = localized(review.ResearchErr)
	review.GitHubErr = localized(review.GitHubErr)
	review.ToolkitErr = localized(review.ToolkitErr)
	review.OutputsErr = localized(review.OutputsErr)
	team.Error = localized(team.Error)
	highlights.Err = localized(highlights.Err)
	highlights.DismissErr = localized(highlights.DismissErr)
	return Snapshot{
		OwnerSessions: s.ownerSessions, Unreachable: s.unreachable, Terminal: s.terminal,
		SessionsLoaded: s.sessionsLoaded, SessionsError: localized(s.quieted(quiet, "sessions", s.sessionsErr)),
		Connection: connection, Note: localized(s.note),
		DeviceName:      s.deviceName,
		Fingerprint:     s.finger,
		BaseURL:         s.baseURL,
		RelayKnown:      s.relayKnown,
		ViaRelay:        s.viaRelay,
		Pending:         pending,
		PendingCount:    count,
		PendingReady:    s.pendingReady,
		Tasks:           s.tasks,
		TaskUnread:      unread,
		Task:            s.task,
		TaskID:          s.taskID,
		TaskLoading:     s.taskLoading,
		TaskError:       localized(s.quieted(quiet, "task", s.taskError)),
		Events:          s.events,
		HasOlder:        s.hasOlder,
		HistoryLoaded:   s.historyLoaded,
		HistoryError:    localized(s.quieted(quiet, "history", s.historyError)),
		Progress:        s.progress,
		Session:         s.session,
		Alerts:          s.alerts,
		Seats:           s.seats,
		MainSeat:        s.mainSeat,
		SeatRoles:       s.seatRoles,
		SeatPlan:        s.seatPlan,
		SeatModels:      s.seatModels,
		SeatStatus:      s.seatStatus,
		Team:            team,
		SettingsRev:     s.team.settingsRev,
		Skills:          s.skills,
		SeatSwitching:   s.seatSwitching,
		SeatError:       localized(s.seatError),
		TaskDirs:        s.taskDirs,
		Queue:           s.queue,
		Review:          review,
		Find:            s.find,
		Highlights:      highlights,
		Outgoing:        outgoing,
		Pairing:         s.pairing,
		PairingError:    localized(s.pairingError),
		Standby:         s.standby,
		XhzPool:         s.xhzPool,
		Privacy:         s.privacy,
		PrivacyNoDaemon: s.privacyNoDaemon,
	}
}

func taskStatusMessage(status string) string {
	keys := map[string]string{"running": "actionStatusRunning", "idle": "actionStatusIdle", "closing": "actionStatusClosing", "stopping": "actionStatusStopping", "closed": "actionStatusClosed", "stopped": "actionStatusStopped"}
	key := keys[status]
	if key == "" {
		key = "actionStatusUnknown"
	}
	return locales.Message(key)
}
