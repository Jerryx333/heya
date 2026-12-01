package appstate

import (
	"context"
	"errors"
	"fmt"
	"os"
	"heya/apps/desktop/locales"
	"slices"
	"strings"
	"unicode/utf8"

	"heya/apps/desktop/internal/heyaapi"
)

// maxMessage is the contract's limit for a message, in Unicode code points.
const maxMessage = 10000

// maxAnswer is the contract's limit for a typed answer.
const maxAnswer = 2000

// maxReason is the contract's limit for a rejection's reason.
const maxReason = 500

// historyPage is how many events one GET /api/history asks for.
const historyPage = 50

// EnsureHistory reads the newest page once.
func (s *State) EnsureHistory(ctx context.Context) {
	s.mu.Lock()
	loaded := s.historyLoaded
	s.mu.Unlock()
	if loaded {
		return
	}
	s.LoadLatest(ctx)
}

// LoadLatest reads the newest page and replaces the chat's events.
func (s *State) LoadLatest(ctx context.Context) {
	api := s.currentAPI()
	if api == nil {
		return
	}
	page, err := api.History(ctx, 0, historyPage)
	if err != nil {
		if ctx.Err() != nil {
			return
		}
		s.mu.Lock()
		s.historyError = s.loadErrorLocked("history", s.historyError, err)
		s.mu.Unlock()
		s.changed()
		return
	}
	events := make([]heyaapi.Event, 0, len(page.Events))
	for i := len(page.Events) - 1; i >= 0; i-- {
		events = append(events, page.Events[i])
	}
	s.mu.Lock()
	s.events = events
	s.oldest = page.Oldest
	s.watermark = page.Watermark
	s.hasOlder = len(events) > 0 && events[0].ID > page.Oldest
	s.historyLoaded = true
	s.historyError = ""
	s.mu.Unlock()
	s.changed()
}

// LoadOlder reads the page before the oldest event kept.
func (s *State) LoadOlder(ctx context.Context) {
	api := s.currentAPI()
	if api == nil {
		return
	}
	s.mu.Lock()
	if !s.hasOlder || len(s.events) == 0 {
		s.mu.Unlock()
		return
	}
	before := s.events[0].ID
	s.mu.Unlock()
	page, err := api.History(ctx, before, historyPage)
	if err != nil {
		if ctx.Err() != nil {
			return
		}
		s.mu.Lock()
		s.historyError = s.loadErrorLocked("history", s.historyError, err)
		s.mu.Unlock()
		s.changed()
		return
	}
	older := make([]heyaapi.Event, 0, len(page.Events))
	for i := len(page.Events) - 1; i >= 0; i-- {
		if page.Events[i].ID >= before {
			continue
		}
		older = append(older, page.Events[i])
	}
	s.mu.Lock()
	s.events = append(older, s.events...)
	s.oldest = page.Oldest
	s.hasOlder = len(older) > 0 && s.events[0].ID > page.Oldest
	s.historyError = ""
	s.mu.Unlock()
	s.changed()
}

// Send posts one message with a fresh clientId. The message stays in
// Snapshot.Outgoing as "发送中" until the stream echoes it; on failure it
// stays for a retry with the same clientId.
func (s *State) Send(ctx context.Context, text string, attachments ...string) (string, error) {
	if err := s.CheckMessage(text, attachments); err != nil {
		return "", err
	}
	api := s.currentAPI()
	if api == nil {
		return "", errors.New(locales.ActionNotConnected())
	}
	clientID, err := heyaapi.NewClientID()
	if err != nil {
		return "", err
	}
	s.addOutgoing(Outgoing{ClientID: clientID, Text: text, Attachments: attachments, At: s.nowMillis(), Sending: true, Held: s.rotating()})
	s.deliver(ctx, api, clientID, text, attachments)
	return clientID, nil
}

// Handoff sends heya the command a task's report hands to it, by the
// report's Ref; heya runs it without asking again. It shows in the main chat
// once the stream echoes it.
func (s *State) Handoff(ctx context.Context, taskID int64, ref, command string) error {
	api := s.currentAPI()
	if api == nil {
		return errors.New(locales.ActionNotConnected())
	}
	clientID, err := heyaapi.NewClientID()
	if err != nil {
		return err
	}
	_, err = api.SendHandoff(ctx, clientID, command, taskID, ref)
	return err
}

