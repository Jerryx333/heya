package appstate

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// fakeAPI records calls and answers them from fields the test sets.
type fakeAPI struct {
	mu sync.Mutex

	pending    []heyaapi.PendingItem
	pendingErr error
	pendingGet int

	history     []heyaapi.HistoryPage
	historyErr  error
	historyFrom []int64

	sendErr   error
	sendCalls []sendCall
	sendBlock chan struct{}

	modelSwitchErr error // a model switch's failure (工作单 228)

	approve      heyaapi.CardResult
	approveErr   error
	approveCalls []string
	rejectCalls  []rejectCall

	answer      heyaapi.CardResult
	answerErr   error
	answerCalls []heyaapi.QuestionAnswer

	tasks     []heyaapi.Task
	taskLists int

	task        heyaapi.TaskDetail
	taskErr     error
	taskSeenErr error
	taskGets    []int64

	taskTerminal     heyaapi.TaskTerminal
	taskTerminalGets []int64

	taskSendErr   error
	taskSendCalls []sendCall
	stopCalls     []int64
	closeCalls    []int64

	createResponse heyaapi.CreateTaskResponse
	createErr      error
	createCalls    []heyaapi.CreateTaskRequest

	seats heyaapi.SeatsResponse
	dirs  []string
	// The seats page: the status it reads, the switches it asked for
	// ("codex off", "dispatch off 2h", "dispatch on") and their error.
	seatStatus heyaapi.SeatStatusResponse
	switches   []string
	switchErr  error

	meStatus  string
	meLocked  string // heya locked without its account
	meErr     error
	meCalls   int
	pairReply heyaapi.PairResponse
	pairErr   error

	review     fakeReview
	research   fakeResearch
	toolkit    fakeToolkit
	outputs    fakeOutputs
	highlights fakeHighlights
}

type sendCall struct {
	ID   string
	Text string
}

type rejectCall struct {
	ID     string
	Reason string
}

func (f *fakeAPI) Pair(context.Context, string, string) (heyaapi.PairResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.pairReply, f.pairErr
}

func (f *fakeAPI) Me(context.Context) (heyaapi.MeResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.meCalls++
	status := f.meStatus
	if status == "" {
		status = "pending"
	}
	return heyaapi.MeResponse{DeviceID: "device", Name: "mac-a", Fingerprint: "3F2A-9C10-77B4-0E21-A5D3", Status: status, Locked: f.meLocked}, f.meErr
}

func (f *fakeAPI) Pending(context.Context) (heyaapi.PendingList, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.pendingGet++
	return heyaapi.PendingList{Items: append([]heyaapi.PendingItem(nil), f.pending...)}, f.pendingErr
}

func (f *fakeAPI) History(_ context.Context, before int64, _ int) (heyaapi.HistoryPage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.historyFrom = append(f.historyFrom, before)
	if f.historyErr != nil {
		return heyaapi.HistoryPage{}, f.historyErr
	}
	for _, page := range f.history {
		if before == 0 {
			return page, nil
		}
		if len(page.Events) > 0 && page.Events[0].ID < before {
			return page, nil
		}
	}
	return heyaapi.HistoryPage{}, nil
}

func (f *fakeAPI) SendHandoff(_ context.Context, id, text string, _ int64, _ string) (heyaapi.SendResponse, error) {
	return heyaapi.SendResponse{RequestID: "app:" + id}, nil
}

func (f *fakeAPI) SendMessage(_ context.Context, id, text string, attachments ...string) (heyaapi.SendResponse, error) {
	f.mu.Lock()
	block := f.sendBlock
	f.sendCalls = append(f.sendCalls, sendCall{ID: id, Text: text})
	err := f.sendErr
	f.mu.Unlock()
	if block != nil {
		<-block
	}
	return heyaapi.SendResponse{RequestID: "app:" + id}, err
}

func (f *fakeAPI) Approve(_ context.Context, id string) (heyaapi.CardResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.approveCalls = append(f.approveCalls, id)
	return f.approve, f.approveErr
}

