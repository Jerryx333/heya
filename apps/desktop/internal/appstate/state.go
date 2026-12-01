// Package appstate holds what the App shows and the calls it makes: the
// connection, the pending cards, the tasks, the chat events and the current
// round's progress. It has no UI dependency, so it is tested on its own. A
// window reads a Snapshot and every change calls Deps.OnChange; slices in a
// Snapshot are replaced, never changed in place, so a view may keep one
// while another goroutine updates the state.
package appstate

import (
	"context"
	"crypto/ecdsa"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"sync"
	"time"
	"unicode/utf8"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/heyacli"
	"heya/apps/desktop/locales"
)

// API is the part of *heyaapi.Client the state uses. Tests replace it.
type API interface {
	CheckAPIVersion(context.Context) error
	Sessions(context.Context) (heyaapi.SessionsResponse, error)
	SessionMessages(context.Context, string, string) (heyaapi.SessionMessages, error)
	SessionImage(ctx context.Context, id, ref string, n int) ([]byte, error)
	MarkSessionSeen(context.Context, string, int64) error
	Suggest(ctx context.Context, text string, taskId int64) (string, error)
	Pair(ctx context.Context, code, name string) (heyaapi.PairResponse, error)
	Me(ctx context.Context) (heyaapi.MeResponse, error)
	Pending(ctx context.Context) (heyaapi.PendingList, error)
	History(ctx context.Context, before int64, limit int) (heyaapi.HistoryPage, error)
	SendMessage(ctx context.Context, clientID, text string, attachments ...string) (heyaapi.SendResponse, error)
	SendHandoff(ctx context.Context, clientID, text string, taskID int64, ref string) (heyaapi.SendResponse, error)
	Approve(ctx context.Context, id string) (heyaapi.CardResult, error)
	Reject(ctx context.Context, id, reason string) (heyaapi.CardResult, error)
	AnswerQuestion(ctx context.Context, id string, answer heyaapi.QuestionAnswer) (heyaapi.CardResult, error)
	MarkTaskSeen(ctx context.Context, id int64, report string) error
	Tasks(ctx context.Context) (heyaapi.TaskList, error)
	Task(ctx context.Context, id int64) (heyaapi.TaskDetail, error)
	TaskTerminal(ctx context.Context, id int64) (heyaapi.TaskTerminal, error)
	TaskFrom(ctx context.Context, id, from int64) (heyaapi.TaskDetail, error)
	Search(ctx context.Context, query string) (heyaapi.AppSearch, error)
	SendTaskMessage(ctx context.Context, taskID int64, clientID, text, reply, quote, source string, attachments ...string) (heyaapi.TaskMutation, error)
	UploadFile(ctx context.Context, path, name string) (heyaapi.Attachment, error)
	UploadBytes(ctx context.Context, name string, data []byte) (heyaapi.Attachment, error)
	DownloadAttachment(ctx context.Context, id string) ([]byte, error)
	StopTask(ctx context.Context, id int64) (heyaapi.TaskMutation, error)
	CloseTask(ctx context.Context, id int64) (heyaapi.TaskMutation, error)
	TaskAction(ctx context.Context, id int64, action string) (heyaapi.TaskMutation, error) // interrupt or go
	SwitchTaskSeat(ctx context.Context, id int64, seat, effort, model string, meteredOK bool) (heyaapi.TaskSeatSwitched, error)
	SwitchTaskSelection(ctx context.Context, id int64, selection heyaapi.Selection, meteredOK bool) (heyaapi.TaskSelectionSwitched, error)
	Withdraw(ctx context.Context, id int64) (heyaapi.Withdrawn, error)
	SendNow(ctx context.Context, id int64) error
	CreateTask(ctx context.Context, request heyaapi.CreateTaskRequest) (heyaapi.CreateTaskResponse, error)
	Seats(ctx context.Context) (heyaapi.SeatsResponse, error)
	SeatStatus(ctx context.Context) (heyaapi.SeatStatusResponse, error)
	SetSeatModel(ctx context.Context, name, model, effort string) (heyaapi.SeatModelResponse, error)
	SetSeatRoles(ctx context.Context, roles heyaapi.SeatRoles) error
	SetDispatch(ctx context.Context, off bool, span string) (heyaapi.DispatchState, error)
	TaskDirs(ctx context.Context) (heyaapi.TaskDirsResponse, error)
	ReviewAPI
	ResearchReports(ctx context.Context) ([]heyaapi.ResearchReport, error)
	ResearchReport(ctx context.Context, slug string) (heyaapi.ResearchReport, error)
	SaveResearch(ctx context.Context, slug, title, question, body string) (heyaapi.ResearchSaved, error)
	DeleteResearch(ctx context.Context, slug string) (heyaapi.ResearchTakedown, error)
	PublishResearch(ctx context.Context, slug string) (heyaapi.ResearchPublished, error)
	UnpublishResearch(ctx context.Context, slug string) (heyaapi.ResearchTakedown, error)
	StartResearch(ctx context.Context, question string) (int64, error)
	pagesAPI
	Events(ctx context.Context, handlers heyaapi.EventHandlers) error
}