// Retry sends a message that failed again, with the clientId it had, so
// that heya takes it at most once.
func (s *State) Retry(ctx context.Context, clientID string) {
	api := s.currentAPI()
	if api == nil {
		return
	}
	s.mu.Lock()
	var text string
	var attachments []string
	found := false
	for _, message := range s.outgoing {
		if message.ClientID == clientID {
			text, attachments, found = message.Text, message.Attachments, true
			break
		}
	}
	if found {
		s.outgoing = replaceOutgoing(s.outgoing, clientID, func(message *Outgoing) {
			message.Sending = true
			message.Failed = false
			message.Error = ""
		})
	}
	s.mu.Unlock()
	if !found {
		return
	}
	s.changed()
	s.deliver(ctx, api, clientID, text, attachments)
}

func (s *State) deliver(ctx context.Context, api API, clientID, text string, attachments []string) {
	_, err := api.SendMessage(ctx, clientID, text, attachments...)
	s.mu.Lock()
	if err != nil {
		s.outgoing = replaceOutgoing(s.outgoing, clientID, func(message *Outgoing) {
			message.Sending = false
			message.Failed = true
			message.Error = keepError("describe", err)
		})
	} else {
		s.outgoing = replaceOutgoing(s.outgoing, clientID, func(message *Outgoing) {
			message.Sending = false
			message.Failed = false
			message.Error = ""
		})
	}
	s.mu.Unlock()
	s.changed()
}

// Discard removes a message that failed, when the owner gives it up.
func (s *State) Discard(clientID string) {
	s.mu.Lock()
	kept := make([]Outgoing, 0, len(s.outgoing))
	for _, message := range s.outgoing {
		if message.ClientID != clientID {
			kept = append(kept, message)
		}
	}
	s.outgoing = kept
	s.mu.Unlock()
	s.changed()
}

func (s *State) addOutgoing(message Outgoing) {
	s.mu.Lock()
	s.outgoing = append(append([]Outgoing(nil), s.outgoing...), message)
	s.mu.Unlock()
	s.changed()
}

func (s *State) dropOutgoingLocked(clientID string) {
	kept := make([]Outgoing, 0, len(s.outgoing))
	for _, message := range s.outgoing {
		if message.ClientID != clientID {
			kept = append(kept, message)
		}
	}
	s.outgoing = kept
}

func replaceOutgoing(messages []Outgoing, clientID string, change func(*Outgoing)) []Outgoing {
	next := make([]Outgoing, len(messages))
	copy(next, messages)
	for i := range next {
		if next[i].ClientID == clientID {
			change(&next[i])
		}
	}
	return next
}

// OpenTask loads one task's detail into the right column.
func (s *State) OpenTask(ctx context.Context, id int64) {
	s.mu.Lock()
	if s.taskFromID != id {
		s.taskFromID, s.taskFrom = 0, 0
	}
	s.taskID = id
	delete(s.taskRung, id) // opened: its next turn into Needs you rings again (chime.go)
	s.task, s.taskRead = s.kept.get(id), 0
	s.taskLoading = true
	s.taskError = ""
	s.mu.Unlock()
	s.changed()
	s.RefreshTask(ctx, id)
}

// PeekTask reads one task's record without opening it in the right column: a
// subtask's, shown on its parent's page.
func (s *State) PeekTask(ctx context.Context, id int64) (heyaapi.TaskDetail, error) {
	api := s.currentAPI()
	if api == nil {
		return heyaapi.TaskDetail{}, errors.New("not connected")
	}
	return api.Task(ctx, id)
}

// CloseTaskView leaves the detail, back to the list.
func (s *State) CloseTaskView() {
	s.mu.Lock()
	s.taskID = 0
	s.task, s.taskRead = nil, 0
	s.taskLoading = false
	s.taskError = ""
	s.mu.Unlock()
	s.changed()
}

// RefreshTask reads GET /api/tasks/<id> for the open task.
func (s *State) RefreshTask(ctx context.Context, id int64) { _ = s.readTask(ctx, id) }