func (f *fakeAPI) Reject(_ context.Context, id, reason string) (heyaapi.CardResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.rejectCalls = append(f.rejectCalls, rejectCall{ID: id, Reason: reason})
	return f.approve, f.approveErr
}

func (f *fakeAPI) AnswerQuestion(_ context.Context, _ string, answer heyaapi.QuestionAnswer) (heyaapi.CardResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.answerCalls = append(f.answerCalls, answer)
	return f.answer, f.answerErr
}

func (f *fakeAPI) Tasks(context.Context) (heyaapi.TaskList, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.taskLists++
	return heyaapi.TaskList{Tasks: append([]heyaapi.Task(nil), f.tasks...)}, nil
}

func (f *fakeAPI) Task(_ context.Context, id int64) (heyaapi.TaskDetail, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.taskGets = append(f.taskGets, id)
	return f.task, f.taskErr
}

func (f *fakeAPI) TaskTerminal(_ context.Context, id int64) (heyaapi.TaskTerminal, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.taskTerminalGets = append(f.taskTerminalGets, id)
	return f.taskTerminal, nil
}

func (f *fakeAPI) TaskFrom(ctx context.Context, id, _ int64) (heyaapi.TaskDetail, error) {
	return f.Task(ctx, id)
}

func (f *fakeAPI) Search(context.Context, string) (heyaapi.AppSearch, error) {
	return heyaapi.AppSearch{}, errors.New("no search here")
}

func (f *fakeAPI) UploadFile(context.Context, string, string) (heyaapi.Attachment, error) {
	return heyaapi.Attachment{}, errors.New("no uploads here")
}
func (f *fakeAPI) UploadBytes(context.Context, string, []byte) (heyaapi.Attachment, error) {
	return heyaapi.Attachment{}, errors.New("no uploads here")
}
func (f *fakeAPI) DownloadAttachment(context.Context, string) ([]byte, error) {
	return nil, errors.New("none")
}
func (f *fakeAPI) SendTaskMessage(_ context.Context, _ int64, id, text, _, _, _ string, _ ...string) (heyaapi.TaskMutation, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.taskSendCalls = append(f.taskSendCalls, sendCall{ID: id, Text: text})
	return heyaapi.TaskMutation{RequestID: "app:" + id}, f.taskSendErr
}

func (f *fakeAPI) StopTask(_ context.Context, id int64) (heyaapi.TaskMutation, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.stopCalls = append(f.stopCalls, id)
	return heyaapi.TaskMutation{Status: "stopped"}, nil
}

func (f *fakeAPI) TaskAction(context.Context, int64, string) (heyaapi.TaskMutation, error) {
	return heyaapi.TaskMutation{Status: "idle"}, nil
}

func (f *fakeAPI) SwitchTaskSeat(context.Context, int64, string, string, string, bool) (heyaapi.TaskSeatSwitched, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.modelSwitchErr != nil {
		return heyaapi.TaskSeatSwitched{}, f.modelSwitchErr
	}
	return heyaapi.TaskSeatSwitched{Changed: true}, nil
}

func (f *fakeAPI) SwitchTaskSelection(_ context.Context, _ int64, selection heyaapi.Selection, _ bool) (heyaapi.TaskSelectionSwitched, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.modelSwitchErr != nil {
		return heyaapi.TaskSelectionSwitched{}, f.modelSwitchErr
	}
	return heyaapi.TaskSelectionSwitched{Selection: selection, Changed: true}, nil
}

func (f *fakeAPI) Withdraw(context.Context, int64) (heyaapi.Withdrawn, error) {
	return heyaapi.Withdrawn{}, heyaapi.ErrAlreadySent
}

func (f *fakeAPI) SendNow(context.Context, int64) error { return nil }

func (f *fakeAPI) CloseTask(_ context.Context, id int64) (heyaapi.TaskMutation, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.closeCalls = append(f.closeCalls, id)
	return heyaapi.TaskMutation{Status: "closed"}, nil
}

func (f *fakeAPI) CreateTask(_ context.Context, request heyaapi.CreateTaskRequest) (heyaapi.CreateTaskResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.createCalls = append(f.createCalls, request)
	return f.createResponse, f.createErr
}

