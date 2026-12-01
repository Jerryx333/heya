package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// testNow is the clock every view test shares, so the times in the texts come
// out the same on any machine.
var testNow = time.Date(2026, 10, 27, 15, 4, 5, 0, time.Local)

// at is a test timestamp: minutes from testNow, in milliseconds.
func at(minutes int) int64 { return testNow.Add(time.Duration(minutes) * time.Minute).UnixMilli() }

func intPtr(value int) *int { return &value }

// testAPI is the fake heya a view test talks to: it answers from the fields the
// test sets and records what the interface asked for.
type testAPI struct {
	todayRead        func(context.Context) (heyaapi.TodayView, error)
	switchesValue    heyaapi.SettingsSwitches
	switchesFail     bool
	switchesSaves    []string // each switch write: the body POST /api/settings/switches would carry
	personalValue    heyaapi.PersonalSettings
	personalReads    int
	personalRev      int64
	personalBase     string
	personalConflict bool
	// cloudUsers answers GET /api/cloud/users; nil: heya has no such page.
	cloudUsers      *heyaapi.CloudUsers
	cloudUsersErr   error
	cloudUsersLast  *heyaapi.CloudUsers // ?last=1; nil answers as a heya from before it
	cloudUsersGate  chan struct{}      // the slow read waits on it when set
	cloudUsersFresh int
	// computers answers GET /api/computers; nil answers 404, as a heya
	// before it. computerReads counts the reads.
	computers     *heyaapi.Computers
	computerReads int
	// pinErr is what PUT /api/tasks/<id>/pin answers instead of 204.
	pinErr error
	// plugins answers GET /api/plugins (pluginsErr instead when set);
	// plugin answers a feature's call, pluginCalls are those made.
	plugins      []string
	pluginsErr   error
	plugin       func(method, name, path string, body []byte) ([]byte, error)
	pluginCalls  []string
	sessions     heyaapi.SessionsResponse
	seenSessions []string
	// doctor answers POST /api/doctor; doctorCalls says whether each
	// asked for 试答一句.
	doctor      func(context.Context, bool) (heyaapi.DoctorReport, error)
	doctorCalls []bool
	// suggest answers POST /api/suggest; suggestAsked is what was asked.
	suggest      func(text string) string
	suggestAsked []string
	// suggestHold, when set, keeps Suggest until it is closed or the
	// request is cancelled; suggestCancelled counts the cancelled ones.
	suggestHold      chan struct{}
	suggestCancelled int
	closedTasks      []int64
	onCloseTask      func(int64)
	reopened         []int64
	reopenOut        heyaapi.TaskReopened
	search           func(query string) heyaapi.AppSearch
	searchAsked      []string
	taskFroms        []int64
	mu               sync.Mutex

	me       heyaapi.MeResponse
	meErr    error
	pairOut  heyaapi.PairResponse
	pairErr  error
	pairCall []string

	pending    []heyaapi.PendingItem
	pendingErr error

	history      heyaapi.HistoryPage
	historyOlder heyaapi.HistoryPage
	historyErr   error
	historyAsk   []int64

	sendErr   error
	sendBlock chan struct{}
	sendCalls []messageCall
	// handoffCalls are the 「交给 Heya」 clicks sent.
	handoffCalls []handoffCall

	uploads   []string // names, in upload order
	uploadErr error
	// uploadDrops fails that many uploads as if heya could not be reached.
	uploadDrops int
	// uploadBlock holds UploadFile until closed or cancelled; cancelled
	// counts the uploads cancelled meanwhile.
	uploadBlock chan struct{}
	cancelled   int

	// messages is each session's conversation; messagesErr answers instead.
	messages    map[string]heyaapi.SessionMessages
	messagesErr error
	// images answers SessionImage by "ref/n".
	images map[string][]byte

	taskSendBlock chan struct{}
	taskSendErr   error
	// taskBlock holds Task (a task's record) until closed, as a slow heya does.
	taskBlock chan struct{}
	// tasksSlow holds Tasks (the list) that long, as a busy heya does.
	tasksSlow   time.Duration
	sessionsErr error

	approveIDs  []string
	rejectCalls []messageCall
	answerCalls []heyaapi.QuestionAnswer

	tasks []heyaapi.Task
	task  heyaapi.TaskDetail
	// taskByID answers Task for those ids instead of task (a subtask's own record).
	taskByID  map[int64]heyaapi.TaskDetail
	createOut heyaapi.CreateTaskResponse
	creates   []heyaapi.CreateTaskRequest

	seats heyaapi.SeatsResponse
	dirs  []string
	// The seats page: the status it reads, the switches it asked for
	// ("codex off", "dispatch off 2h", "dispatch on") and their error.
	seatStatus heyaapi.SeatStatusResponse
	switches   []string
	switchErr  error
	// downloads are the attachments heya has, by ID.
	downloads map[string][]byte

	// The queue bar's calls: ■ on a task, Withdraw and Send now.
	interrupts   []int64
	warms        []int64
	goes         []int64 // tasks let go ahead of their directory wait
	seatSwitches []string
	// selectionSwitches are cross-computer exact tasks' model changes, as "id ns/id effort".
	selectionSwitches []string
	moves             []string
	withdraws         []int64
	withdrawn         heyaapi.Withdrawn
	withdrawEr        error
	sentNow           []int64

	review testReview
	// highlights answers the 要事 page.
	highlights testHighlights
}

type messageCall struct {
	ID          string
	Text        string
	Attachments []string
	Reply       string
	Quote       string
}

func (f *testAPI) Me(context.Context) (heyaapi.MeResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	me := f.me
	if me.Status == "" {
		me.Status = "active"
	}
	if me.DeviceID == "" {
		me.DeviceID, me.Name = "dev-9", "mac-a"
	}
	return me, f.meErr
}

func (f *testAPI) Pair(_ context.Context, code, name string) (heyaapi.PairResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.pairCall = []string{code, name}
	if f.pairErr != nil {
		return heyaapi.PairResponse{}, f.pairErr
	}
	out := f.pairOut
	if out.DeviceID == "" {
		out.DeviceID = "dev-9"
	}
	if out.Status == "" {
		out.Status = "pending"
	}
	return out, nil
}

// Pending answers from the list, which loses the items this test has settled.
func (f *testAPI) Pending(context.Context) (heyaapi.PendingList, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.pendingErr != nil {
		return heyaapi.PendingList{}, f.pendingErr
	}
	return heyaapi.PendingList{Items: append([]heyaapi.PendingItem(nil), f.pending...)}, nil
}

func (f *testAPI) History(_ context.Context, before int64, _ int) (heyaapi.HistoryPage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.historyAsk = append(f.historyAsk, before)
	if f.historyErr != nil {
		return heyaapi.HistoryPage{}, f.historyErr
	}
	if before == 0 {
		return f.history, nil
	}
	return f.historyOlder, nil
}

func (f *testAPI) SendMessage(_ context.Context, id, text string, attachments ...string) (heyaapi.SendResponse, error) {
	f.mu.Lock()
	block, err := f.sendBlock, f.sendErr
	f.sendCalls = append(f.sendCalls, messageCall{ID: id, Text: text, Attachments: attachments})
	f.mu.Unlock()
	if block != nil {
		<-block
	}
	return heyaapi.SendResponse{RequestID: "app:" + id}, err
}

func (f *testAPI) SendHandoff(_ context.Context, id, text string, taskID int64, ref string) (heyaapi.SendResponse, error) {
	f.mu.Lock()
	err := f.sendErr
	f.handoffCalls = append(f.handoffCalls, handoffCall{ID: id, Text: text, Task: taskID, Ref: ref})
	f.mu.Unlock()
	return heyaapi.SendResponse{RequestID: "app:" + id}, err
}

type handoffCall struct {
	ID, Text, Ref string
	Task          int64
}

func (f *testAPI) Approve(_ context.Context, id string) (heyaapi.CardResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.approveIDs = append(f.approveIDs, id)
	f.dropPending(id, -1)
	return heyaapi.CardResult{Status: "approved", Text: "已批准"}, nil
}

func (f *testAPI) Reject(_ context.Context, id, reason string) (heyaapi.CardResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.rejectCalls = append(f.rejectCalls, messageCall{ID: id, Text: reason})
	f.dropPending(id, -1)
	return heyaapi.CardResult{Status: "rejected", Text: "已拒绝"}, nil
}

func (f *testAPI) AnswerQuestion(_ context.Context, id string, answer heyaapi.QuestionAnswer) (heyaapi.CardResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.answerCalls = append(f.answerCalls, answer)
	return heyaapi.CardResult{Status: "answered", Text: ""}, nil
}

// dropPending removes what the daemon would stop listing once it is decided.
func (f *testAPI) dropPending(id string, index int) {
	kept := f.pending[:0]
	for _, item := range f.pending {
		if item.ID == id && (index < 0 || sameIndex(item.Index, index)) {
			continue
		}
		kept = append(kept, item)
	}
	f.pending = kept
}

func sameIndex(got *int, want int) bool { return got != nil && *got == want }

