package palapi

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const (
	defaultStartingRetries = 3
	defaultBusyRetries     = 3
	defaultMaxRetryWait    = 60 * time.Second
	// maxResponseBytes bounds a reply so a broken server cannot exhaust memory.
	// History pages and task details are well below it.
	maxResponseBytes = 16 << 20
	busyBackoff      = 250 * time.Millisecond
)

var (
	// ErrBadRequest is a request this client refuses to build.
	ErrBadRequest = errors.New("palapi: invalid request")
	// ErrBadResponse is a reply that is not what the contract promises.
	ErrBadResponse = errors.New("palapi: malformed response")
	// ErrInvalidBaseURL is a daemon address that is not an http(s) origin.
	ErrInvalidBaseURL = errors.New("palapi: base URL must be an http(s) origin")
)

// Error is an HTTP error reply: the status, the body's error code, and the
// Retry-After the server sent. It never carries a response body, a pairing
// code, a key or an Access secret.
type Error struct {
	Status     int
	Code       string
	RetryAfter time.Duration
	// Found is a refused secret's kind and hint (prompt-secret), never its value.
	Found string
	// SafeguardCyber identifies a cybersecurity refusal in a task conflict.
	SafeguardCyber bool
}

// Error describes the failure without its body.
func (e *Error) Error() string {
	if e.Code != "" {
		return fmt.Sprintf("palapi: server returned %d %s", e.Status, e.Code)
	}
	return fmt.Sprintf("palapi: server returned %d", e.Status)
}

// TransportError is a request that got no HTTP answer: offline, refused,
// timed out, or the context ended.
type TransportError struct {
	Err error
}

// Error describes the transport failure.
func (e *TransportError) Error() string { return "palapi: request failed: " + e.Err.Error() }

// Unwrap exposes the underlying error.
func (e *TransportError) Unwrap() error { return e.Err }

// Client calls the daemon. Every attempt is signed afresh, because the server
// rejects a nonce it has seen.
type Client struct {
	BaseURL string
	Signer  *Signer
	// HTTP answers normal requests; StreamHTTP keeps SSE open with no timeout.
	// UploadHTTP sends a file with no total timeout, however large: the server
	// drops a body idle for 30 s, and the reply must come within a minute.
	// SlowHTTP waits five minutes, for a request that may deploy a site.
	HTTP       *http.Client
	StreamHTTP *http.Client
	UploadHTTP *http.Client
	SlowHTTP   *http.Client
	// Sleep waits between retries; tests replace it. nil uses a timer that the
	// context can cancel.
	Sleep func(context.Context, time.Duration) error
	// StartingRetries is how many 503 starting replies to wait out.
	StartingRetries int
	// BusyRetries is how many 503 busy replies a write with a clientId retries.
	BusyRetries int
	// MaxRetryWait caps one Retry-After wait.
	MaxRetryWait time.Duration
	// Log, when set, hears of every attempt: its method, path, status (0
	// when none came), time and transport error. It must be quick.
	Log func(method, path string, status int, took time.Duration, err error)
}