var _ API = (*heyaapi.Client)(nil)

// Notice is a card that just appeared and is worth a desktop notification.
type Notice struct {
	Card Card
}

// Deps is what the state needs from the app.
type PairProcess = heyacli.PairProcess

type Deps struct {
	SessionsInterval time.Duration
	MessagesInterval time.Duration // between reads of an open session's conversation
	RunPairCLI       func(context.Context, string) (PairProcess, error)
	DeviceName       func() string
	GenerateKey      func() (*ecdsa.PrivateKey, error)
	// CloudPairDevice identifies the signed-in Windows desktop if the current
	// roster has already registered its key before local pairing can claim it.
	CloudPairDevice func(*ecdsa.PrivateKey) string
	// Store keeps the credentials: the login keychain in the app.
	Store heyaapi.Store
	// NewClient builds the client for an origin and a signer. nil uses
	// heyaapi.NewClient.
	NewClient               func(baseURL string, signer *heyaapi.Signer) (API, error)
	RelayActivationRequired func(started time.Time)
	// OnChange runs after every state change, from the goroutine that made
	// it. It must be quick and must not read the state synchronously.
	OnChange func()
	// Notify gets a card that appeared after the first pending list.
	Notify       func(Notice)
	NotifyCircle func(title, body string)
	CircleOnline func(name, title string, seconds int) // a companion just online, shown for seconds
	FeatureEvent func(name string, data []byte)        // a frame for the feature pages (circle-throw)
	// NotifyDone gets a session that finished a turn since the last list
	// read, unseen; never for the first list after connecting.
	NotifyDone func(heyaapi.OwnerSession)
	// NotifyChat gets a completed reply newer than the current hello watermark, once per ID.
	NotifyChat   func(heyaapi.Event)
	NotifyAlert  func(heyaapi.Event)
	NotifyClaude func(heyaapi.Alert)
	// NotifyTask gets a new unseen report or a transition to error, after the first list.
	NotifyTask func(heyaapi.Task)
	// Now is the clock; nil uses time.Now.
	Now func() time.Time
	// FrameGap is the least time between two reads of one thing that frames
	// ask for (frame_refresh.go); 0 uses 1 second.
	FrameGap time.Duration
	// PollInterval is how often GET /api/me is asked while the terminal
	// confirms; 0 uses 2 seconds.
	PollInterval time.Duration
	// RetryWait is the first wait after a failed connection; 0 uses 1s,
	// doubling to 30s.
	RetryWait time.Duration
	// QuietFor is how long a dropped link still shows online (quiet.go); 0 uses 15s.
	QuietFor time.Duration
	// Log gets the connection's changes and the requests that failed or
	// were slow; nil logs nothing.
	Log        *slog.Logger
	Standby    StandbyRun // runs ~/.local/bin/heya-standby; nil runs it.
	XhzPool    XhzPoolRun // runs ~/.local/bin/xhz-pool; nil runs it.
	PrivacyDir string     // heya's permission records; "" is each daemon's HEYA_HOME/privacy (privacyPlaces).
	// LaunchAgents is where the daemons' LaunchAgents are; "" is ~/Library/LaunchAgents,
	// or none looked at when PrivacyDir is set (tests).
	LaunchAgents string
}

// Card is one item of GET /api/pending, plus what the App has done to it.
type Card struct {
	heyaapi.PendingItem
	// Status is the outcome once the card is decided, "" while open. It is
	// the server's status: approved, rejected, answered, expired, voided,
	// ended, or one this App does not know (treated as decided).
	Status string
	// StatusText is the server's one-line result, when it sent one.
	StatusText string
	// Submitting is set while an answer is on its way.
	Submitting bool
	// Error is why the last answer did not get through.
	Error string
}