// readTask is RefreshTask, with why the task was not read. Reads are numbered:
// one asked while the task ran and answered after a later one does not put
// Running back over idle, which hid 「按建议做」.
func (s *State) readTask(ctx context.Context, id int64) error {
	api := s.currentAPI()
	if api == nil {
		return nil
	}
	s.mu.Lock()
	from := int64(0)
	if s.taskFromID == id {
		from = s.taskFrom
	}
	asked := s.taskSends // sends heya took before this page was asked for
	s.taskReads++
	read := s.taskReads
	s.mu.Unlock()
	var detail heyaapi.TaskDetail
	var err error
	if from > 0 {
		detail, err = api.TaskFrom(ctx, id, from)
	} else {
		detail, err = api.Task(ctx, id)
	}
	if err != nil {
		if ctx.Err() != nil {
			return nil
		}
		s.mu.Lock()
		if s.taskID == id && read > s.taskRead {
			s.taskRead, s.taskLoading = read, false
			s.taskError = s.loadErrorLocked("task", s.taskError, err)
		}
		s.mu.Unlock()
		s.changed()
		return err
	}
	s.mu.Lock()
	if s.taskID == id && read > s.taskRead {
		s.task, s.taskRead = &detail, read
		s.taskLoading = false
		s.taskError = ""
	}
	// Kept only from the connection still in use, and not over a later read's (codex 评审).
	if from == 0 && s.api == api {
		s.kept.keep(&detail, read)
	}
	// Words heya took before this page was asked for are on it now.
	s.taskMessages = slices.DeleteFunc(s.taskMessages, func(m taskMessage) bool {
		return m.taskID == id && m.sent && m.sentSeq <= asked
	})
	open := s.taskID == id
	s.mu.Unlock()
	s.changed()
	if open && detail.Task.Unseen && detail.Task.LatestReport != "" {
		if err := api.MarkTaskSeen(ctx, id, detail.Task.LatestReport); err != nil {
			s.mu.Lock()
			if s.taskID == id {
				s.taskError = locales.Message("actionMarkReadFailed", keepError("describe", err))
			}
			s.mu.Unlock()
			s.changed()
			return nil
		}
		// Fetch the authoritative marker: another report may have arrived while marking.
		s.RefreshTasks(ctx)
	}
	return nil
}

// CreateTask starts a task and refreshes the list.
func (s *State) CreateTask(ctx context.Context, request heyaapi.CreateTaskRequest) (int64, error) {
	api := s.currentAPI()
	if api == nil {
		return 0, errors.New(locales.ActionNotConnected())
	}
	request.Title = strings.TrimSpace(request.Title)
	request.Prompt = strings.TrimSpace(request.Prompt)
	if request.Prompt == "" && len(request.Attachments) == 0 {
		return 0, errors.New(locales.ActionPromptEmpty())
	}
	picked := request.Cwd
	request.Cwd = homeRelative(request.Cwd)
	response, err := api.CreateTask(ctx, request)
	if err != nil {
		var failure *heyaapi.Error
		if picked != request.Cwd && errors.As(err, &failure) && failure.Status == 400 && failure.Code == "cwd" {
			return 0, errors.New(locales.ActionFolderLocal(request.Cwd))
		}
		return 0, fmt.Errorf("%s", describeTaskCreate(err))
	}
	s.RefreshTasks(ctx)
	s.RefreshTaskDirs(ctx)
	return response.ID, nil
}

// homeRelative writes a folder under this Mac's home as ~/…, so heya on another
// Mac (another user name) finds the same folder under its own home.
func homeRelative(path string) string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return path
	}
	if rest, ok := strings.CutPrefix(path, home+"/"); ok && rest != "" {
		return "~/" + rest
	}
	return path
}

// InterruptTask is a task's ■: the turn stops and the task stays open.
// WarmTask asks the daemon to wake a task asleep as the owner starts writing to
// it, so the words go in at once on Send. Quiet: nothing to
// show if it fails, the send wakes the task anyway.
func (s *State) WarmTask(ctx context.Context, id int64) error {
	api := s.currentAPI()
	if api == nil {
		return errors.New(locales.ActionNotConnected())
	}
	_, err := api.TaskAction(ctx, id, "warm")
	return err
}

func (s *State) InterruptTask(ctx context.Context, id int64) error {
	return s.taskAction(ctx, id, "interrupt")
}