// NewClient builds a client for the daemon at baseURL, an http(s) origin
// without a path. signer holds the device key; its DeviceID is empty until
// pairing.
func NewClient(baseURL string, signer *Signer) (*Client, error) {
	origin, err := pairingOrigin(baseURL)
	if err != nil {
		return nil, ErrInvalidBaseURL
	}
	if signer == nil || signer.Key == nil {
		return nil, ErrInvalidKey
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	upload := transport.Clone()
	upload.ResponseHeaderTimeout = time.Minute
	// A redirect would carry the signature and the Access token elsewhere.
	noRedirect := func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &Client{
		BaseURL:    origin,
		Signer:     signer,
		HTTP:       &http.Client{Transport: transport, CheckRedirect: noRedirect, Timeout: 30 * time.Second},
		StreamHTTP: &http.Client{Transport: transport, CheckRedirect: noRedirect},
		UploadHTTP: &http.Client{Transport: upload, CheckRedirect: noRedirect},
		SlowHTTP:   &http.Client{Transport: transport, CheckRedirect: noRedirect, Timeout: 5 * time.Minute},
	}, nil
}

// SetDeviceID starts sending X-Pal-Device, after pairing.
func (c *Client) SetDeviceID(id string) { c.Signer.DeviceID = id }

type performOptions struct {
	accept      string
	contentType string
	stream      *streamBody // instead of body: opened afresh for every attempt
	okStatus    map[int]bool
	retryBusy   bool
	// header is sent as well (it is not signed); received, when set, gets
	// the accepted answer's headers.
	header   map[string]string
	received *http.Header
	// slow goes by SlowHTTP: the reply may take minutes.
	slow bool
}

func (c *Client) startingRetries() int {
	if c.StartingRetries > 0 {
		return c.StartingRetries
	}
	return defaultStartingRetries
}

func (c *Client) busyRetries() int {
	if c.BusyRetries > 0 {
		return c.BusyRetries
	}
	return defaultBusyRetries
}

func (c *Client) maxRetryWait() time.Duration {
	if c.MaxRetryWait > 0 {
		return c.MaxRetryWait
	}
	return defaultMaxRetryWait
}

func (c *Client) sleep(ctx context.Context, wait time.Duration) error {
	if wait <= 0 {
		return nil
	}
	if c.Sleep != nil {
		return c.Sleep(ctx, wait)
	}
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

// perform sends the request until it gets an answer the caller accepts, or a
// 503 starting / 503 busy it is allowed to wait out. Each try is signed again.
func (c *Client) perform(ctx context.Context, method, path string, body []byte, options performOptions) (int, []byte, error) {
	return c.performAs(ctx, c.Signer, method, path, body, options)
}

func (c *Client) performAs(ctx context.Context, signer *Signer, method, path string, body []byte, options performOptions) (int, []byte, error) {
	starting, busy := 0, 0
	for {
		status, data, header, err := c.attempt(ctx, signer, method, path, body, options)
		if err != nil {
			return 0, nil, err
		}
		if status == http.StatusOK || options.okStatus[status] {
			if options.received != nil {
				*options.received = header
			}
			return status, data, nil
		}
		failure := responseError(status, data, header)
		if failure.Code == "starting" && starting < c.startingRetries() {
			starting++
			wait := failure.RetryAfter
			if wait <= 0 {
				wait = time.Second
			}
			if limit := c.maxRetryWait(); wait > limit {
				wait = limit
			}
			if err := c.sleep(ctx, wait); err != nil {
				return 0, nil, err
			}
			continue
		}
		if status == http.StatusServiceUnavailable && failure.Code == "busy" && options.retryBusy && busy < c.busyRetries() {
			wait := busyBackoff << busy
			busy++
			if err := c.sleep(ctx, wait); err != nil {
				return 0, nil, err
			}
			continue
		}
		return 0, nil, failure
	}
}

func (c *Client) attempt(ctx context.Context, signer *Signer, method, path string, body []byte, options performOptions) (int, []byte, http.Header, error) {
	var request *http.Request
	var err error
	if options.stream != nil {
		request, err = c.newStreamRequest(ctx, signer, method, path, options.stream)
	} else {
		request, err = c.newRequest(ctx, signer, method, path, body, options.accept)
	}
	if err != nil {
		return 0, nil, nil, err
	}
	if options.contentType != "" {
		request.Header.Set("Content-Type", options.contentType)
	}
	for name, value := range options.header {
		request.Header.Set(name, value)
	}
	client := c.HTTP
	if options.stream != nil && c.UploadHTTP != nil {
		client = c.UploadHTTP
	} else if options.slow && c.SlowHTTP != nil {
		client = c.SlowHTTP
	}
	started := time.Now()
	response, err := client.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			err = ctx.Err()
		} else {
			err = &TransportError{Err: err}
		}
		c.logAttempt(method, path, 0, started, err)
		return 0, nil, nil, err
	}
	defer response.Body.Close()
	defer func() { c.logAttempt(method, path, response.StatusCode, started, nil) }()
	data, err := io.ReadAll(io.LimitReader(response.Body, maxResponseBytes+1))
	if err != nil {
		if ctx.Err() != nil {
			return 0, nil, nil, ctx.Err()
		}
		return 0, nil, nil, &TransportError{Err: err}
	}
	if len(data) > maxResponseBytes {
		return 0, nil, nil, fmt.Errorf("%w: response too large", ErrBadResponse)
	}
	return response.StatusCode, data, response.Header, nil
}