// Key identifies the card across pending refreshes.
func (c Card) Key() string {
	if c.Target == "approval" {
		return "a:" + c.ID
	}
	return fmt.Sprintf("q:%s:%d", c.ID, c.SubIndex())
}

// SubIndex is the sub-question's index; approvals have none, which reads 0.
func (c Card) SubIndex() int {
	if c.Index == nil {
		return 0
	}
	return *c.Index
}

// Open reports whether the card still takes an answer.
func (c Card) Open() bool { return c.Status == "" && !c.Answered }

// Outgoing is a message this App sent and the stream has not echoed yet.
type Outgoing struct {
	ClientID    string
	Text        string
	Attachments []string // uploaded IDs, resent as they are on a retry
	At          int64
	Sending     bool
	Failed      bool
	Error       string
	// Held is heya taking it after the current session is swapped: the
	// contract says a message sent while rotating waits, so the chat marks it.
	Held bool
}

// Progress is the live `progress` frame.
type Progress struct {
	Outlet      string            `json:"outlet"`
	StartedAt   int64             `json:"startedAt"`
	Phase       string            `json:"phase"`
	Step        *heyaapi.TaskStep `json:"step"`
	Waiting     *Waiting          `json:"waiting"`
	Relays      Relays            `json:"relays"`
	EndedAt     int64             `json:"endedAt"`
	Interrupted bool              `json:"interrupted"`
}

// Running reports whether a round is under way.
func (p Progress) Running() bool { return p.Phase == "working" || p.Phase == "waiting" }

// Empty reports whether there is no round to show.
func (p Progress) Empty() bool { return p.Phase == "" }

// Waiting is what a round waits for.
type Waiting struct {
	Summary    string `json:"summary"`
	ApprovalID string `json:"approvalId"`
}

// Relays is what the round passed on to tasks.
type Relays struct {
	First []string `json:"first"`
	Total int      `json:"total"`
}

// Session is the live `session` frame.
type Session struct {
	Rotating bool
	Reason   string
}

// Snapshot is what a view reads: a consistent copy of the state, whose
// slices are never changed after they are handed out.
type Snapshot struct {
	SettingsRev   int64
	Team          TeamView
	Skills        SkillsView
	OwnerSessions []heyaapi.OwnerSession
	Unreachable   []string
	// SessionsLoaded is false until the first list arrives; SessionsError is
	// why the last refresh failed (the list shown is then the older one).
	SessionsLoaded bool
	SessionsError  string
	Terminal       TerminalView
	Connection     Connection
	Note           string

	DeviceName  string
	Fingerprint string
	BaseURL     string
	// RelayKnown: heya's relay details are stored; ViaRelay: requests go through it.
	RelayKnown bool
	ViaRelay   bool

	Pending      []Card
	PendingCount int
	PendingReady bool

	Tasks       []heyaapi.Task
	TaskUnread  map[int64]bool // derived from the persisted server report marker
	Task        *heyaapi.TaskDetail
	TaskID      int64
	TaskLoading bool
	TaskError   string

	Events        []heyaapi.Event
	HasOlder      bool
	HistoryLoaded bool
	HistoryError  string

	Progress Progress
	Session  Session
	// Alerts are the bars over the window (the `alerts` frame).
	Alerts   []heyaapi.Alert
	Seats    []heyaapi.Seat
	MainSeat *heyaapi.MainSeat
	// SeatRoles retains the default orders used by the new-task overrides.
	SeatRoles  heyaapi.SeatRoles
	SeatPlan   heyaapi.SeatPlan // a friend's recommended order
	SeatModels heyaapi.SeatModels
	// SeatStatus is the live status and dispatch switch; nil before the first read.
	SeatStatus *heyaapi.SeatStatusResponse
	// SeatSwitching/SeatError track model and dispatch changes.
	SeatSwitching string
	SeatError     string
	TaskDirs      []string
	// Queue is what waits to go into the main chat and the tasks.
	Queue heyaapi.Queue
	// Review is the review page, for the Mac on heya's own machine only.
	Review ReviewView
	// Find is heya's answer to the ⌘K box.
	Find FindView
	// Highlights is the 要事 page, read once it has been opened.
	Highlights HighlightsView

	Outgoing []Outgoing

	Pairing      bool
	PairingError string
	Standby      StandbyView // which Mac runs heya (Settings → Macs).
	XhzPool      XhzPoolView // where the 小浣熊 account pool runs (Settings → Macs).
	Privacy      []Privacy   // what macOS grants heya's processes (Settings → Permissions).
	// PrivacyNoDaemon is set once the records were read and no heya daemon is
	// set up on this Mac: with no records either, it runs no tasks.
	PrivacyNoDaemon bool
}