func (f *testAPI) Tasks(ctx context.Context) (heyaapi.TaskList, error) {
	f.mu.Lock()
	slow := f.tasksSlow
	f.mu.Unlock()
	if slow > 0 {
		select {
		case <-time.After(slow):
		case <-ctx.Done():
			return heyaapi.TaskList{}, ctx.Err()
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	return heyaapi.TaskList{Tasks: append([]heyaapi.Task(nil), f.tasks...)}, nil
}

// TaskFrom keeps the from asked for; search answers GET /api/search, an
// error when nil (an older heya).
func (f *testAPI) TaskTerminal(context.Context, int64) (heyaapi.TaskTerminal, error) {
	return heyaapi.TaskTerminal{State: "none", Status: "closed"}, nil
}

func (f *testAPI) TaskFrom(ctx context.Context, id, from int64) (heyaapi.TaskDetail, error) {
	f.mu.Lock()
	f.taskFroms = append(f.taskFroms, from)
	f.mu.Unlock()
	return f.Task(ctx, id)
}

func (f *testAPI) Search(_ context.Context, query string) (heyaapi.AppSearch, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.searchAsked = append(f.searchAsked, query)
	if f.search == nil {
		return heyaapi.AppSearch{}, &heyaapi.Error{Status: 404, Code: "not-found"}
	}
	return f.search(query), nil
}

func (f *testAPI) Task(ctx context.Context, id int64) (heyaapi.TaskDetail, error) {
	f.mu.Lock()
	block := f.taskBlock
	f.mu.Unlock()
	if block != nil {
		select {
		case <-block:
		case <-ctx.Done():
			return heyaapi.TaskDetail{}, ctx.Err()
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if detail, ok := f.taskByID[id]; ok {
		detail.Task.ID = id
		return detail, nil
	}
	detail := f.task
	detail.Task.ID = id
	return detail, nil
}

func (f *testAPI) SendTaskMessage(_ context.Context, taskID int64, id, text, reply, quote, _ string, attachments ...string) (heyaapi.TaskMutation, error) {
	f.mu.Lock()
	f.sendCalls = append(f.sendCalls, messageCall{ID: fmt.Sprintf("task-%d:%s", taskID, id), Text: text, Attachments: attachments, Reply: reply, Quote: quote})
	block, err := f.taskSendBlock, f.taskSendErr
	f.mu.Unlock()
	if block != nil {
		<-block
	}
	return heyaapi.TaskMutation{RequestID: "app:" + id, Status: "running"}, err
}

func (f *testAPI) StopTask(_ context.Context, id int64) (heyaapi.TaskMutation, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return heyaapi.TaskMutation{Status: "stopped"}, nil
}

func (f *testAPI) SwitchTaskSeat(_ context.Context, id int64, seat, effort, model string, meteredOK bool) (heyaapi.TaskSeatSwitched, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	switched := fmt.Sprintf("%d %s %s", id, seat, effort)
	if model != "" {
		switched += " " + model
	}
	if meteredOK {
		switched += " metered"
	}
	f.seatSwitches = append(f.seatSwitches, switched)
	return heyaapi.TaskSeatSwitched{Seat: seat, Changed: true}, nil
}

func (f *testAPI) SwitchTaskSelection(_ context.Context, id int64, selection heyaapi.Selection, meteredOK bool) (heyaapi.TaskSelectionSwitched, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	switched := fmt.Sprintf("%d %s/%s %s", id, selection.Model.NS, selection.Model.ID, deref(selection.Effort))
	if meteredOK {
		switched += " metered"
	}
	f.selectionSwitches = append(f.selectionSwitches, switched)
	return heyaapi.TaskSelectionSwitched{Selection: selection, Changed: true}, nil
}

func (f *testAPI) TaskAction(_ context.Context, id int64, action string) (heyaapi.TaskMutation, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if action == "go" {
		f.goes = append(f.goes, id)
		return heyaapi.TaskMutation{Status: "idle"}, nil
	}
	if action == "warm" {
		f.warms = append(f.warms, id)
		return heyaapi.TaskMutation{Status: "idle"}, nil
	}
	f.interrupts = append(f.interrupts, id)
	return heyaapi.TaskMutation{Status: "idle"}, nil
}

func (f *testAPI) Withdraw(_ context.Context, id int64) (heyaapi.Withdrawn, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.withdraws = append(f.withdraws, id)
	return f.withdrawn, f.withdrawEr
}

func (f *testAPI) ResolveForwarded(_ context.Context, _, _ string) (heyaapi.Withdrawn, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.withdrawn, f.withdrawEr
}

func (f *testAPI) SendNow(_ context.Context, id int64) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sentNow = append(f.sentNow, id)
	return nil
}

func (f *testAPI) CloseTask(_ context.Context, id int64) (heyaapi.TaskMutation, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.closedTasks = append(f.closedTasks, id)
	if f.onCloseTask != nil {
		f.onCloseTask(id)
	}
	return heyaapi.TaskMutation{Status: "closed"}, nil
}

func (f *testAPI) CreateTask(_ context.Context, request heyaapi.CreateTaskRequest) (heyaapi.CreateTaskResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.creates = append(f.creates, request)
	out := f.createOut
	if out.ID == 0 {
		out.ID = 7
	}
	return out, nil
}

func (f *testAPI) Seats(context.Context) (heyaapi.SeatsResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.seats, nil
}

func (f *testAPI) SeatStatus(context.Context) (heyaapi.SeatStatusResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	status := f.seatStatus
	status.Seats = append([]heyaapi.SeatStatus(nil), status.Seats...)
	return status, nil
}

// SetSeatRoles is heya's PUT /api/seats/roles: the three orders become the
// default split, each lane the owner's from then on.
func (f *testAPI) SetSeatRoles(_ context.Context, roles heyaapi.SeatRoles) error {
	f.mu.Lock()
	f.switches = append(f.switches, fmt.Sprintf("roles %v %v %v", roles.Write, roles.Review, roles.Draft))
	f.seats.Roles = roles
	f.mu.Unlock()
	d := f.teamData()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.policy.Fallback = map[string][]string{"write": roles.Write, "review": roles.Review, "draft": roles.Draft}
	d.policy.FallbackOwned = map[string]bool{"write": true, "review": true, "draft": true}
	return nil
}

func (f *testAPI) SetSeatModel(_ context.Context, name, model, effort string) (heyaapi.SeatModelResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.switches = append(f.switches, "model "+name+" "+model+" "+effort)
	if f.switchErr != nil {
		return heyaapi.SeatModelResponse{}, f.switchErr
	}
	for i := range f.seats.Seats {
		if f.seats.Seats[i].Name == name {
			f.seats.Seats[i].Model, f.seats.Seats[i].Effort = &model, &effort
		}
	}
	return heyaapi.SeatModelResponse{Name: name, Model: model, Effort: effort}, nil
}

func (f *testAPI) SetDispatch(_ context.Context, off bool, span string) (heyaapi.DispatchState, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	call := "dispatch on"
	if off {
		call = strings.TrimSpace("dispatch off " + span)
	}
	f.switches = append(f.switches, call)
	if f.switchErr != nil {
		return heyaapi.DispatchState{}, f.switchErr
	}
	f.seatStatus.Dispatch = heyaapi.DispatchState{Off: off}
	return f.seatStatus.Dispatch, nil
}

func (f *testAPI) TaskDirs(context.Context) (heyaapi.TaskDirsResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return heyaapi.TaskDirsResponse{Dirs: f.dirs}, nil
}

// Events keeps the stream open until the test's context ends: frames come
// from the test calling the state itself.
func (f *testAPI) Events(ctx context.Context, _ heyaapi.EventHandlers) error {
	<-ctx.Done()
	return ctx.Err()
}

// testApp is the App a view test drives: a fake heya, a clock that stands
// still, and actions that finish before the click returns.
type testApp struct {
	a     *App
	api   *testAPI
	store *heyaapi.MemoryStore
	// standby answers heya-standby; never the real script.
	standby *fakeStandby
	// xhz answers xhz-pool; never the real script.
	xhz *fakeXhzPool
	// privacy is the permission records' directory; never the real ~/.heya.
	privacy string
}

func newTestApp(t *testing.T, api *testAPI, paired bool) *testApp {
	t.Helper()
	return newTestAppWithAPI(t, api, paired, api)
}

func newTestAppWithAPI(t *testing.T, api *testAPI, paired bool, client appstate.API) *testApp {
	t.Helper()
	store := heyaapi.NewMemoryStore()
	if paired {
		key, err := heyaapi.GenerateKey()
		if err != nil {
			t.Fatal(err)
		}
		der, err := heyaapi.MarshalPrivateKey(key)
		if err != nil {
			t.Fatal(err)
		}
		if err := store.Save(heyaapi.Credentials{URL: "http://127.0.0.1:8790", DeviceID: "dev-9", PrivateKey: der}); err != nil {
			t.Fatal(err)
		}
	}
	h := &testApp{api: api, store: store, standby: &fakeStandby{}, xhz: &fakeXhzPool{}, privacy: t.TempDir()}
	h.a = newAppWith(appstate.Deps{
		Standby:    h.standby.run,
		XhzPool:    h.xhz.run,
		PrivacyDir: h.privacy,
		Store:      store,
		RunPairCLI: func(context.Context, string) (appstate.PairProcess, error) {
			return nil, errors.New("heyaapp:1:secret-code")
		},
		Now:          func() time.Time { return testNow },
		PollInterval: time.Hour,
		RetryWait:    time.Hour,
		NewClient:    func(string, *heyaapi.Signer) (appstate.API, error) { return client, nil },
	})
	h.a.sessionFiles = t.TempDir() // never the real cache
	h.a.sessionsShown = true       // the session tests click its rows; TestNoSessionsGroup checks the App's own default
	for _, key := range []string{foldDone, foldLater, foldWaiting} {
		h.a.navFolds[key] = false // the task tests click these rows; TestNavGroupsFold checks the App's own default
	}
	h.a.themeFile = t.TempDir() + "/theme"
	h.a.alertDismissFile = t.TempDir() + "/acknowledged-alerts.json"
	h.a.appearanceFile = t.TempDir() + "/appearance"
	h.a.setSource = func(mygo.ThemeSource) {} // never the app's real appearance
	h.a.languageFile = t.TempDir() + "/language"
	h.a.setLocale = func(string) {} // never the app's real language
	h.a.seatFile = t.TempDir() + "/seat"
	h.a.navWidthFile = t.TempDir() + "/nav-width"
	h.a.boardWidthFile = t.TempDir() + "/board-width"
	h.a.taskSortFile = t.TempDir() + "/task-sort"
	h.a.sidePaneFile = t.TempDir() + "/side-pane"
	h.a.taskPageFile = t.TempDir() + "/task-page.json"
	h.a.assistantNameFile = t.TempDir() + "/assistant-name"
	h.a.keys.file = t.TempDir() + "/shortcuts.json"
	t.Cleanup(func() { kit.SetActiveTheme(0); assistantName = "Heya" })
	h.a.dispatch = func(fn func()) { fn() }
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	h.a.mu.Lock()
	h.a.ctx = ctx
	h.a.mu.Unlock()
	if paired {
		go h.a.state.Start(ctx)
	} else {
		// An empty store answers at once: the App leaves Starting for the pairing page.
		h.a.state.Start(ctx)
	}
	return h
}

// waitReady is the connected App after its first load, which the stream's
// goroutine does on its own.
func (h *testApp) waitReady(t *testing.T) {
	t.Helper()
	h.waitUntil(t, "连上并读完第一批", func(s appstate.Snapshot) bool {
		return s.Connection == appstate.Connected && s.PendingReady && s.HistoryLoaded && s.Tasks != nil && s.Team.Policy != nil && s.Team.AIs != nil
	})
}

func (h *testApp) waitUntil(t *testing.T, what string, ok func(appstate.Snapshot) bool) appstate.Snapshot {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		snapshot := h.a.state.Snapshot()
		if ok(snapshot) {
			return snapshot
		}
		if time.Now().After(deadline) {
			t.Fatalf("等了 5 秒还是没等到%s：连接%v、待办%d、历史%v", what, snapshot.Connection, snapshot.PendingCount, snapshot.HistoryLoaded)
		}
		time.Sleep(2 * time.Millisecond)
	}
}

// TestStartingShowsNothingBeforeTheKeychainAnswers keeps the pairing page
// from flashing while the stored credentials are still being read.
func TestStartingShowsNothingBeforeTheKeychainAnswers(t *testing.T) {
	a := newAppWith(appstate.Deps{Store: heyaapi.NewMemoryStore()})
	tt := ui.NewTester(a.mainView, 1120, 760)
	if tt.HasText("连接 heya") || len(tt.Texts()) != 0 {
		t.Fatalf("还在读钥匙串时就显示了内容：%q", tt.Texts())
	}
}

func (h *testApp) main(t *testing.T) *ui.Tester {
	t.Helper()
	return ui.NewTester(h.a.mainView, 1120, 760)
}

// settings is the Settings window, opened by the gear or
// selectSettings.
func (h *testApp) settings(t *testing.T) *ui.Tester {
	t.Helper()
	// Legacy settings helpers start in account management; division-first is exercised by readyAIPage.
	if h.a.settingsTab == tabAIs {
		h.a.aiManaging = true
	}
	return ui.NewTester(h.a.settingsView, 900, 760)
}

// chat is the main window with the main chat chosen.
func (h *testApp) chat(t *testing.T) *ui.Tester {
	t.Helper()
	h.a.sel = selChat
	return ui.NewTester(h.a.mainView, 1120, 760)
}

// mustClick fails the test when the interface shows no such thing to click.
func mustClick(t *testing.T, tt *ui.Tester, label string) {
	t.Helper()
	if err := tt.Click(label); err != nil {
		t.Fatalf("点「%s」：%v\n界面上有：%q", label, err, tt.Texts())
	}
}

// hasLabel reports whether the frame shows exactly that text, which a button
// is the only way to say.
func hasLabel(tt *ui.Tester, label string) bool {
	for _, text := range tt.Texts() {
		if text == label {
			return true
		}
	}
	return false
}

func mustLabel(t *testing.T, tt *ui.Tester, label string) {
	t.Helper()
	if !hasLabel(tt, label) {
		t.Errorf("界面上没有正好写着「%s」的东西：%q", label, tt.Texts())
	}
}

func TestAutomaticPairingPage(t *testing.T) {
	h := newTestApp(t, &testAPI{}, false)
	h.waitUntil(t, "失败后可重试", func(s appstate.Snapshot) bool { return s.PairingError != "" })
	tt := h.main(t)
	mustLabel(t, tt, "重试")
	for _, text := range tt.Texts() {
		if strings.Contains(text, "heyaapp:") || strings.Contains(text, "secret-code") {
			t.Fatal("界面泄露配对串")
		}
	}
	_ = h.a.state.Unpair()
	tt.Frame()
	mustLabel(t, tt, "重新连接")
}

func TestConnectionViews(t *testing.T) {
	a := newAppWith(appstate.Deps{Store: heyaapi.NewMemoryStore()})
	for _, item := range []struct {
		snapshot     appstate.Snapshot
		text, button string
	}{
		{appstate.Snapshot{Connection: appstate.Unpaired, Pairing: true}, "正在连接…", ""},
		{appstate.Snapshot{Connection: appstate.WaitingForOwner, Pairing: true}, "正在连接…", ""},
		{appstate.Snapshot{Connection: appstate.Revoked}, "这台 Mac 已被吊销", "重新连接"},
	} {
		tt := ui.NewTester(func(c *ui.Context) { a.pairingView(c, item.snapshot) }, 1120, 740)
		mustLabel(t, tt, item.text)
		if item.button != "" {
			mustLabel(t, tt, item.button)
		}
		for _, text := range tt.Texts() {
			if strings.Contains(text, "heyaapp:") || strings.Contains(text, "终端") {
				t.Fatal("obsolete pairing interface")
			}
		}
	}
}

// TestApprovalCardApproves is the left column's main action.
func TestApprovalCardApproves(t *testing.T) {
	api := &testAPI{pending: []heyaapi.PendingItem{approvalItem()}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	if connectionLight(h.a.state.Snapshot()) != lightOnline {
		t.Fatal("not online") // the dot on 设置 , no word while online
	}
	mustClick(t, tt, "执行命令")
	tt.Frame()
	if !tt.HasText("删掉旧的构建产物") || !tt.HasText("这一步只删构建产物，都能重新生成") {
		t.Fatalf("审批卡没写清要做什么和为什么：%q", tt.Texts())
	}
	// The heading names the rule; the why line goes without a 「为什么要批：」 label.
	for _, text := range tt.Texts() {
		if strings.Contains(text, "为什么要批") {
			t.Fatalf("审批卡又带上了「为什么要批：」：%q", text)
		}
	}
	mustClick(t, tt, "显示全部")
	tt.Frame()
	mustLabel(t, tt, "收起")

	mustClick(t, tt, "批准")
	h.api.mu.Lock()
	approved := append([]string(nil), h.api.approveIDs...)
	h.api.mu.Unlock()
	if !reflect.DeepEqual(approved, []string{"approval-1"}) {
		t.Errorf("批准没调到 approve：%q", approved)
	}
	tt.Frame()
	if tt.HasText("需要你") {
		t.Errorf("批准之后左栏还有 Needs you：%q", tt.Texts())
	}
}

// TestTaskApprovalCardIsLean: in its task's page an approval leaves out the
// line that names the task, right under the task's title, and shows what the
// step sends instead of the command (老板 「把任务那行也就是第一行
// 去掉，把命令那行去掉」).
func TestTaskApprovalCardIsLean(t *testing.T) {
	id := int64(9)
	task := heyaapi.Task{ID: id, Title: "学 Heeler 手机接任务终端", Status: "running", CreatedAt: at(-30)}
	detail := "推文：查了 Heeler：\n1/ 只走 SSH 直连"
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}, pending: []heyaapi.PendingItem{{
		Target: "approval", ID: "approval-9", Outlet: "app", CreatedAt: at(-1), ExpiresAt: at(30), EventID: 31,
		Approval: &heyaapi.Approval{ID: "approval-9", Tool: "Bash", Task: &id, ExpiresAt: at(30),
			Preview: "cd /repo && ./bin/research ship heeler --tweet '查了 Heeler：'", Label: "发布调研报告并发推",
			Summary: "「Heeler 手机看 agent」", Why: "用你的 X 账号公开发出，收不回", Detail: &detail},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "学 Heeler 手机接任务终端")
	h.waitUntil(t, "task", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	for _, want := range []string{"发布调研报告并发推", "「Heeler 手机看 agent」", "用你的 X 账号公开发出，收不回", "推文：查了 Heeler：", "1/ 只走 SSH 直连", "批准"} {
		mustLabel(t, tt, want)
	}
	for _, text := range tt.Texts() {
		if text == "任务 #9" || strings.Contains(text, "bin/research") {
			t.Fatalf("任务页的审批卡还有任务那行或命令：%q", tt.Texts())
		}
	}
}

// TestApprovalLinesKeepIndent: a Bash card's lines as the server sent them,
// an indented line of a message keeping its spaces; other tools keep their
// preview.
func TestApprovalLinesKeepIndent(t *testing.T) {
	detail := "内容：第一行\n  缩进的一行  \n\n"
	card := func(tool string) appstate.Card {
		return appstate.Card{PendingItem: heyaapi.PendingItem{Approval: &heyaapi.Approval{Tool: tool, Detail: &detail}}}
	}
	if lines, plain := approvalLines(card("Bash")); !plain || !reflect.DeepEqual(lines, []string{"内容：第一行", "  缩进的一行"}) {
		t.Fatalf("Bash 卡的行不对：%q %v", lines, plain)
	}
	if _, plain := approvalLines(card("Edit")); plain {
		t.Fatal("别的工具也改成了只显示行")
	}
}

// TestApprovalCardRejectsWithReason is the thin outline button: it opens a
// reason field first, and rejecting with no reason is allowed.
func TestApprovalCardRejectsWithReason(t *testing.T) {
	api := &testAPI{pending: []heyaapi.PendingItem{approvalItem()}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "执行命令")
	tt.Frame()
	mustClick(t, tt, "拒绝")
	tt.Frame()
	if !hasLabel(tt, "带理由拒绝") {
		t.Fatalf("拒绝没有先问一步：%q", tt.Texts())
	}
	mustClick(t, tt, "带理由拒绝")
	api.mu.Lock()
	calls := append([]messageCall(nil), api.rejectCalls...)
	api.mu.Unlock()
	if len(calls) != 1 || calls[0].ID != "approval-1" {
		t.Fatalf("拒绝没调到 reject：%+v", calls)
	}
}

func approvalItem() heyaapi.PendingItem {
	return heyaapi.PendingItem{
		Target: "approval", ID: "approval-1", Outlet: "app",
		CreatedAt: at(-3), ExpiresAt: at(30), EventID: 21,
		Approval: &heyaapi.Approval{
			ID: "approval-1", Tool: "Bash",
			Preview: "rm -rf build\nrm -rf dist\nrm -rf node_modules\nrm -rf coverage\n" +
				"rm -rf .turbo\nrm -rf tmp\nrm -rf out\n",
			ExpiresAt: at(30), Summary: "删掉旧的构建产物", Why: "这一步只删构建产物，都能重新生成",
		},
	}
}

// TestQuestionCardSendsTheChosenOptions is the answering: a single choice
// submits at once, several choices wait for 提交 and go as one answer.
func TestQuestionCardSendsTheChosenOptions(t *testing.T) {
	t.Run("单选点一下就提交", func(t *testing.T) {
		api := &testAPI{pending: []heyaapi.PendingItem{questionItem(false)}}
		h := newTestApp(t, api, true)
		h.waitReady(t)
		tt := h.main(t)
		mustClick(t, tt, "Heya 有个问题")
		tt.Frame()
		mustClick(t, tt, "早上")
		if got := api.answers(t); len(got) != 1 || !reflect.DeepEqual(got[0], heyaapi.SelectedAnswer(0, 0)) {
			t.Fatalf("提交的 selected 不对：%+v", got)
		}
		tt.Frame()
		// The card no task owns is answered on 要事 and leaves it; the
		// full record still shows it ticked.
		if h.a.sel != selHighlights || !tt.HasText("没有要你处理的事") {
			t.Errorf("答过的提问还在要事里：%q", tt.Texts())
		}
		openFullRecord(t, h, tt)
		if !tt.HasText("已回答") {
			t.Errorf("答过的子问题没打勾：%q", tt.Texts())
		}
	})

	t.Run("多选攒起来一起提交", func(t *testing.T) {
		api := &testAPI{pending: []heyaapi.PendingItem{questionItem(true)}}
		h := newTestApp(t, api, true)
		h.waitReady(t)
		tt := h.main(t)
		mustClick(t, tt, "Heya 有个问题")
		tt.Frame()
		mustClick(t, tt, "早上")
		mustClick(t, tt, "晚上")
		if got := api.answers(t); len(got) != 0 {
			t.Fatalf("多选的不该自己提交：%+v", got)
		}
		mustClick(t, tt, "提交")
		got := api.answers(t)
		if len(got) != 1 || !reflect.DeepEqual(got[0], heyaapi.SelectedAnswer(0, 0, 1)) {
			t.Fatalf("提交的 selected 不对：%+v", got)
		}
	})
}

func (f *testAPI) answers(t *testing.T) []heyaapi.QuestionAnswer {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]heyaapi.QuestionAnswer(nil), f.answerCalls...)
}

func questionItem(multi bool) heyaapi.PendingItem {
	return heyaapi.PendingItem{
		Target: "question", ID: "ask-1", Index: intPtr(0), Outlet: "app",
		CreatedAt: at(-2), ExpiresAt: at(30), EventID: 22,
		Question: &heyaapi.Question{ID: "ask-1", Index: 0, Kind: "ask", ExpiresAt: at(30),
			Item: heyaapi.QuestionItem{
				Question: "什么时候跑？", Header: "时间", MultiSelect: multi,
				Options: []heyaapi.QuestionOption{{Label: "早上"}, {Label: "晚上"}},
			}},
	}
}

// planItem is a plan waiting for the owner: a Markdown body and two ways out.
func planItem() heyaapi.PendingItem {
	return heyaapi.PendingItem{
		Target: "question", ID: "plan-1", Index: intPtr(0), Outlet: "app",
		CreatedAt: at(-1), ExpiresAt: at(20), EventID: 23,
		Question: &heyaapi.Question{ID: "plan-1", Index: 0, Kind: "plan", ExpiresAt: at(20),
			Item: heyaapi.QuestionItem{Question: "## 计划\n\n1. 先跑测试\n2. 再改配置\n\n- [ ] 检查签名"}},
	}
}

// TestPlanCardWantsAWordBeforeRevising is 「要改」: the body is Markdown, and
// asking for changes needs a word about what to change before it goes.
func TestPlanCardWantsAWordBeforeRevising(t *testing.T) {
	item := planItem()
	api := &testAPI{pending: []heyaapi.PendingItem{item}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "确认计划")
	tt.Frame()
	if !tt.HasText("先跑测试") || !tt.HasText("检查签名") {
		t.Fatalf("计划正文没按 Markdown 显示：%q", tt.Texts())
	}
	// 要改 without a word about what to change is not an answer.
	mustClick(t, tt, "修改")
	if got := api.answers(t); len(got) != 0 {
		t.Fatalf("没写要改什么就提交了：%+v", got)
	}
	h.a.cardDraft["q:plan-1:0"] = "先别动线上的配置"
	tt.Frame()
	mustClick(t, tt, "修改")
	got := api.answers(t)
	if len(got) != 1 || got[0].Approve == nil || *got[0].Approve || got[0].Text != "先别动线上的配置" {
		t.Fatalf("计划没按「要改」提交：%+v", got)
	}
}

// TestPlanCardAcceptsThePlan is 「按计划做」: it goes with no text attached.
func TestPlanCardAcceptsThePlan(t *testing.T) {
	api := &testAPI{pending: []heyaapi.PendingItem{planItem()}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "确认计划")
	tt.Frame()
	mustClick(t, tt, "开始")
	got := api.answers(t)
	if len(got) != 1 || got[0].Approve == nil || !*got[0].Approve {
		t.Fatalf("计划没按「按计划做」提交：%+v", got)
	}
}

// TestNewTaskFormSendsTheRequest is the one box of a new task: its first
// line names the task, the whole of it is what to do, and the agent goes by
// the seat's name rather than its label.
func TestNewTaskFormSendsTheRequest(t *testing.T) {
	high := "high"
	api := &testAPI{seats: heyaapi.SeatsResponse{Seats: []heyaapi.Seat{
		{Name: "claude-work", Label: "干活", Adapter: "claude", Effort: &high, CanLead: true},
		{Name: "codex-review", Label: "审稿", Adapter: "codex", CanLead: true},
		{Name: "private", Label: "私密", Adapter: "claude", CanLead: false},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	if !tt.HasText("没有任务") {
		t.Errorf("任务列表的空态没显示：%q", tt.Texts())
	}
	// An empty box sends nothing.
	mustClick(t, tt, "发送")
	api.mu.Lock()
	empty := len(api.creates)
	api.mu.Unlock()
	if empty != 0 {
		t.Fatal("空的新任务也发出去了")
	}
	h.a.newDraft = "整理本周提交\n五个仓库都统计一遍"
	h.a.newDir = "/tmp/report"
	h.a.newSeat = "claude-work"
	tt.Frame()
	mustLabel(t, tt, "模型 · 干活 · 高")
	mustClick(t, tt, "发送")

	api.mu.Lock()
	creates := append([]heyaapi.CreateTaskRequest(nil), api.creates...)
	api.mu.Unlock()
	want := heyaapi.CreateTaskRequest{Prompt: "整理本周提交\n五个仓库都统计一遍", Cwd: "/tmp/report", Seat: "claude-work"}
	if !reflect.DeepEqual(creates, []heyaapi.CreateTaskRequest{want}) {
		t.Fatalf("新任务的请求体不对：%+v", creates)
	}

	// The form stays, empty, with a toast; the toast opens the task.
	h.waitUntil(t, "建好任务", func(appstate.Snapshot) bool { return h.a.startedTask == 7 })
	tt.Frame()
	if h.a.sel != selNew || h.a.newDraft != "" {
		t.Errorf("建好以后不该离开新建页，框要清空：%q / %q", h.a.sel, h.a.newDraft)
	}
	if !tt.HasText("任务 #7 已开始") {
		t.Fatalf("建好以后没弹提示：%q", tt.Texts())
	}
	mustClick(t, tt, "任务 #7 已开始")
	h.waitUntil(t, "打开新任务", func(s appstate.Snapshot) bool { return s.TaskID == 7 })
	if h.a.sel != taskSel(7) {
		t.Errorf("点提示没打开任务：%q", h.a.sel)
	}
}

// TestNewTaskToastFades: Task  started shows over the form for a
// moment, then goes.
func TestNewTaskToastFades(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.main(t)
	h.a.newDraft = "整理本周提交"
	tt.Frame()
	mustClick(t, tt, "发送")
	h.waitUntil(t, "建好任务", func(appstate.Snapshot) bool { return h.a.startedTask == 7 })
	tt.Frame()
	if !tt.HasText("任务 #7 已开始") {
		t.Fatalf("没弹提示：%q", tt.Texts())
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, dir+"/task-started-toast.png")
	}
	tt.Advance(startedShown + time.Millisecond)
	tt.Frame()
	if tt.HasText("任务 #7 已开始") {
		t.Error("提示到时间没消失")
	}
}

// TestNewTaskKeepsTheLastSeat: the Seat chip starts on the seat the
// last task went with, also after a restart; one gone since is Default.
func TestNewTaskKeepsTheLastSeat(t *testing.T) {
	api := &testAPI{seats: heyaapi.SeatsResponse{Seats: []heyaapi.Seat{
		{Name: "claude-work", Label: "干活", Adapter: "claude", CanLead: true},
		{Name: "codex-review", Label: "审稿", Adapter: "codex", CanLead: true},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	h.a.newDraft = "第一件"
	h.a.newSeat = "codex-review"
	tt.Frame()
	mustClick(t, tt, "发送")
	h.waitUntil(t, "建好任务", func(appstate.Snapshot) bool { return h.a.startedTask == 7 })

	// A restart reads it back.
	h.a.newSeat = ""
	h.a.loadSeat()
	h.a.selectNew()
	tt.Frame()
	mustLabel(t, tt, "模型 · 审稿")

	// A seat removed since shows and sends as Default.
	api.mu.Lock()
	api.seats.Seats = api.seats.Seats[:1]
	api.mu.Unlock()
	h.a.state.RefreshSeats(h.a.context())
	h.waitUntil(t, "座位少了一个", func(s appstate.Snapshot) bool { return len(s.Seats) == 1 })
	h.a.newDraft = "第二件"
	tt.Frame()
	mustLabel(t, tt, "模型 · 默认")
	mustClick(t, tt, "发送")
	h.waitUntil(t, "发出第二件", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.creates) == 2
	})
	api.mu.Lock()
	seats := []string{api.creates[0].Seat, api.creates[1].Seat}
	api.mu.Unlock()
	if seats[0] != "codex-review" || seats[1] != "" {
		t.Errorf("两次的座位不对：%q", seats)
	}
}

func TestRelativeTextIsShort(t *testing.T) {
	for minutes, want := range map[int]string{0: "刚刚", 33: "33 分钟前", 150: "2 小时前", 3 * 24 * 60: "3 天前"} {
		if got := relativeText(at(-minutes), testNow); got != want {
			t.Errorf("%d 分钟前写成「%s」，想要「%s」", minutes, got, want)
		}
	}
}

// TestNewTaskShowsAtTheTopOfTheList keeps a task added while the list sits at
// its top in view, rather than above the row that was first.
func TestNewTaskShowsAtTheTopOfTheList(t *testing.T) {
	// More tasks than the window holds, so the list can scroll.
	var tasks []heyaapi.Task
	for id := 30; id >= 1; id-- {
		tasks = append(tasks, heyaapi.Task{ID: int64(id), Title: fmt.Sprintf("旧任务 %d", id), Status: "idle", CreatedAt: at(-60 - id)})
	}
	api := &testAPI{tasks: tasks}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	if !tt.HasText("旧任务 30") {
		t.Fatalf("最新的旧任务没显示：%q", tt.Texts())
	}
	api.mu.Lock()
	api.tasks = append([]heyaapi.Task{{ID: 31, Title: "新任务甲", Status: "running", CreatedAt: at(-1)}}, tasks...)
	api.mu.Unlock()
	h.a.state.RefreshTasks(context.Background())
	tt.Frame()
	tt.Frame()
	// Built is not enough: a row scrolled above the list is clipped to nothing.
	if row, ok := tt.Find("新任务甲"); !ok || row.H == 0 {
		t.Errorf("新任务被挤到列表可见范围上方：%+v", row)
	}
}

// TestTaskDetailShowsTheStepAndTimeline is the right column with a task open.
func TestTaskDetailShowsTheStepAndTimeline(t *testing.T) {
	api := &testAPI{tasks: []heyaapi.Task{{ID: 7, Title: "整理本周提交", Status: "running", CreatedAt: at(-30), Dir: "/tmp/report"}}}
	api.task = heyaapi.TaskDetail{
		Task: heyaapi.Task{ID: 7, Title: "整理本周提交", Status: "running", CreatedAt: at(-30), Dir: "/tmp/report",
			Step: &heyaapi.TaskStep{Summary: "在数第五个仓库", At: at(-1)}},
		Timeline: []heyaapi.TaskTimelineEntry{
			{Kind: "owner", At: at(-5), Text: "五个仓库都统计一遍"},
			{Kind: "report", At: at(-1), Text: "## 进度\n\n- 已完成四个仓库"},
		},
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	if !tt.HasText("还在做 · 最近：在数第五个仓库") {
		t.Errorf("没显示当前步骤：%q", tt.Texts())
	}
	if !tt.HasText("已完成四个仓库") || !tt.HasText("Heya") {
		t.Errorf("任务时间线没显示回报：%q", tt.Texts())
	}
	// 左右对话：老板的话靠右，回报靠左。
	owner, ok1 := tt.Find("五个仓库都统计一遍")
	report, ok2 := tt.Find("Heya")
	if !ok1 || !ok2 || owner.X+owner.W/2 <= report.X+report.W/2 || owner.X < report.X+200 {
		t.Errorf("老板的话没靠右：owner=%+v report=%+v", owner, report)
	}
	if tt.HasText("You") {
		t.Error("靠右的气泡不再标 You")
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-chat.png"))
	}
	mustLabel(t, tt, "任务操作") // close is in its ⋯
	mustLabel(t, tt, "默认")
	draft := "先数完第五个"
	h.a.taskDrafts[7] = &draft
	tt.Frame()
	mustLabel(t, tt, "排队发送")
	mustClick(t, tt, "排队发送")
	api.mu.Lock()
	calls := append([]messageCall(nil), api.sendCalls...)
	api.mu.Unlock()
	if len(calls) != 1 || calls[0].Text != "先数完第五个" || !strings.HasPrefix(calls[0].ID, "task-7:") {
		t.Errorf("给任务发话没送到任务 #7：%+v", calls)
	}
	if *h.a.taskDrafts[7] != "" {
		t.Errorf("发出去的话还留在框里：%q", *h.a.taskDrafts[7])
	}
}

// TestAdviceButtonSendsTheOwnersWords: a done task whose last report
// leaves the owner something to decide has 按建议做 under it, which sends
// 「按你的建议做」 to the task; a report with nothing to decide has none.
func TestAdviceButtonSendsTheOwnersWords(t *testing.T) {
	api := &testAPI{tasks: []heyaapi.Task{{ID: 7, Title: "整理本周提交", Status: "idle", CreatedAt: at(-30), Decide: true, Advice: true}}}
	api.task = heyaapi.TaskDetail{Task: api.tasks[0], Timeline: []heyaapi.TaskTimelineEntry{
		{Kind: "owner", At: at(-5), Text: "统计一遍"},
		{Kind: "report", At: at(-1), Text: "改好了，测试都过。\n\n要你定：本地有四次改动没推，推不推？我建议推。"},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "advice-button.png"))
	}
	if countLabel(tt, "按建议做") != 1 {
		t.Error("按建议做应该只在报告下出现一次")
	}
	mustClick(t, tt, "按建议做")
	h.waitUntil(t, "发出去", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.sendCalls) > 0
	})
	// The page still ends with the report (heya has not answered yet): the
	// button is gone with the click all the same.
	tt.Frame()
	if countLabel(tt, "按建议做") != 0 {
		t.Error("点了以后按钮应该马上消失，不等任务页更新")
	}
	api.mu.Lock()
	calls := append([]messageCall(nil), api.sendCalls...)
	api.mu.Unlock()
	if len(calls) != 1 || calls[0].Text != "按你的建议做" || !strings.HasPrefix(calls[0].ID, "task-7:") {
		t.Errorf("按钮没把「按你的建议做」发给任务 #7：%+v", calls)
	}
	for _, detail := range []heyaapi.TaskDetail{
		{Task: heyaapi.Task{ID: 7, Status: "idle"}, Timeline: []heyaapi.TaskTimelineEntry{{Kind: "report", At: at(-1), Text: "改好了，测试都过。\n\n要你定：推不推？"}}}, // the words alone: only the server reads them
		{Task: heyaapi.Task{ID: 7, Status: "running"}, Timeline: api.task.Timeline},
		{Task: api.tasks[0], Timeline: append(append([]heyaapi.TaskTimelineEntry(nil), api.task.Timeline...), heyaapi.TaskTimelineEntry{Kind: "owner", At: at(0), Text: "先别推"})},
	} {
		if askedToDecide(&detail, 0) {
			t.Errorf("不该有按钮：%+v", detail)
		}
	}
	if askedToDecide(&api.task, 1) {
		t.Error("老板还有话排着时不该有按钮")
	}
}

// TestTaskReportCopiesAfterAConversation: a report's text selects and
// copies even after a conversation, whose messages share one selection, was
// shown with the same Markdown options.
func TestTaskReportCopiesAfterAConversation(t *testing.T) {
	const words = "已经在真实数据上生效，截图发你了。"
	api := &testAPI{tasks: []heyaapi.Task{{ID: 7, Title: "整理本周提交", Status: "running", CreatedAt: at(-30)}}}
	api.task = heyaapi.TaskDetail{Task: api.tasks[0],
		Timeline: []heyaapi.TaskTimelineEntry{{Kind: "review", At: at(-1), Text: words}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.md.ShareSelection = true // as a conversation's message leaves it
	tt := h.main(t)
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	report, ok := tt.Find(words)
	if !ok {
		t.Fatalf("没有回报：%q", tt.Texts())
	}
	tt.SetClipboard("")
	y := report.Y + report.H/2
	tt.Press(report.X+1, y)
	tt.Move(report.X+80, y)
	tt.Release(report.X+80, y)
	tt.Frame()
	tt.Key(ui.Cmd, ui.KeyC)
	tt.Frame()
	if got := tt.Clipboard(); got == "" || !strings.HasPrefix(words, got) {
		t.Fatalf("选中回报复制不到：%q", got)
	}
}

// TestTaskDetailKeepsTheLatestAtTheBottom is a long timeline with an
// approval waiting: the last message,
// then the step and the card, over the box, all in view.
func TestTaskDetailKeepsTheLatestAtTheBottom(t *testing.T) {
	task := heyaapi.Task{ID: 7, Title: "整理本周提交", Status: "running", CreatedAt: at(-60), Dir: "/tmp/report"}
	detail := task
	detail.Step = &heyaapi.TaskStep{Summary: "在数第五个仓库", At: at(-1)}
	var timeline []heyaapi.TaskTimelineEntry
	for i := range 20 {
		timeline = append(timeline,
			heyaapi.TaskTimelineEntry{Kind: "owner", At: at(-50 + 2*i), Text: fmt.Sprintf("第 %d 句话", i)},
			heyaapi.TaskTimelineEntry{Kind: "report", At: at(-49 + 2*i), Text: fmt.Sprintf("第 %d 份回报", i)})
	}
	timeline = append(timeline, heyaapi.TaskTimelineEntry{Kind: "owner", At: at(-2), Text: "最后一句话"})
	item := approvalItem()
	id := int64(7)
	item.Approval.Task = &id
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: detail, Timeline: timeline},
		pending: []heyaapi.PendingItem{item}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	for range 3 {
		tt.Frame()
	}
	last, _ := tt.Find("最后一句话")
	step, _ := tt.Find("还在做 · 最近：在数第五个仓库")
	approve, _ := tt.Find("批准")
	box, _ := tt.Find("默认")
	for name, box := range map[string]ui.Rect{"最后一句话": last, "当前步骤": step, "批准": approve} {
		if box.H == 0 {
			t.Errorf("%s不在可见范围里：%+v", name, box)
		}
	}
	if !(last.Y < step.Y && last.Y < approve.Y && step.Y < box.Y && approve.Y < box.Y) {
		t.Errorf("最新的内容没排在最后一句话之下、输入框之上：话 %v，步骤 %v，Approve %v，框 %v", last.Y, step.Y, approve.Y, box.Y)
	}
	if first, ok := tt.Find("第 0 句话"); ok && first.H > 0 && first.Y > last.Y {
		t.Errorf("时间线没按时间排：%+v", first)
	}
}

// TestChatShowsHeyaReply is the chat window reading the history page: the
// owner's message, heya's answer as Markdown, and the day it happened.
func TestChatShowsHeyaReply(t *testing.T) {
	api := &testAPI{history: heyaapi.HistoryPage{Oldest: 11, Watermark: 13, Events: []heyaapi.Event{
		{ID: 13, Kind: "out", Type: "reply", Text: "**要点**\n\n- 五个仓库都数完了\n- 有 3 个没提交", CreatedAt: at(-1)},
		{ID: 12, Kind: "out", Type: "reply", Text: "收到：整理本周提交", CreatedAt: at(-1)},
		{ID: 11, Kind: "in", Text: "整理本周提交", Outlet: "app", CreatedAt: at(-2)},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	if !tt.HasText("收到：整理本周提交") {
		t.Fatalf("看不到 heya 的回复：%q", tt.Texts())
	}
	if !tt.HasText("五个仓库都数完了") || !tt.HasText("要点") {
		t.Errorf("heya 的 Markdown 没渲出来：%q", tt.Texts())
	}
	if !tt.HasText("今天") {
		t.Errorf("没有日期分隔：%q", tt.Texts())
	}
	if !tt.HasText("整理本周提交") {
		t.Errorf("看不到自己发过的话：%q", tt.Texts())
	}
}

// TestChatSendsAndConfirms is the composer: ⌘↩ sends with a clientId, the
// row says 发送中 until heya echoes the message back.
func TestChatSendsAndConfirms(t *testing.T) {
	api := &testAPI{sendBlock: make(chan struct{})}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	// The blocked request only makes a 发送中 row while it is really slow, so
	// this test keeps the goroutines the app uses for real.
	h.a.dispatch = func(fn func()) { go fn() }
	tt := h.chat(t)
	tt.Type("再说一遍")
	if h.a.chatDraft != "再说一遍" {
		t.Fatalf("打字没进聊天框：%q", h.a.chatDraft)
	}
	tt.Key(ui.Cmd, ui.KeyEnter)
	tt.Key(ui.Cmd, ui.KeyEnter)
	snapshot := h.waitUntil(t, "消息发出去", func(s appstate.Snapshot) bool { return len(s.Outgoing) > 0 })
	if len(snapshot.Outgoing) != 1 || !snapshot.Outgoing[0].Sending {
		t.Fatalf("消息不在发送中：%+v", snapshot.Outgoing)
	}
	tt.Frame()
	if !tt.HasText("发送中") {
		t.Errorf("没显示发送中：%q", tt.Texts())
	}

	close(api.sendBlock)
	h.waitUntil(t, "请求结束", func(s appstate.Snapshot) bool { return len(s.Outgoing) > 0 && !s.Outgoing[0].Sending })
	api.mu.Lock()
	calls := append([]messageCall(nil), api.sendCalls...)
	api.mu.Unlock()
	if len(calls) != 1 || calls[0].Text != "再说一遍" || calls[0].ID == "" {
		t.Fatalf("发送没带 clientId 或文字不对：%+v", calls)
	}

	// heya echoes the same message back with that clientId; the queued row goes
	// away and the event takes its place.
	id := calls[0].ID
	h.a.state.HandleEvent(heyaapi.StreamEvent{Event: heyaapi.Event{
		ID: 14, Kind: "in", Text: "再说一遍", ClientID: id, Outlet: "app", CreatedAt: at(0),
	}})
	h.waitUntil(t, "回显顶掉排队", func(s appstate.Snapshot) bool { return len(s.Outgoing) == 0 })
	tt.Frame()
	if !tt.HasText("再说一遍") {
		t.Errorf("回显之后聊天里没了这句话：%q", tt.Texts())
	}
	if tt.HasText("发送中") {
		t.Errorf("确认之后还写着发送中：%q", tt.Texts())
	}
}

// TestChatMarksACommandAndKeepsCardsQuiet is the two kinds of line that are
// not speech, a command the owner typed and a new session, and a card,
// answered right where it was asked, its buttons shown once.
func TestChatMarksACommandAndKeepsCardsQuiet(t *testing.T) {
	api := &testAPI{
		history: heyaapi.HistoryPage{Oldest: 20, Watermark: 22, Events: []heyaapi.Event{
			{ID: 22, Kind: "in", Text: "/status", Outlet: "app", Handled: "command", CreatedAt: at(-1)},
			{ID: 21, Kind: "out", Type: "approval", Text: "heya 等你批准", CreatedAt: at(-2),
				Approval: &heyaapi.Approval{ID: "approval-1", Tool: "Bash", ExpiresAt: at(30)}},
			{ID: 20, Kind: "session", Text: "新会话", Reason: "new", CreatedAt: at(-3)},
		}},
		pending: []heyaapi.PendingItem{approvalItem()},
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	if !tt.HasText("命令 /status") {
		t.Errorf("命令没写成一行系统字：%q", tt.Texts())
	}
	if !tt.HasText("Heya 重新开始了") {
		t.Errorf("新会话的横线没显示：%q", tt.Texts())
	}
	approve := 0
	for _, text := range tt.Texts() {
		if text == "批准" {
			approve++
		}
	}
	if !tt.HasText("删掉旧的构建产物") || approve != 1 {
		t.Fatalf("审批卡没在聊天里就地显示一次：%q", tt.Texts())
	}
}

// TestChatSaysWhatASettledCardWasAbout: an expired approval says what was not
// done, a task's says its task, a question its question, each on a quiet line
// with its outcome.
func TestChatSaysWhatASettledCardWasAbout(t *testing.T) {
	task := int64(50)
	api := &testAPI{
		history: heyaapi.HistoryPage{Oldest: 30, Watermark: 37, Events: []heyaapi.Event{
			{ID: 37, Kind: "decision", Target: "approval", TargetID: "approval-3", Status: "approved", Text: "✅ 已批准", CreatedAt: at(-1)},
			{ID: 36, Kind: "decision", Target: "question", TargetID: "question-1", Status: "answered", Text: "✅ 已回答：登录", CreatedAt: at(-1)},
			{ID: 35, Kind: "decision", Target: "approval", TargetID: "approval-2", Status: "approved", Text: "✅ 已批准", CreatedAt: at(-2)},
			{ID: 34, Kind: "decision", Target: "approval", TargetID: "approval-1", Status: "expired", Text: "⌛ 过期没批，这条命令没有执行", CreatedAt: at(-3)},
			{ID: 33, Kind: "out", Type: "approval", Text: "任务 #50 请你批准", CreatedAt: at(-4),
				Approval: &heyaapi.Approval{ID: "approval-3", Tool: "Bash", Task: &task}},
			{ID: 32, Kind: "out", Type: "question", Text: "先修哪个？", CreatedAt: at(-5),
				Question: &heyaapi.Question{ID: "question-1", Kind: "ask", Item: heyaapi.QuestionItem{Question: "先修哪个？\n登录还是支付"}}},
			{ID: 31, Kind: "out", Type: "approval", Text: "任务 #50 要删除", CreatedAt: at(-6),
				Approval: &heyaapi.Approval{ID: "approval-2", Tool: "Bash", Task: &task, Summary: "执行：Reshoot four after-shots"}},
			{ID: 30, Kind: "out", Type: "approval", Text: "允许关掉任务 #111 吗？", CreatedAt: at(-7),
				Approval: &heyaapi.Approval{ID: "approval-1", Tool: "Bash", Summary: "关掉任务 #111"}},
		}},
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	for _, want := range []string{"关掉任务 #111 · 过期没批，这条命令没有执行", "先修哪个？ 登录还是支付 · 已回答：登录"} {
		mustLabel(t, tt, want)
	}
	// A task's approvals are read in the task, not copied here.
	if tt.HasText("Reshoot four after-shots") || tt.HasText("#50 的审批") {
		t.Errorf("完整记录里有任务审批的副本：%q", tt.Texts())
	}
	if tt.HasText("Heya 等你批准") || tt.HasText("Heya 有个问题") {
		t.Errorf("处理完的卡片还只写「Heya 等你批准」：%q", tt.Texts())
	}
}

// TestChatShowsTheRound is the footer: what heya is doing now, and the words
// the iOS App uses for the same phases.
func TestChatShowsTheRound(t *testing.T) {
	api := &testAPI{history: heyaapi.HistoryPage{Oldest: 1, Watermark: 1}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)

	show := func(progress appstate.Progress) {
		t.Helper()
		h.a.state.HandleFrame(context.Background(), "progress", mustJSON(t, progress))
		tt.Frame()
	}
	show(appstate.Progress{Phase: "working", StartedAt: at(-3), Step: &heyaapi.TaskStep{Summary: "在数第五个仓库"}})
	if !tt.HasText("还在做") || !tt.HasText("最近：在数第五个仓库") {
		t.Errorf("在跑的一轮没写清：%q", tt.Texts())
	}
	show(appstate.Progress{Phase: "waiting", StartedAt: at(-1), Waiting: &appstate.Waiting{Summary: "等你批准删掉构建产物"}})
	if !tt.HasText("等你批准删掉构建产物") {
		t.Errorf("等你的状态没显示：%q", tt.Texts())
	}
	show(appstate.Progress{Phase: "done", StartedAt: at(-5), EndedAt: at(-2)})
	if !tt.HasText("完成，用时 3 分") {
		t.Errorf("结束的一轮没写用时：%q", tt.Texts())
	}
}

func mustJSON(t *testing.T, value any) json.RawMessage {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

// TestEmptyStatesAreInWords is everything the interface says when there is
// nothing to show.
func TestEmptyStatesAreInWords(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.main(t)
	for _, want := range []string{"新任务", "要事", "没有任务", "任务", "设置"} { // online is the dot on 设置
		if !tt.HasText(want) {
			t.Errorf("界面上没有「%s」：%q", want, tt.Texts())
		}
	}
	chat := h.chat(t)
	if !chat.HasText("还没有消息。在这里和 Heya 聊天。") {
		t.Errorf("空聊天没说话：%q", chat.Texts())
	}
}

// TestProgressWording checks the lines themselves, off the window.
func TestProgressWording(t *testing.T) {
	rounds := []struct {
		name     string
		progress appstate.Progress
		want     string
		relays   int
	}{
		{"在跑", appstate.Progress{Phase: "working", StartedAt: at(-1), Step: &heyaapi.TaskStep{Summary: "读文件"}}, "还在做（已 1 分） · 最近：读文件", 0},
		{"等你", appstate.Progress{Phase: "waiting", StartedAt: at(-1)}, "等你回答（已 1 分）", 0},
		{"被打断", appstate.Progress{Phase: "done", Interrupted: true}, "被新消息打断", 0},
		{"暂停", appstate.Progress{Phase: "paused"}, "暂停了，消息还排着", 0},
		{"没正常结束", appstate.Progress{Phase: "uncertain"}, "这一轮没有正常结束", 0},
		{"转告太多", appstate.Progress{Phase: "working", StartedAt: at(-1), Relays: appstate.Relays{First: []string{"已转告任务 #13：好"}, Total: 8}}, "还在做（已 1 分）", 2},
	}
	for _, round := range rounds {
		line, _, relays, _ := progressText(round.progress, testNow)
		if line != round.want {
			t.Errorf("%s 的一轮写成「%s」，想要「%s」", round.name, line, round.want)
		}
		if len(relays) != round.relays {
			t.Errorf("%s 的一轮转告写了 %d 行，想要 %d", round.name, len(relays), round.relays)
		}
	}
	if line, _, _, _ := progressText(appstate.Progress{}, testNow); line != "" {
		t.Errorf("没有一轮却写成「%s」", line)
	}
}

// TestNotificationTitlesSaysWhatsWaiting is the system notification: enough
// to know which card, never the command itself.
func TestNotificationTitlesSaysWhatsWaiting(t *testing.T) {
	approval := appstate.Card{PendingItem: approvalItem()}
	title, body := notificationText(approval)
	if title != "Heya 等你批准" || body != "删掉旧的构建产物" {
		t.Errorf("审批的通知写成「%s」/「%s」", title, body)
	}
	if strings.Contains(body, "rm -rf") {
		t.Errorf("通知里带了命令：%q", body)
	}

	question := appstate.Card{PendingItem: questionItem(false)}
	if title, body := notificationText(question); title != "Heya 有个问题" || body != "时间" {
		t.Errorf("提问的通知写成「%s」/「%s」", title, body)
	}

	plan := appstate.Card{PendingItem: heyaapi.PendingItem{
		Target: "question", ID: "plan-1", Index: intPtr(0), CreatedAt: at(-1),
		Question: &heyaapi.Question{ID: "plan-1", Kind: "plan", Item: heyaapi.QuestionItem{Question: "## 计划"}},
	}}
	if title, _ := notificationText(plan); title != "Heya 等你确认计划" {
		t.Errorf("计划的通知标题是「%s」", title)
	}
}

func (f *testAPI) Sessions(context.Context) (heyaapi.SessionsResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.sessions, f.sessionsErr
}
func (f *testAPI) SessionImage(_ context.Context, _ string, ref string, n int) ([]byte, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if data, ok := f.images[fmt.Sprintf("%s/%d", ref, n)]; ok {
		return data, nil
	}
	return nil, &heyaapi.Error{Status: 404, Code: "not-found"}
}
func (f *testAPI) SessionMessages(_ context.Context, id, _ string) (heyaapi.SessionMessages, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.messagesErr != nil {
		return heyaapi.SessionMessages{}, f.messagesErr
	}
	if list, ok := f.messages[id]; ok {
		return list, nil
	}
	return heyaapi.SessionMessages{Unavailable: "no-transcript"}, nil
}
func (f *testAPI) MarkSessionSeen(_ context.Context, id string, since int64) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.seenSessions = append(f.seenSessions, fmt.Sprintf("%s:%d", id, since))
	return nil
}

func (f *testAPI) Doctor(ctx context.Context, answer bool) (heyaapi.DoctorReport, error) {
	f.mu.Lock()
	f.doctorCalls = append(f.doctorCalls, answer)
	fn := f.doctor
	f.mu.Unlock()
	if fn != nil {
		return fn(ctx, answer)
	}
	return heyaapi.DoctorReport{At: testNow.UTC().Format("2006-01-02T15:04:05.000Z07:00"), Version: "0.3.25", Checks: []heyaapi.DoctorCheck{
		{ID: "daemon", Status: "ok", Title: "后台在跑", Detail: "连接正常", Data: map[string]any{"version": "0.3.25"}},
	}}, nil
}

func (f *testAPI) Suggest(ctx context.Context, text string, taskId int64) (string, error) {
	f.mu.Lock()
	f.suggestAsked = append(f.suggestAsked, text)
	hold := f.suggestHold
	f.mu.Unlock()
	if hold != nil {
		select {
		case <-hold:
		case <-ctx.Done():
			f.mu.Lock()
			f.suggestCancelled++
			f.mu.Unlock()
			return "", ctx.Err()
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.suggest == nil {
		return "", nil
	}
	return f.suggest(text), nil
}

func (f *testAPI) UploadFile(ctx context.Context, path, name string) (heyaapi.Attachment, error) {
	f.mu.Lock()
	block := f.uploadBlock
	f.mu.Unlock()
	if block != nil {
		select {
		case <-block:
		case <-ctx.Done():
			f.mu.Lock()
			f.cancelled++
			f.mu.Unlock()
			return heyaapi.Attachment{}, ctx.Err()
		}
	}
	return f.uploaded(name, 0)
}
func (f *testAPI) UploadBytes(_ context.Context, name string, data []byte) (heyaapi.Attachment, error) {
	return f.uploaded(name, int64(len(data)))
}
func (f *testAPI) uploaded(name string, size int64) (heyaapi.Attachment, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.uploadDrops > 0 {
		f.uploadDrops--
		return heyaapi.Attachment{}, &heyaapi.TransportError{Err: errors.New("connection refused")}
	}
	if f.uploadErr != nil {
		return heyaapi.Attachment{}, f.uploadErr
	}
	f.uploads = append(f.uploads, name)
	return heyaapi.Attachment{ID: fmt.Sprintf("%032x", len(f.uploads)), Name: name, Size: size, Kind: "file"}, nil
}
func (f *testAPI) DownloadAttachment(_ context.Context, id string) ([]byte, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if data, ok := f.downloads[id]; ok {
		return data, nil
	}
	return nil, errors.New("none")
}

func (f *testAPI) MarkTaskSeen(_ context.Context, id int64, report string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	for i := range f.tasks {
		if f.tasks[i].ID == id && f.tasks[i].LatestReport == report {
			f.tasks[i].Unseen = false
		}
	}
	if f.task.Task.ID == id && f.task.Task.LatestReport == report {
		f.task.Task.Unseen = false
	}
	return nil
}

// TestChatFoldsTaskReplies is heya's reply to task reports and a task's
// approval: one line each in the chat that opens the task, the whole reply in
// the task.
func TestChatFoldsTaskReplies(t *testing.T) {
	task := heyaapi.Task{ID: 70, Title: "仿做网站并部署", Status: "idle", CreatedAt: at(-30)}
	item := approvalItem()
	id := int64(70)
	item.Approval.Task = &id
	api := &testAPI{
		tasks: []heyaapi.Task{task},
		history: heyaapi.HistoryPage{Oldest: 20, Watermark: 22, Events: []heyaapi.Event{
			{ID: 22, Kind: "out", Type: "reply", Text: "**部署好了**，还有两处要你定。\n\n- 域名换不换", Tasks: []int64{70}, CreatedAt: at(-1),
				TaskLines: []heyaapi.TaskLine{{Task: 70, Line: "部署好了，还有两处要你定。"}}},
			{ID: 21, Kind: "out", Type: "approval", Text: "heya 等你批准", CreatedAt: at(-2), Approval: &heyaapi.Approval{ID: "approval-1", Tool: "Bash", ExpiresAt: at(30), Task: &id}},
			{ID: 20, Kind: "out", Type: "reply", Text: "这是聊天里的话", CreatedAt: at(-3)},
		}},
		pending: []heyaapi.PendingItem{item},
		task: heyaapi.TaskDetail{Task: task, Timeline: []heyaapi.TaskTimelineEntry{
			{Kind: "report", At: at(-2), Text: "任务的原文"},
			{Kind: "review", At: at(-1), Text: "**部署好了**，还有两处要你定。"},
		}},
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	if !tt.HasText("这是聊天里的话") {
		t.Fatalf("聊天里的话不见了：%q", tt.Texts())
	}
	if tt.HasText("域名换不换") || tt.HasText("批准") {
		t.Fatalf("任务的回复和审批在聊天里展开了：%q", tt.Texts())
	}
	mustLabel(t, tt, "部署好了，还有两处要你定。")
	// A task's approval is no longer copied into 完整记录: it is
	// answered in the task and in Needs you.
	if tt.HasText("#70 等你批准") {
		t.Fatalf("完整记录里还有任务审批的副本：%q", tt.Texts())
	}
	mustClick(t, tt, "部署好了，还有两处要你定。")
	if h.a.sel != taskSel(70) {
		t.Fatal("点了没打开任务")
	}
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	main := h.main(t)
	if !main.HasText("部署好了") || !main.HasText("Heya 对回报的看法") {
		t.Errorf("任务里没有 heya 的回复：%q", main.Texts())
	}
}

// TestChatKeepsOneLinePerTask: heya's replies about one task are one line in
// the chat, at the newest, and a new one moves it down; a line about several
// tasks keeps those with no later reply and opens the first of them
//.
func TestChatKeepsOneLinePerTask(t *testing.T) {
	api := &testAPI{
		tasks: []heyaapi.Task{
			{ID: 50, Title: "直播打印", Status: "running", CreatedAt: at(-60)},
			{ID: 98, Title: "测 DSH", Status: "idle", CreatedAt: at(-60)},
			{ID: 102, Title: "后台在跑不显示 Done", Status: "idle", CreatedAt: at(-60)},
		},
		history: heyaapi.HistoryPage{Oldest: 30, Watermark: 35, Events: []heyaapi.Event{
			{ID: 35, Kind: "out", Type: "reply", Text: "又改好了。", Tasks: []int64{50}, CreatedAt: at(-1)},
			{ID: 34, Kind: "in", Outlet: "app", Via: "app", Text: "看看效果", CreatedAt: at(-2)},
			{ID: 33, Kind: "out", Type: "reply", Text: "改好了。", Tasks: []int64{50}, CreatedAt: at(-3)},
			{ID: 32, Kind: "out", Type: "reply", Text: "收尾了。", Tasks: []int64{102}, CreatedAt: at(-4)},
			{ID: 31, Kind: "out", Type: "reply", Text: "三个任务一起回报。", Tasks: []int64{50, 102, 98}, CreatedAt: at(-5)},
			{ID: 30, Kind: "out", Type: "reply", Text: "开工了。", Tasks: []int64{50}, CreatedAt: at(-6)},
		}},
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	lines := func() []string {
		var lines []string
		for _, row := range h.a.chatRows(h.a.state.Snapshot()) {
			switch row.kind {
			case chatTasks:
				for _, line := range row.items {
					lines = append(lines, fmt.Sprintf("%s → #%d", line.label, line.tasks[0]))
				}
			case chatOwner:
				lines = append(lines, row.event.Text)
			}
		}
		return lines
	}
	want := []string{"#98 测 DSH · 有新回报 → #98", "#102 后台在跑不显示 Done · 有新回报 → #102", "看看效果", "#50 直播打印 · 有新回报 → #50"}
	if got := lines(); !reflect.DeepEqual(got, want) {
		t.Fatalf("聊天里的任务行：%q", got)
	}
	h.a.state.HandleEvent(heyaapi.StreamEvent{Event: heyaapi.Event{ID: 36, Kind: "out", Type: "reply", Text: "又收尾了。", Tasks: []int64{102}, CreatedAt: at(0)}})
	want = []string{"#98 测 DSH · 有新回报 → #98", "看看效果", "#50 直播打印 · 有新回报 → #50", "#102 后台在跑不显示 Done · 有新回报 → #102"}
	if got := lines(); !reflect.DeepEqual(got, want) {
		t.Fatalf("新回报没把任务那一行挪下来：%q", got)
	}
	tt := h.chat(t)
	mustLabel(t, tt, "测 DSH · 有新回报")
	if tt.HasText("#50、#102、#98 有新回报") {
		t.Errorf("几个任务一起的那一行没去掉后来又回报的任务：%q", tt.Texts())
	}
}

func (f *testAPI) CheckAPIVersion(context.Context) error { return nil }