// SwitchTaskSeat moves an open task to another seat, model or tier (//): the turn under way finishes on the old one, the next runs on the new.
// An empty model keeps the one the server picks (the task's on its seat, else the seat's).
// meteredOK: the owner confirmed a seat billed by use, for this task only.
func (s *State) SwitchTaskSeat(ctx context.Context, id int64, seat, effort, model string, meteredOK bool) error {
	api := s.currentAPI()
	if api == nil {
		return errors.New(locales.ActionNotConnected())
	}
	_, err := api.SwitchTaskSeat(ctx, id, seat, effort, model, meteredOK)
	s.mu.Lock()
	s.taskError = ""
	if err != nil {
		s.taskError = switchError(err, meteredOK)
	}
	s.mu.Unlock()
	s.changed()
	if err == nil {
		s.RefreshTask(ctx, id)
		s.RefreshTasks(ctx)
	}
	return err
}

// switchError is what a failed model switch says under the box. A heya from before  knows no meteredOk and
// answers the whole switch 400 invalid (工作单 228): said as an old version to update, only when this switch sent
// it; any other invalid keeps the words it had.
func switchError(err error, meteredOK bool) string {
	var failure *heyaapi.Error
	if meteredOK && errors.As(err, &failure) && failure.Status == 400 && failure.Code == "invalid" {
		return locales.Message("taskMeteredOldBackend")
	}
	return locales.Message("actionSwitchFailed", keepError("describe", err))
}

// SwitchTaskSelection changes the model of a task another computer runs exactly, on New task's
// own table; the choice is sent to that computer. A failure says why under the box, as a seat switch does.
// meteredOK: the owner confirmed a model that computer runs only billed by use, for this task only.
func (s *State) SwitchTaskSelection(ctx context.Context, id int64, selection heyaapi.Selection, meteredOK bool) error {
	api := s.currentAPI()
	if api == nil {
		return errors.New(locales.ActionNotConnected())
	}
	_, err := api.SwitchTaskSelection(ctx, id, selection, meteredOK)
	s.mu.Lock()
	s.taskError = ""
	if err != nil {
		s.taskError = switchError(err, meteredOK)
	}
	s.mu.Unlock()
	s.changed()
	if err == nil {
		s.RefreshTask(ctx, id)
		s.RefreshTasks(ctx)
	}
	return err
}

// Withdraw takes a queued message back; its text and images come back for
// the box. A message that already went in is an error saying so.
func (s *State) Withdraw(ctx context.Context, id int64) (heyaapi.Withdrawn, error) {
	api := s.currentAPI()
	if api == nil {
		return heyaapi.Withdrawn{}, errors.New(locales.ActionNotConnected())
	}
	result, err := api.Withdraw(ctx, id)
	return result, queueError(err)
}

// SendNow sends the queue in now, interrupting a turn at work.
// Suggest is the grey text that may follow the draft; "" before heya is reached.
func (s *State) Suggest(ctx context.Context, text string, taskId int64) (string, error) {
	api := s.currentAPI()
	if api == nil {
		return "", nil
	}
	return api.Suggest(ctx, text, taskId)
}

func (s *State) SendNow(ctx context.Context, id int64) error {
	api := s.currentAPI()
	if api == nil {
		return errors.New(locales.ActionNotConnected())
	}
	return queueError(api.SendNow(ctx, id))
}

// CloseTask closes a task, after the owner confirmed it.
func (s *State) CloseTask(ctx context.Context, id int64) error {
	return s.taskAction(ctx, id, "close")
}

// ActOnTask refreshes the page that offered the action even when it targets a descendant.
func (s *State) ActOnTask(ctx context.Context, page, target int64, endpoint, words string) (err error) {
	if endpoint == "messages" {
		var clientID string
		clientID, err = s.BeginTaskReply(target, words, "", "", "action")
		if err == nil {
			err = s.DeliverTaskMessage(ctx, clientID)
			if err != nil {
				s.DiscardTaskMessage(clientID)
			}
		}
		s.mu.Lock()
		s.taskError = ""
		if err != nil {
			s.taskError = keepError("describe", err)
		}
		s.mu.Unlock()
		s.changed()
	} else {
		err = s.taskAction(ctx, target, endpoint)
	}
	if err == nil && (page != target || endpoint == "messages") {
		s.RefreshTask(ctx, page)
	}
	return err
}