func (f *fakeAPI) Seats(context.Context) (heyaapi.SeatsResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.seats, nil
}

func (f *fakeAPI) SeatStatus(context.Context) (heyaapi.SeatStatusResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	status := f.seatStatus
	status.Seats = append([]heyaapi.SeatStatus(nil), status.Seats...)
	return status, nil
}

func (f *fakeAPI) SetSeatRoles(context.Context, heyaapi.SeatRoles) error { return nil }
func (f *fakeAPI) SetSeatModel(_ context.Context, name, model, effort string) (heyaapi.SeatModelResponse, error) {
	return heyaapi.SeatModelResponse{Name: name, Model: model, Effort: effort}, nil
}

func (f *fakeAPI) SetDispatch(_ context.Context, off bool, span string) (heyaapi.DispatchState, error) {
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

func (f *fakeAPI) TaskDirs(context.Context) (heyaapi.TaskDirsResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return heyaapi.TaskDirsResponse{Dirs: f.dirs}, nil
}

func (f *fakeAPI) Events(ctx context.Context, _ heyaapi.EventHandlers) error {
	<-ctx.Done()
	return ctx.Err()
}

// newTestState is a state with stored credentials that answers with api.
func newTestState(t *testing.T, api API) *State {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	store := heyaapi.NewMemoryStore()
	key, err := heyaapi.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	der, err := heyaapi.MarshalPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Save(heyaapi.Credentials{URL: "http://127.0.0.1:8790", DeviceID: "device", PrivateKey: der}); err != nil {
		t.Fatal(err)
	}
	state := New(Deps{
		Store:        store,
		NewClient:    func(string, *heyaapi.Signer) (API, error) { return api, nil },
		PollInterval: time.Hour,
	})
	state.Start(ctx)
	return state
}

func TestPendingFrameReloadsTheList(t *testing.T) {
	api := &fakeAPI{pending: []heyaapi.PendingItem{{
		Target: "approval", ID: "0123456789abcdef0123456789abcdef", CreatedAt: 1000, EventID: 7,
		Approval: &heyaapi.Approval{ID: "0123456789abcdef0123456789abcdef", Tool: "Bash", Summary: "运行测试"},
	}}}
	state := newTestState(t, api)
	state.HandleFrame(context.Background(), "pending", json.RawMessage(`{"count":1}`))
	state.frames.work.Wait()

	snapshot := state.Snapshot()
	if len(snapshot.Pending) != 1 {
		t.Fatalf("pending %d, want 1", len(snapshot.Pending))
	}
	if snapshot.PendingCount != 1 {
		t.Errorf("count %d, want 1", snapshot.PendingCount)
	}
	if api.pendingGet != 1 {
		t.Errorf("pending fetched %d times, want 1", api.pendingGet)
	}
	if snapshot.Pending[0].Approval == nil || snapshot.Pending[0].Approval.Summary != "运行测试" {
		t.Errorf("card %+v", snapshot.Pending[0])
	}
}

func TestTasksFrameReplacesTheList(t *testing.T) {
	state := newTestState(t, &fakeAPI{})
	state.HandleFrame(context.Background(), "tasks",
		json.RawMessage(`{"tasks":[{"id":3,"title":"演示任务","status":"running","createdAt":1000,"dir":"heya","kind":"claude"}]}`))
	snapshot := state.Snapshot()
	if len(snapshot.Tasks) != 1 || snapshot.Tasks[0].Title != "演示任务" || snapshot.Tasks[0].Status != "running" {
		t.Fatalf("tasks %+v", snapshot.Tasks)
	}
	state.HandleFrame(context.Background(), "tasks", json.RawMessage(`{"tasks":[]}`))
	if len(state.Snapshot().Tasks) != 0 {
		t.Errorf("tasks did not replace: %+v", state.Snapshot().Tasks)
	}
}

func TestProgressAndSessionFrames(t *testing.T) {
	state := newTestState(t, &fakeAPI{})
	state.HandleFrame(context.Background(), "progress", json.RawMessage(
		`{"phase":"working","startedAt":1000,"step":{"summary":"运行 npm test","at":2000}}`))
	snapshot := state.Snapshot()
	if snapshot.Progress.Phase != "working" || snapshot.Progress.Step == nil || snapshot.Progress.Step.Summary != "运行 npm test" {
		t.Fatalf("progress %+v", snapshot.Progress)
	}
	state.HandleFrame(context.Background(), "session", json.RawMessage(`{"state":"rotating","reason":"context"}`))
	if !state.Snapshot().Session.Rotating || state.Snapshot().Session.Reason != "context" {
		t.Errorf("session %+v", state.Snapshot().Session)
	}
	state.HandleFrame(context.Background(), "session", json.RawMessage(`{"state":"ready"}`))
	if state.Snapshot().Session.Rotating {
		t.Errorf("session still rotating")
	}
}

func TestResetDropsEventsAndReadsHistory(t *testing.T) {
	api := &fakeAPI{history: []heyaapi.HistoryPage{{
		Events:    []heyaapi.Event{{ID: 4, Kind: "out", Text: "新的"}},
		Oldest:    4,
		Watermark: 4,
	}}}
	state := newTestState(t, api)
	state.HandleEvent(heyaapi.StreamEvent{ID: 9, Event: heyaapi.Event{ID: 9, Kind: "out", Text: "旧的"}})
	if len(state.Snapshot().Events) != 1 {
		t.Fatalf("events %+v", state.Snapshot().Events)
	}
	state.HandleReset(context.Background())
	events := state.Snapshot().Events
	if len(events) != 1 || events[0].Text != "新的" {
		t.Fatalf("events after reset %+v", events)
	}
}

func TestDecisionEventUpdatesTheCard(t *testing.T) {
	api := &fakeAPI{pending: []heyaapi.PendingItem{{
		Target: "approval", ID: "0123456789abcdef0123456789abcdef", EventID: 7,
		Approval: &heyaapi.Approval{ID: "0123456789abcdef0123456789abcdef", Tool: "Bash"},
	}}}
	state := newTestState(t, api)
	state.RefreshPending(context.Background())
	state.HandleEvent(heyaapi.StreamEvent{ID: 12, Event: heyaapi.Event{
		ID: 12, Kind: "decision", Target: "approval", TargetID: "0123456789abcdef0123456789abcdef",
		Status: "approved", Text: "✅ 已批准",
	}})
	card := state.Snapshot().Pending[0]
	if card.Open() || card.Status != "approved" || card.StatusText != "✅ 已批准" {
		t.Fatalf("card %+v", card)
	}
}

func TestAnswerConflictUpdatesTheCard(t *testing.T) {
	id := "0123456789abcdef0123456789abcdef"
	api := &fakeAPI{
		pending: []heyaapi.PendingItem{{
			Target: "approval", ID: id, EventID: 7,
			Approval: &heyaapi.Approval{ID: id, Tool: "Bash"},
		}},
		approve: heyaapi.CardResult{Status: "approved", Text: "✅ 已批准", Conflict: true},
	}
	state := newTestState(t, api)
	state.RefreshPending(context.Background())
	if err := state.Approve(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	snapshot := state.Snapshot()
	if len(snapshot.Pending) != 1 {
		t.Fatalf("pending %d, want the decided card kept", len(snapshot.Pending))
	}
	card := snapshot.Pending[0]
	if card.Open() || card.Status != "approved" || card.StatusText != "✅ 已批准" || card.Submitting {
		t.Fatalf("card %+v", card)
	}
}

func TestSendShowsSendingAndRetriesWithTheSameClientID(t *testing.T) {
	release := make(chan struct{})
	api := &fakeAPI{sendErr: errors.New("offline"), sendBlock: release}
	state := newTestState(t, api)

	done := make(chan struct{})
	go func() {
		_, _ = state.Send(context.Background(), "你好")
		close(done)
	}()
	// Wait until the request is in flight.
	for {
		snapshot := state.Snapshot()
		if len(snapshot.Outgoing) == 1 && snapshot.Outgoing[0].Sending {
			break
		}
		time.Sleep(time.Millisecond)
	}
	close(release)
	<-done

	snapshot := state.Snapshot()
	if len(snapshot.Outgoing) != 1 || !snapshot.Outgoing[0].Failed || snapshot.Outgoing[0].Sending {
		t.Fatalf("outgoing %+v", snapshot.Outgoing)
	}
	clientID := snapshot.Outgoing[0].ClientID
	if len(api.sendCalls) != 1 || api.sendCalls[0].ID != clientID {
		t.Fatalf("send calls %+v", api.sendCalls)
	}

	api.mu.Lock()
	api.sendErr = nil
	api.sendBlock = nil
	api.mu.Unlock()
	state.Retry(context.Background(), clientID)
	if len(api.sendCalls) != 2 || api.sendCalls[1].ID != clientID {
		t.Fatalf("retry calls %+v, want the same clientId", api.sendCalls)
	}
	snapshot = state.Snapshot()
	if snapshot.Outgoing[0].Failed || snapshot.Outgoing[0].Sending {
		t.Fatalf("outgoing after retry %+v", snapshot.Outgoing)
	}
	// The stream's echo removes the local row.
	state.HandleEvent(heyaapi.StreamEvent{ID: 20, Event: heyaapi.Event{
		ID: 20, Kind: "in", Via: "app", ClientID: clientID, Text: "你好",
	}})
	if len(state.Snapshot().Outgoing) != 0 {
		t.Fatalf("outgoing kept after the echo: %+v", state.Snapshot().Outgoing)
	}
}

func TestPairShowsTheFingerprintWhileWaiting(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	api := &fakeAPI{
		pairReply: heyaapi.PairResponse{DeviceID: "device", Fingerprint: "3F2A-9C10-77B4-0E21-A5D3", Status: "pending"},
	}
	store := heyaapi.NewMemoryStore()
	state := New(Deps{
		Store:        store,
		NewClient:    func(string, *heyaapi.Signer) (API, error) { return api, nil },
		PollInterval: time.Hour,
	})
	pairing := heyaapi.PairingPrefix + heyaapi.PairingVersion + ":" + pairingPayload(t)
	if err := state.Pair(ctx, pairing, "mac-a"); err != nil {
		t.Fatal(err)
	}
	snapshot := state.Snapshot()
	if snapshot.Connection != WaitingForOwner {
		t.Errorf("connection %v, want waiting", snapshot.Connection)
	}
	if snapshot.Fingerprint != "3F2A-9C10-77B4-0E21-A5D3" {
		t.Errorf("fingerprint %q", snapshot.Fingerprint)
	}
	credentials, err := store.Load()
	if err != nil || credentials.DeviceID != "device" || credentials.URL != "http://127.0.0.1:8790" {
		t.Fatalf("credentials %v, %v", credentials, err)
	}
}

// pairingPayload builds a valid pairing string payload that expires in an
// hour; it carries no key or token.
func pairingPayload(t *testing.T) string {
	t.Helper()
	raw := []byte(`{"url":"http://127.0.0.1:8790","code":"abcdefghijklmnopqrstuvwx","exp":` +
		jsonNumber(time.Now().Add(time.Hour).UnixMilli()) + `}`)
	return base64.RawURLEncoding.EncodeToString(raw)
}

func jsonNumber(value int64) string {
	bytes, _ := json.Marshal(value)
	return string(bytes)
}

func TestAttachmentErrorDescriptions(t *testing.T) {
	for _, test := range []struct {
		status     int
		code, want string
	}{
		{409, "attachment", "图片已过期或不可用，请重试"},
		{413, "too-large", "图片太大，请缩小后再试"},
		{415, "image-type", "不支持这种图片格式，请换一张"},
		{429, "attachment-limit", "待发送图片已达上限，请稍后再试"},
	} {
		if got := describe(&heyaapi.Error{Status: test.status, Code: test.code}); got != test.want {
			t.Errorf("status %d: %q", test.status, got)
		}
	}
}

func (f *fakeAPI) Sessions(context.Context) (heyaapi.SessionsResponse, error) {
	return heyaapi.SessionsResponse{}, nil
}
func (f *fakeAPI) MarkSessionSeen(context.Context, string, int64) error   { return nil }
func (f *fakeAPI) Suggest(context.Context, string, int64) (string, error) { return "", nil }
func (f *fakeAPI) SessionImage(context.Context, string, string, int) ([]byte, error) {
	return nil, heyaapi.ErrBadRequest
}
func (f *fakeAPI) SessionMessages(context.Context, string, string) (heyaapi.SessionMessages, error) {
	return heyaapi.SessionMessages{Unavailable: "no-transcript"}, nil
}
func (f *fakeAPI) MarkTaskSeen(_ context.Context, id int64, report string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.taskSeenErr != nil {
		return f.taskSeenErr
	}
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

func TestPromptSecretIsShown(t *testing.T) {
	failure := &heyaapi.Error{Status: 400, Code: "prompt-secret", Found: "API_KEY（ghp_…，38 字符）"}
	want := "主导这个任务的是免费座位，说明里有密钥，没有发出：API_KEY（ghp_…，38 字符）。删掉后再发，或改用私密座位"
	if got := describeTaskCreate(failure); got != want {
		t.Errorf("create %q", got)
	}
	if got := describe(failure); got != want {
		t.Errorf("message %q", got)
	}
	if got := describe(&heyaapi.Error{Status: 400, Code: "prompt-secret"}); got != "主导这个任务的是免费座位，说明里有密钥，没有发出。删掉后再发，或改用私密座位" {
		t.Errorf("no hint %q", got)
	}
}

//: the alerts frame replaces the bars; an empty one takes them down.
func TestAlertsFrame(t *testing.T) {
	state := newTestState(t, &fakeAPI{})
	state.HandleFrame(context.Background(), "alerts", json.RawMessage(
		`{"alerts":[{"key":"claude-auth","level":"error","title":"Claude 登录失效","fix":"运行 claude setup-token","since":1000}]}`))
	alerts := state.Snapshot().Alerts
	if len(alerts) != 1 || alerts[0].Key != "claude-auth" || alerts[0].Level != "error" || alerts[0].Fix != "运行 claude setup-token" || alerts[0].Since != 1000 {
		t.Fatalf("alerts %+v", alerts)
	}
	state.HandleFrame(context.Background(), "alerts", json.RawMessage(`{"alerts":[]}`))
	if len(state.Snapshot().Alerts) != 0 {
		t.Errorf("alerts stayed: %+v", state.Snapshot().Alerts)
	}
	state.HandleFrame(context.Background(), "alerts", json.RawMessage(`not json`))
	if len(state.Snapshot().Alerts) != 0 {
		t.Errorf("a bad frame changed the alerts")
	}
}

//: a friend's recommended order and the roles with a new suggestion come
// with the seats, and again after an order is saved.
func TestSeatSuggestions(t *testing.T) {
	recommended := heyaapi.SeatRoles{Write: []string{"main", "gpt"}, Review: []string{"gpt"}, Draft: []string{"main-small"}}
	api := &fakeAPI{seats: heyaapi.SeatsResponse{Roles: heyaapi.SeatRoles{Write: []string{"main"}}, SeatPlan: heyaapi.SeatPlan{Recommended: &recommended, Suggested: []string{"write"}}}}
	state := newTestState(t, api)
	state.RefreshSeats(context.Background())
	snapshot := state.Snapshot()
	if p := snapshot.SeatPlan; p.Recommended == nil || p.Recommended.Write[1] != "gpt" || len(p.Suggested) != 1 || p.Suggested[0] != "write" {
		t.Fatalf("suggestions %+v", snapshot.SeatPlan)
	}
	api.mu.Lock()
	api.seats.SeatPlan.Suggested = nil
	api.mu.Unlock()
	api.mu.Lock()
	api.seats.Roles = recommended
	api.mu.Unlock()
	state.RefreshSeats(context.Background())
	eventually(t, "suggestion taken", func() bool {
		s := state.Snapshot()
		return len(s.SeatPlan.Suggested) == 0 && len(s.SeatRoles.Write) == 2
	})
}

func (f *fakeAPI) CheckAPIVersion(context.Context) error { return nil }