// State is the app's state. Every method may be called from any goroutine.
type State struct {
	agentsState
	skillsState
	team               TeamView
	teamRead           sync.Mutex
	ownerSessions      []heyaapi.OwnerSession
	unreachable        []string
	sessionsLoaded     bool
	sessionsAt         int64 // when the last list was read, Unix ms
	sessionsErr        string
	terminal           TerminalView
	terminalCancel     context.CancelFunc
	terminalGeneration uint64
	// back is set while another app is in front; nudge is closed and replaced to end the open session's waits
	// at once. See pace.
	back  bool
	nudge chan struct{}
	deps  Deps

	mu     sync.Mutex
	api    API
	base   context.Context
	cancel context.CancelFunc
	frames frameRefresh // what frames ask read again, off the stream (frame_refresh.go)

	connection      Connection
	apiIncompatible bool
	quietState
	note       string
	deviceName string
	finger     string
	baseURL    string
	relayKnown bool
	viaRelay   bool

	pending      []Card
	frameCount   int
	pendingReady bool

	tasksReady        bool
	attentionNoticed  map[int64]map[taskAttention]string
	claudeAlertsReady bool
	claudeNoticed     map[string]int64
	taskNoticed       map[int64]string
	taskRung          map[int64]bool // rang for in Needs you, until opened or out of it (chime.go)
	// taskInterim is the tasks last seen with an interim report: the report held,
	// and until when once the work it waited on ended (interimGrace).
	taskInterim  map[int64]interimHold
	chatReady    bool
	chatBoundary int64
	chatNotified map[int64]bool
	tasks        []heyaapi.Task
	taskUnread   map[int64]bool
	task         *heyaapi.TaskDetail
	// taskRead: the read task shows; taskReads counts reads, never reset ( actions.go readTask).
	taskRead, taskReads int64
	// kept: lately opened tasks' last records, shown at once on reopening.
	kept        keptTasks
	taskID      int64
	taskLoading bool
	taskError   string

	events        []heyaapi.Event
	oldest        int64
	hasOlder      bool
	historyLoaded bool
	historyError  string
	watermark     int64

	progress                 Progress
	session                  Session
	alerts                   []heyaapi.Alert
	feedback                 []heyaapi.FeedbackDraft // the `feedback` frame
	seats                    []heyaapi.Seat
	mainSeat                 *heyaapi.MainSeat
	seatRoles                heyaapi.SeatRoles
	seatPlan                 heyaapi.SeatPlan
	seatModels               heyaapi.SeatModels
	seatStatus               *heyaapi.SeatStatusResponse
	accounts                 accountsState // Settings' AI 账号, accounts.go
	seatSwitching, seatError string
	standby                  StandbyView
	xhzPool                  XhzPoolView
	privacy                  []Privacy
	privacyNoDaemon          bool
	taskDirs                 []string
	queue                    heyaapi.Queue
	review                   reviewState
	highlights               highlightsState
	find                     FindView
	// taskFromID's timeline is read from taskFrom on (ShowTaskFrom).
	taskFromID, taskFrom int64

	// streamEpoch counts the event streams opened; sessionsPushed and
	// seatsPushed say this one sent a sessions / seat-status frame, so
	// neither list is polled any more.
	streamEpoch    uint64
	sessionsPushed bool
	seatsPushed    bool

	outgoing []Outgoing

	pairing      bool
	pairingError string
	autoRunning  bool
	autoCancel   context.CancelFunc
	autoID       uint64

	// taskMessages are the owner's words to tasks from the moment they
	// leave a box until a task's page has them, each with its clientId.
	taskMessages []taskMessage
	taskSends    int64 // how many of them heya took, to tell a page asked for after one
}