func (s *State) taskAction(ctx context.Context, id int64, action string) error {
	api := s.currentAPI()
	if api == nil {
		return errors.New(locales.ActionNotConnected())
	}
	var result heyaapi.TaskMutation
	var err error
	switch action {
	case "stop":
		result, err = api.StopTask(ctx, id)
	case "interrupt", "go":
		result, err = api.TaskAction(ctx, id, action)
	case "close":
		result, err = api.CloseTask(ctx, id)
	default:
		return heyaapi.ErrBadRequest
	}
	if err != nil {
		s.mu.Lock()
		s.taskError = keepError("describe", err)
		s.mu.Unlock()
		s.changed()
		return err
	}
	s.mu.Lock()
	s.taskError = ""
	if result.Conflict {
		s.taskError = locales.Message("actionStateChanged", taskStatusMessage(result.Status))
	}
	s.mu.Unlock()
	s.changed()
	s.RefreshTask(ctx, id)
	s.RefreshTasks(ctx)
	return nil
}

// describe turns an error into one Chinese line for the interface. It never
// includes a response body, a key or a pairing code.
func describe(err error) string {
	var version *heyaapi.Error
	if errors.As(err, &version) && version.Status == 426 && version.Code == "backend-too-old" {
		return locales.AgentsOldBackend()
	}
	if errors.As(err, &version) && version.Status == 426 && version.Code == "api-incompatible" {
		return locales.AgentsOldApp()
	}
	if err == nil {
		return ""
	}
	var failure *heyaapi.Error
	if errors.As(err, &failure) {
		switch {
		case failure.Status == 401:
			return locales.ActionSignatureRefused()
		case failure.Status == 403 && failure.Code == "revoked":
			return locales.ActionDeviceRevoked()
		case failure.Status == 403 && failure.Code == "pending":
			return locales.ActionAwaitingTerminal()
		case failure.Status == 404:
			return locales.ActionGone()
		case failure.Status == 400 && failure.Code == "prompt-secret":
			return secretRefused(failure.Found)
		case failure.Status == 409 && failure.Code == "reply":
			return locales.ActionReplyGone()
		case failure.Status == 409 && failure.Code == "task-safeguarded":
			if failure.SafeguardCyber {
				return locales.ActionTaskSafeguardedCyber()
			}
			return locales.ActionTaskSafeguarded()
		case failure.Status == 409 && failure.Code == "attachment":
			return locales.ActionImageExpired()
		case failure.Status == 413:
			return locales.ActionImageTooLarge()
		case failure.Status == 415:
			return locales.ActionImageUnsupported()
		case failure.Status == 429 && failure.Code == "attachment-limit":
			return locales.ActionImageLimit()
		case failure.Status == 409:
			return locales.ActionHandledElsewhere()
		case failure.Status == 410:
			return locales.ActionPairingUsed()
		case failure.Status == 429:
			return locales.ActionRateLimited()
		case failure.Status == 503 && failure.Code == "starting":
			return locales.ActionStarting()
		case failure.Status == 503:
			return locales.ActionBusy()
		}
		// A code this version has no words for still says which check refused it (2026-11-20:
		// seat-disabled showed as a bare 「没接住（400）」 and took an offline replay to find).
		if failure.Code != "" {
			return locales.ActionRequestRefused(failure.Status, failure.Code)
		}
		return locales.ActionRequestFailed(failure.Status)
	}
	var transport *heyaapi.TransportError
	if errors.As(err, &transport) {
		return locales.ActionUnreachable()
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return locales.ActionUnreachable()
	}
	return locales.ActionUnexpected()
}

// secretRefused is a task a free seat leads refusing a secret in the owner's words.
func secretRefused(found string) string {
	if found != "" {
		return locales.ActionSecretFound(found)
	}
	return locales.ActionSecretRefused()
}