func (c *Client) logAttempt(method, path string, status int, started time.Time, err error) {
	if c.Log != nil {
		c.Log(method, path, status, time.Since(started), err)
	}
}

func (c *Client) newRequest(ctx context.Context, signer *Signer, method, path string, body []byte, accept string) (*http.Request, error) {
	if !strings.HasPrefix(path, "/") {
		return nil, fmt.Errorf("%w: path must start with /", ErrBadRequest)
	}
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	request, err := http.NewRequestWithContext(ctx, method, c.BaseURL+path, reader)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadRequest, err)
	}
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	setUnsignedHeaders(request, accept)
	headers, err := signer.Headers(method, path, body)
	if err != nil {
		return nil, err
	}
	for name, values := range headers {
		for _, value := range values {
			request.Header.Add(name, value)
		}
	}
	return request, nil
}

func responseError(status int, body []byte, header http.Header) *Error {
	failure := &Error{Status: status}
	var parsed struct {
		Error string `json:"error"`
		Found string `json:"found"`
	}
	if json.Unmarshal(body, &parsed) == nil {
		failure.Code = parsed.Error
		if failure.Code == "prompt-secret" {
			failure.Found = foundHint(parsed.Found)
		}
	}
	if header != nil {
		if text := strings.TrimSpace(header.Get("Retry-After")); text != "" {
			if seconds, err := strconv.ParseFloat(text, 64); err == nil && seconds >= 0 {
				failure.RetryAfter = time.Duration(seconds * float64(time.Second))
			}
		}
	}
	return failure
}

// foundHint keeps a hint to one short printable line.
func foundHint(text string) string {
	text = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, strings.TrimSpace(text))
	if runes := []rune(text); len(runes) > 200 {
		text = string(runes[:200]) + "…"
	}
	return text
}

func decode(data []byte, out any) error {
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("%w: %v", ErrBadResponse, err)
	}
	return nil
}