// New returns an empty state.
func New(deps Deps) *State {
	if deps.RunPairCLI == nil {
		deps.RunPairCLI = heyacli.RunPairCLI
	}
	if deps.GenerateKey == nil {
		deps.GenerateKey = heyaapi.GenerateKey
	}
	if deps.DeviceName == nil {
		deps.DeviceName = func() string { return locales.StateThisMac() }
	}
	if deps.Now == nil {
		deps.Now = time.Now
	}
	if deps.Standby == nil {
		deps.Standby = runStandby
	}
	if deps.XhzPool == nil {
		deps.XhzPool = runXhzPool
	}
	if deps.Log == nil {
		deps.Log = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	if deps.NewClient == nil {
		log := deps.Log
		deps.NewClient = func(baseURL string, signer *heyaapi.Signer) (API, error) {
			client, err := heyaapi.NewClient(baseURL, signer)
			if err != nil {
				return nil, err
			}
			client.Log = func(method, path string, status int, took time.Duration, err error) {
				logRequest(log, method, path, status, took, err)
			}
			return client, nil
		}
	}
	return &State{deps: deps, connection: Starting}
}

// connect starts the connection loop, replacing one that ran before.
func (s *State) connect() {
	s.mu.Lock()
	base := s.base
	if base == nil {
		base = context.Background()
	}
	if s.cancel != nil {
		s.cancel()
	}
	ctx, cancel := context.WithCancel(base)
	s.cancel = cancel
	s.mu.Unlock()
	go s.run(ctx)
}

func (s *State) now() time.Time { return s.deps.Now() }

func (s *State) nowMillis() int64 { return s.now().UnixMilli() }

// changed tells the app to redraw. It is never called with the lock held.
func (s *State) changed() {
	if s.deps.OnChange != nil {
		s.deps.OnChange()
	}
}

func (s *State) currentAPI() API {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.apiIncompatible {
		return nil
	}
	return s.api
}

// rotating reports whether heya is swapping its main session right now, which
// is when a message sent waits to be handled.
func (s *State) rotating() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.session.Rotating
}

// Snapshot returns the state a view draws.
// Pair consumes a pairing string: it generates the device key, pairs, saves
// the credentials and starts waiting for the terminal's confirmation. It
// returns once heya has accepted the code, not when the owner confirms.
// The app pairs through AutoPair now; this stays for the tests and the
// HEYA_MAC_IT integration run, which pair with a code (deadcode lists it;
// kept on purpose).
func (s *State) Pair(ctx context.Context, raw, deviceName string) error {
	if utf8.RuneCountInString(deviceName) < 1 || utf8.RuneCountInString(deviceName) > 40 {
		return s.failPairing(errors.New(locales.StateDeviceNameInvalid()))
	}
	pairing, err := heyaapi.ParsePairing(raw, s.now())
	if err != nil {
		return s.failPairing(err)
	}
	key, err := s.deps.GenerateKey()
	if err != nil {
		return s.failPairing(err)
	}
	response, _, err := s.claimPairing(ctx, &pairing, deviceName, key, nil)
	if err != nil {
		return s.failPairing(err)
	}
	return s.usePairing(ctx, pairing, deviceName, key, response, "")
}

func (s *State) claimPairing(ctx context.Context, pairing *heyaapi.Pairing, deviceName string, key *ecdsa.PrivateKey, cloudDevice func(*ecdsa.PrivateKey) string) (heyaapi.PairResponse, bool, error) {
	temporary, err := s.deps.NewClient(pairing.URL, heyaapi.NewSigner(key))
	if err != nil {
		return heyaapi.PairResponse{}, false, err
	}
	if err := prepareLocalPairing(ctx, temporary, pairing); err != nil {
		return heyaapi.PairResponse{}, false, err
	}
	response, err := temporary.Pair(ctx, pairing.Code, deviceName)
	var failure *heyaapi.Error
	if cloudDevice != nil && errors.As(err, &failure) && failure.Status == 410 && failure.Code == "pairing-invalid" {
		if id := cloudDevice(key); id != "" {
			// The same-account roster can win the race. An authenticated
			// active record is already authorized. Never revive a revoked key.
			signer := heyaapi.NewSigner(key)
			signer.DeviceID, signer.Access = id, pairing.Access
			if api, clientErr := s.deps.NewClient(pairing.URL, signer); clientErr == nil {
				fingerprint, fingerErr := heyaapi.Fingerprint(&key.PublicKey)
				if me, meErr := api.Me(ctx); meErr == nil && fingerErr == nil && me.DeviceID == id && me.Status == "active" && me.Fingerprint == fingerprint {
					return heyaapi.PairResponse{DeviceID: id, Fingerprint: me.Fingerprint}, true, nil
				}
			}
		}
	}
	return response, false, err
}