// describePairing is describe for the pairing page, where the error is about
// the code rather than a card.
func describePairing(err error) string {
	switch {
	case errors.Is(err, heyaapi.ErrPairingExpired):
		return locales.ActionPairingExpired()
	case errors.Is(err, heyaapi.ErrPairingMalformed):
		return locales.ActionPairingInvalid()
	case errors.Is(err, heyaapi.ErrPairingVersion):
		return locales.ActionPairingVersion()
	case errors.Is(err, heyaapi.ErrPairingAddress):
		return locales.ActionPairingAddress()
	}
	var failure *heyaapi.Error
	if errors.As(err, &failure) && failure.Status == 403 && failure.Code == "local-only" {
		return locales.Message("actionPairingLocalOnly")
	}
	if errors.As(err, &failure) && failure.Status == 410 {
		return locales.ActionConnectionExpired()
	}
	if errors.As(err, &failure) && failure.Status == 429 {
		return locales.ActionPairingRateLimited()
	}
	var transport *heyaapi.TransportError
	if errors.As(err, &transport) {
		return locales.ActionConnectLater()
	}
	return locales.ActionPairingFailed()
}

// TaskStatusLabel is the one word the interface shows for a task state.
func TaskStatusLabel(status string) string {
	switch status {
	case "running":
		return locales.ActionStatusRunning()
	case "idle":
		return locales.ActionStatusIdle()
	case "closing":
		return locales.ActionStatusClosing()
	case "stopping":
		return locales.ActionStatusStopping()
	case "closed":
		return locales.ActionStatusClosed()
	case "stopped":
		return locales.ActionStatusStopped()
	default:
		return locales.ActionStatusUnknown()
	}
}

// UploadFile sends a local file now, so that Send only carries its ID; the
// error is a sentence for the attachment strip.
func (s *State) UploadFile(ctx context.Context, path, name string) (heyaapi.Attachment, error) {
	api := s.currentAPI()
	if api == nil {
		return heyaapi.Attachment{}, errors.New(locales.ActionNotConnected())
	}
	a, err := api.UploadFile(ctx, path, name)
	if err != nil {
		return a, uploadError{describeUpload(err), err}
	}
	return a, nil
}

// UploadBytes is UploadFile for data held in memory (a pasted screenshot).
func (s *State) UploadBytes(ctx context.Context, name string, data []byte) (heyaapi.Attachment, error) {
	api := s.currentAPI()
	if api == nil {
		return heyaapi.Attachment{}, errors.New(locales.ActionNotConnected())
	}
	a, err := api.UploadBytes(ctx, name, data)
	if err != nil {
		return a, uploadError{describeUpload(err), err}
	}
	return a, nil
}

// SessionImage fetches an image the owner pasted into a session.
func (s *State) SessionImage(ctx context.Context, id, ref string, n int) ([]byte, error) {
	api := s.currentAPI()
	if api == nil {
		return nil, errors.New(locales.ActionNotConnected())
	}
	return api.SessionImage(ctx, id, ref, n)
}

// DownloadAttachment fetches an image back, for a withdrawn message's thumbnail.
func (s *State) DownloadAttachment(ctx context.Context, id string) ([]byte, error) {
	api := s.currentAPI()
	if api == nil {
		return nil, errors.New(locales.ActionNotConnected())
	}
	return api.DownloadAttachment(ctx, id)
}

// CheckMessage is why a main-chat message cannot be sent, before anything
// goes out: the box keeps the words when it fails.
func (s *State) CheckMessage(text string, attachments []string) error {
	if (strings.TrimSpace(text) == "" && len(attachments) == 0) || utf8.RuneCountInString(text) > maxMessage {
		return errors.New(locales.ActionMessageInvalid())
	}
	if s.currentAPI() == nil {
		return errors.New(locales.ActionNotConnected())
	}
	return nil
}

// uploadError is the sentence for the strip, keeping its cause so that the
// strip can tell a dropped connection, worth trying again by itself, from a
// refusal.
type uploadError struct {
	text string
	err  error
}

func (e uploadError) Error() string { return e.text }
func (e uploadError) Unwrap() error { return e.err }

// Unreachable is whether an upload failed only because heya could not be
// reached, as while it restarts.
func Unreachable(err error) bool {
	var transport *heyaapi.TransportError
	var failure *heyaapi.Error
	return errors.As(err, &transport) || errors.As(err, &failure) && failure.Status == 503
}

func describeUpload(err error) string {
	var failure *heyaapi.Error
	switch {
	case errors.Is(err, heyaapi.ErrBadRequest):
		return locales.ActionFileUnreadable()
	case errors.As(err, &failure) && failure.Status == 507:
		return locales.ActionDiskFull()
	case errors.As(err, &failure) && failure.Status == 429:
		return locales.ActionUnusedAttachments()
	}
	return describe(err)
}