// NewClientID makes a lower-case UUID v4 for a message or task message. The
// same ID must be sent again when a write is retried.
func NewClientID() (string, error) {
	bytes := make([]byte, 16)
	if _, err := io.ReadFull(rand.Reader, bytes); err != nil {
		return "", fmt.Errorf("palapi: make client id: %w", err)
	}
	bytes[6] = (bytes[6] & 0x0f) | 0x40
	bytes[8] = (bytes[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", bytes[0:4], bytes[4:6], bytes[6:8], bytes[8:10], bytes[10:16]), nil
}

func validClientID(id string) bool {
	if len(id) != 36 {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		if i == 8 || i == 13 || i == 18 || i == 23 {
			if c != '-' {
				return false
			}
			continue
		}
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return id[14] == '4' && strings.ContainsRune("89ab", rune(id[19]))
}

func validCardID(id string) bool {
	if len(id) != 32 {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}

// Pair consumes a pairing code with the new key. It never sends X-Pal-Device,
// even when the client has already paired before.
func (c *Client) Pair(ctx context.Context, code, name string) (PairResponse, error) {
	publicKey, err := PublicKeyBase64(&c.Signer.Key.PublicKey)
	if err != nil {
		return PairResponse{}, err
	}
	body, err := json.Marshal(struct {
		Code      string `json:"code"`
		Name      string `json:"name"`
		PublicKey string `json:"publicKey"`
	}{Code: code, Name: name, PublicKey: publicKey})
	if err != nil {
		return PairResponse{}, fmt.Errorf("%w: %v", ErrBadRequest, err)
	}
	signer := *c.Signer
	signer.DeviceID = ""
	_, data, err := c.performAs(ctx, &signer, http.MethodPost, "/api/pair", body, performOptions{})
	if err != nil {
		return PairResponse{}, err
	}
	var response PairResponse
	if err := decode(data, &response); err != nil {
		return PairResponse{}, err
	}
	if response.DeviceID == "" || response.Fingerprint == "" {
		return PairResponse{}, fmt.Errorf("%w: pair reply has no device", ErrBadResponse)
	}
	return response, nil
}

// Me asks about this device. A pending device may only call this.
func (c *Client) Me(ctx context.Context) (MeResponse, error) {
	_, data, err := c.perform(ctx, http.MethodGet, "/api/me", nil, performOptions{})
	if err != nil {
		return MeResponse{}, err
	}
	var response MeResponse
	if err := decode(data, &response); err != nil {
		return MeResponse{}, err
	}
	return response, nil
}

// History reads a page of events, newest first. before 0 starts at the newest
// page; limit 0 uses the server's default of 50.
func (c *Client) History(ctx context.Context, before int64, limit int) (HistoryPage, error) {
	if before < 0 || limit < 0 || limit > 100 {
		return HistoryPage{}, fmt.Errorf("%w: history before or limit out of range", ErrBadRequest)
	}
	query := url.Values{}
	if before > 0 {
		query.Set("before", strconv.FormatInt(before, 10))
	}
	if limit > 0 {
		query.Set("limit", strconv.Itoa(limit))
	}
	path := "/api/history"
	if encoded := query.Encode(); encoded != "" {
		path += "?" + encoded
	}
	_, data, err := c.perform(ctx, http.MethodGet, path, nil, performOptions{})
	if err != nil {
		return HistoryPage{}, err
	}
	var page HistoryPage
	if err := decode(data, &page); err != nil {
		return HistoryPage{}, err
	}
	return page, nil
}

// SendMessage posts one message. A 503 busy reply is retried with the same
// clientId, so the daemon takes it at most once.
func (c *Client) SendMessage(ctx context.Context, clientID, text string, attachments ...string) (SendResponse, error) {
	if !validClientID(clientID) {
		return SendResponse{}, fmt.Errorf("%w: clientId must be a lower-case UUID v4", ErrBadRequest)
	}
	if !validAttachments(attachments) {
		return SendResponse{}, fmt.Errorf("%w: invalid attachments", ErrBadRequest)
	}
	body, err := json.Marshal(struct {
		ClientID    string   `json:"clientId"`
		Text        string   `json:"text"`
		Attachments []string `json:"attachments,omitempty"`
	}{ClientID: clientID, Text: text, Attachments: attachments})
	if err != nil {
		return SendResponse{}, fmt.Errorf("%w: %v", ErrBadRequest, err)
	}
	_, data, err := c.perform(ctx, http.MethodPost, "/api/messages", body, performOptions{retryBusy: true})
	if err != nil {
		return SendResponse{}, err
	}
	var response SendResponse
	if err := decode(data, &response); err != nil {
		return SendResponse{}, err
	}
	if response.RequestID == "" {
		return SendResponse{}, fmt.Errorf("%w: message reply has no requestId", ErrBadResponse)
	}
	return response, nil
}

// SendHandoff sends pal the command a task's report hands to it: the
// daemon reads the command from that report, and the click is the owner's
// approval of it. text is only what the box would say.
func (c *Client) SendHandoff(ctx context.Context, clientID, text string, taskID int64, ref string) (SendResponse, error) {
	if !validClientID(clientID) {
		return SendResponse{}, fmt.Errorf("%w: clientId must be a lower-case UUID v4", ErrBadRequest)
	}
	type handoff struct {
		Task int64  `json:"task"`
		Ref  string `json:"ref"`
	}
	body, err := json.Marshal(struct {
		ClientID string  `json:"clientId"`
		Text     string  `json:"text"`
		Handoff  handoff `json:"handoff"`
	}{ClientID: clientID, Text: text, Handoff: handoff{taskID, ref}})
	if err != nil {
		return SendResponse{}, fmt.Errorf("%w: %v", ErrBadRequest, err)
	}
	_, data, err := c.perform(ctx, http.MethodPost, "/api/messages", body, performOptions{retryBusy: true})
	if err != nil {
		return SendResponse{}, err
	}
	var response SendResponse
	if err := decode(data, &response); err != nil {
		return SendResponse{}, err
	}
	if response.RequestID == "" {
		return SendResponse{}, fmt.Errorf("%w: message reply has no requestId", ErrBadResponse)
	}
	return response, nil
}

// Pending lists the approvals and unanswered questions still waiting.
func (c *Client) Pending(ctx context.Context) (PendingList, error) {
	_, data, err := c.perform(ctx, http.MethodGet, "/api/pending", nil, performOptions{})
	if err != nil {
		return PendingList{}, err
	}
	var list PendingList
	if err := decode(data, &list); err != nil {
		return PendingList{}, err
	}
	return list, nil
}

// Approve approves an approval card.
func (c *Client) Approve(ctx context.Context, id string) (CardResult, error) {
	return c.answerApproval(ctx, id, ApprovalAnswer{Decision: "approve"})
}

// Reject rejects an approval card, with an optional reason.
func (c *Client) Reject(ctx context.Context, id, reason string) (CardResult, error) {
	return c.answerApproval(ctx, id, ApprovalAnswer{Decision: "reject", Reason: reason})
}

func (c *Client) answerApproval(ctx context.Context, id string, answer ApprovalAnswer) (CardResult, error) {
	return c.answerCard(ctx, "approval", "/api/approvals/", id, answer)
}

// AnswerQuestion answers one sub-question of a question card.
func (c *Client) AnswerQuestion(ctx context.Context, id string, answer QuestionAnswer) (CardResult, error) {
	return c.answerCard(ctx, "question", "/api/questions/", id, answer)
}

// answerCard posts answer to the card id under route; kind names the card in
// errors. A 409 is the card already answered, as cardConflict reads it.
func (c *Client) answerCard(ctx context.Context, kind, route, id string, answer any) (CardResult, error) {
	if !validCardID(id) {
		return CardResult{}, fmt.Errorf("%w: %s id must be 32 lower-case hex digits", ErrBadRequest, kind)
	}
	body, err := json.Marshal(answer)
	if err != nil {
		return CardResult{}, fmt.Errorf("%w: %v", ErrBadRequest, err)
	}
	status, data, err := c.perform(ctx, http.MethodPost, route+id, body, performOptions{okStatus: map[int]bool{http.StatusConflict: true}})
	if err != nil {
		return CardResult{}, err
	}
	if status == http.StatusConflict {
		return cardConflict(data)
	}
	var response struct {
		Status string `json:"status"`
	}
	if err := decode(data, &response); err != nil {
		return CardResult{}, err
	}
	if response.Status == "" {
		return CardResult{}, fmt.Errorf("%w: %s reply has no status", ErrBadResponse, kind)
	}
	return CardResult{Status: response.Status}, nil
}

// Status returns the status screen's data. Its shape is router.statusData(),
// which the contract does not spell out, so it is kept as it came.
func (c *Client) Status(ctx context.Context) (json.RawMessage, error) {
	_, data, err := c.perform(ctx, http.MethodGet, "/api/status", nil, performOptions{})
	if err != nil {
		return nil, err
	}
	if !json.Valid(data) {
		return nil, fmt.Errorf("%w: status is not JSON", ErrBadResponse)
	}
	return json.RawMessage(append([]byte(nil), data...)), nil
}

// Tasks lists the tasks the Discord /tasks command shows.
func (c *Client) Tasks(ctx context.Context) (TaskList, error) {
	_, data, err := c.perform(ctx, http.MethodGet, "/api/tasks", nil, performOptions{})
	if err != nil {
		return TaskList{}, err
	}
	var list TaskList
	if err := decode(data, &list); err != nil {
		return TaskList{}, err
	}
	return list, nil
}

// Task reads one task and its recent timeline.
// TaskTerminal reads the task's terminal once (GET /api/tasks/<id>/terminal).
func (c *Client) TaskTerminal(ctx context.Context, id int64) (TaskTerminal, error) {
	if id <= 0 {
		return TaskTerminal{}, fmt.Errorf("%w: task id must be positive", ErrBadRequest)
	}
	_, data, err := c.perform(ctx, http.MethodGet, "/api/tasks/"+strconv.FormatInt(id, 10)+"/terminal", nil, performOptions{})
	if err != nil {
		return TaskTerminal{}, err
	}
	var terminal TaskTerminal
	if err := decode(data, &terminal); err != nil {
		return TaskTerminal{}, err
	}
	return terminal, nil
}

func (c *Client) Task(ctx context.Context, id int64) (TaskDetail, error) {
	if id <= 0 {
		return TaskDetail{}, fmt.Errorf("%w: task id must be positive", ErrBadRequest)
	}
	_, data, err := c.perform(ctx, http.MethodGet, "/api/tasks/"+strconv.FormatInt(id, 10), nil, taskDetailOptions())
	if err != nil {
		return TaskDetail{}, err
	}
	var detail TaskDetail
	if err := decode(data, &detail); err != nil {
		return TaskDetail{}, err
	}
	return detail, nil
}

// MarkTaskSeen acknowledges exactly the report shown in the loaded detail.
func (c *Client) MarkTaskSeen(ctx context.Context, id int64, report string) error {
	if id <= 0 || report == "" {
		return fmt.Errorf("%w: invalid task report", ErrBadRequest)
	}
	body, _ := json.Marshal(struct {
		Report string `json:"report"`
	}{report})
	_, _, err := c.perform(ctx, http.MethodPost, "/api/tasks/"+strconv.FormatInt(id, 10)+"/seen", body, performOptions{okStatus: map[int]bool{http.StatusNoContent: true}})
	return err
}

// StopTask stops a running or idle task.
func (c *Client) StopTask(ctx context.Context, id int64) (TaskMutation, error) {
	return c.taskAction(ctx, id, "stop")
}

// CloseTask closes a running or idle task.
func (c *Client) CloseTask(ctx context.Context, id int64) (TaskMutation, error) {
	return c.taskAction(ctx, id, "close")
}

func (c *Client) taskAction(ctx context.Context, id int64, action string) (TaskMutation, error) {
	if id <= 0 {
		return TaskMutation{}, fmt.Errorf("%w: task id must be positive", ErrBadRequest)
	}
	status, data, err := c.perform(ctx, http.MethodPost, "/api/tasks/"+strconv.FormatInt(id, 10)+"/"+action, []byte("{}"),
		performOptions{okStatus: map[int]bool{http.StatusConflict: true}})
	if err != nil {
		return TaskMutation{}, err
	}
	if status == http.StatusConflict {
		return taskConflict(data)
	}
	var response struct {
		Status string `json:"status"`
	}
	if err := decode(data, &response); err != nil {
		return TaskMutation{}, err
	}
	if response.Status == "" {
		return TaskMutation{}, fmt.Errorf("%w: task reply has no status", ErrBadResponse)
	}
	return TaskMutation{Status: response.Status}, nil
}

// CreateTask starts a task from the App, the same as `pal task start`.
func (c *Client) CreateTask(ctx context.Context, request CreateTaskRequest) (CreateTaskResponse, error) {
	body, err := json.Marshal(request)
	if err != nil {
		return CreateTaskResponse{}, fmt.Errorf("%w: %v", ErrBadRequest, err)
	}
	_, data, err := c.perform(ctx, http.MethodPost, "/api/tasks", body, performOptions{})
	if err != nil {
		return CreateTaskResponse{}, err
	}
	var response CreateTaskResponse
	if err := decode(data, &response); err != nil {
		return CreateTaskResponse{}, err
	}
	if response.ID <= 0 {
		return CreateTaskResponse{}, fmt.Errorf("%w: task reply has no id", ErrBadResponse)
	}
	return response, nil
}

// TaskDirs reads the directories tasks worked in, for the new task form.
func (c *Client) TaskDirs(ctx context.Context) (TaskDirsResponse, error) {
	_, data, err := c.perform(ctx, http.MethodGet, "/api/tasks/dirs", nil, performOptions{})
	if err != nil {
		return TaskDirsResponse{}, err
	}
	var response TaskDirsResponse
	if err := decode(data, &response); err != nil {
		return TaskDirsResponse{}, err
	}
	return response, nil
}

// SeatStatus reads what each seat is doing and the dispatch switch.
func (c *Client) SeatStatus(ctx context.Context) (SeatStatusResponse, error) {
	_, data, err := c.perform(ctx, http.MethodGet, "/api/seats/status", nil, performOptions{})
	if err != nil {
		return SeatStatusResponse{}, err
	}
	var response SeatStatusResponse
	if err := decode(data, &response); err != nil {
		return SeatStatusResponse{}, err
	}
	return response, nil
}

// SetSeatRoles replaces the three default orders (PUT /api/seats/roles).
func (c *Client) SetSeatRoles(ctx context.Context, roles SeatRoles) error {
	body, err := json.Marshal(map[string]any{"roles": roles})
	if err != nil {
		return err
	}
	_, _, err = c.perform(ctx, http.MethodPut, "/api/seats/roles", body, performOptions{})
	return err
}

// SetSeatModel sets the model and tier a seat runs on (PUT /api/seats/model).
func (c *Client) SetSeatModel(ctx context.Context, name, model, effort string) (SeatModelResponse, error) {
	body, err := json.Marshal(map[string]any{"name": name, "model": model, "effort": effort})
	if err != nil {
		return SeatModelResponse{}, err
	}
	_, data, err := c.perform(ctx, http.MethodPut, "/api/seats/model", body, performOptions{})
	if err != nil {
		return SeatModelResponse{}, err
	}
	var response SeatModelResponse
	if err := decode(data, &response); err != nil {
		return SeatModelResponse{}, err
	}
	return response, nil
}

// SetDispatch turns dispatch off (span: midnight, 2h or forever; empty is
// midnight) or, with off false, back on, the way aiw off / on do.
func (c *Client) SetDispatch(ctx context.Context, off bool, span string) (DispatchState, error) {
	request := map[string]any{"off": off}
	if off && span != "" {
		request["for"] = span
	}
	body, err := json.Marshal(request)
	if err != nil {
		return DispatchState{}, err
	}
	_, data, err := c.perform(ctx, http.MethodPut, "/api/dispatch", body, performOptions{})
	if err != nil {
		return DispatchState{}, err
	}
	var response DispatchState
	if err := decode(data, &response); err != nil {
		return DispatchState{}, err
	}
	return response, nil
}

// Seats reads the configured seats, the main seat and the dispatch order.
func (c *Client) Seats(ctx context.Context) (SeatsResponse, error) {
	_, data, err := c.perform(ctx, http.MethodGet, "/api/seats", nil, performOptions{})
	if err != nil {
		return SeatsResponse{}, err
	}
	var response SeatsResponse
	if err := decode(data, &response); err != nil {
		return SeatsResponse{}, err
	}
	return response, nil
}