func (s *State) usePairing(ctx context.Context, pairing heyaapi.Pairing, deviceName string, key *ecdsa.PrivateKey, response heyaapi.PairResponse, recoveryCloudDevice string) error {
	der, err := heyaapi.MarshalPrivateKey(key)
	if err != nil {
		return s.failPairing(err)
	}
	credentials := heyaapi.Credentials{URL: pairing.URL, Socket: pairing.Socket, Instance: pairing.Instance, DeviceID: response.DeviceID, PrivateKey: der, Access: pairing.Access, Relay: pairing.Relay, RecoveryCloudDevice: recoveryCloudDevice}
	if ctx.Err() != nil {
		return s.failPairing(errors.New(locales.StateConnectionCanceled()))
	}
	if err := s.deps.Store.Save(credentials); err != nil {
		return s.failPairing(err)
	}
	api, err := s.clientFor(credentials)
	if err != nil {
		return s.failPairing(err)
	}
	s.mu.Lock()
	if ctx.Err() != nil {
		s.mu.Unlock()
		_ = s.deps.Store.Delete()
		return errors.New(locales.StateConnectionCanceled())
	}
	s.api, s.kept = api, keptTasks{}
	s.review = reviewState{}
	s.highlights = highlightsState{}
	s.baseURL = pairing.URL
	s.deviceName = deviceName
	s.finger = response.Fingerprint
	s.connection = WaitingForOwner
	s.note = ""
	s.pairing = s.autoRunning
	s.pairingError = ""
	if s.base == nil {
		s.base = ctx
	}
	s.mu.Unlock()
	s.noteRoute(credentials)
	s.connect()
	return nil
}

func (s *State) failPairing(err error) error {
	s.mu.Lock()
	s.pairing = false
	s.pairingError = keepError("describePairing", err)
	s.mu.Unlock()
	s.changed()
	return err
}

// Unpair forgets the device: it stops the stream and deletes the stored
// credentials. heya keeps the device until `heya app revoke`.
func (s *State) Unpair() error {
	s.mu.Lock()
	if s.cancel != nil {
		s.cancel()
		s.cancel = nil
	}
	if s.autoCancel != nil {
		s.autoCancel()
		s.autoCancel = nil
	}
	s.autoID++
	s.pairing = false
	s.api = nil
	s.connection = Unpaired
	s.note = locales.Message("stateUnpaired")
	s.deviceName = ""
	s.finger = ""
	s.baseURL = ""
	s.pending = nil
	s.pendingReady = false
	s.frameCount = 0
	s.tasks = nil
	s.tasksReady = false
	s.taskNoticed = nil
	s.attentionNoticed = nil
	s.claudeAlertsReady = false
	s.claudeNoticed = nil
	s.taskInterim = nil
	s.chatReady = false
	s.chatNotified = nil
	s.taskUnread = nil
	s.ownerSessions, s.unreachable = nil, nil
	s.sessionsLoaded, s.sessionsErr = false, ""
	if s.terminalCancel != nil {
		s.terminalCancel()
	}
	s.terminalGeneration++
	s.terminal = TerminalView{}
	s.queue = heyaapi.Queue{}
	s.task = nil
	s.kept = keptTasks{}
	s.taskID = 0
	s.taskError = ""
	s.events = nil
	s.oldest = 0
	s.hasOlder = false
	s.historyLoaded = false
	s.historyError = ""
	s.progress, s.session = Progress{}, Session{}
	s.seats, s.mainSeat = nil, nil
	s.seatRoles, s.seatPlan, s.seatModels = heyaapi.SeatRoles{}, heyaapi.SeatPlan{}, heyaapi.SeatModels{}
	s.seatStatus, s.accounts = nil, accountsState{gen: s.accounts.gen + 1} // reads begun before answer into nothing
	s.team = TeamView{}
	s.agents, s.agentsOpened, s.providers = AgentsView{}, false, ProvidersView{}
	s.seatSwitching, s.seatError = "", ""
	s.taskDirs = nil
	s.review = reviewState{}
	s.highlights = highlightsState{}
	s.outgoing = nil
	s.pairingError = ""
	s.mu.Unlock()
	s.changed()
	return s.deps.Store.Delete()
}
