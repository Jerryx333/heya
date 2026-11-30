package heyaapi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestErrorMapping(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/me":
			w.WriteHeader(http.StatusForbidden)
			io.WriteString(w, `{"error":"revoked"}`)
		case "/api/history":
			w.Header().Set("Retry-After", "7")
			w.WriteHeader(http.StatusTooManyRequests)
			io.WriteString(w, `{"error":"rate-limited"}`)
		case "/api/pending":
			io.WriteString(w, `not json`)
		}
	}))
	defer server.Close()

	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client := newSignedClient(t, server, NewSigner(key))
	ctx := context.Background()

	_, err = client.Me(ctx)
	var failure *Error
	if !errors.As(err, &failure) || failure.Status != 403 || failure.Code != "revoked" {
		t.Errorf("me error %#v", err)
	}
	if strings.Contains(err.Error(), "{") || strings.Contains(err.Error(), "revoked\"") {
		t.Errorf("error %q carries the body", err)
	}

	_, err = client.History(ctx, 0, 0)
	if !errors.As(err, &failure) || failure.Status != 429 || failure.Code != "rate-limited" || failure.RetryAfter != 7*time.Second {
		t.Errorf("history error %#v", err)
	}

	_, err = client.Pending(ctx)
	if !errors.Is(err, ErrBadResponse) {
		t.Errorf("pending error %v, want ErrBadResponse", err)
	}
}

func TestStartingRetry(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	attempts := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		verifyRequest(t, r, &key.PublicKey)
		mu.Lock()
		attempts++
		attempt := attempts
		mu.Unlock()
		if attempt == 1 {
			w.Header().Set("Retry-After", "2")
			w.WriteHeader(http.StatusServiceUnavailable)
			io.WriteString(w, `{"error":"starting"}`)
			return
		}
		io.WriteString(w, `{"deviceId":"d","name":"n","fingerprint":"f","status":"active"}`)
	}))
	defer server.Close()

	client := newSignedClient(t, server, NewSigner(key))
	var waits []time.Duration
	client.Sleep = func(_ context.Context, wait time.Duration) error {
		waits = append(waits, wait)
		return nil
	}
	me, err := client.Me(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if me.Status != "active" {
		t.Errorf("status %q", me.Status)
	}
	mu.Lock()
	defer mu.Unlock()
	if attempts != 2 {
		t.Errorf("%d attempts, want 2", attempts)
	}
	if len(waits) != 1 || waits[0] != 2*time.Second {
		t.Errorf("waits %v, want one Retry-After of 2s", waits)
	}
}

func TestStartingRetryHasLimit(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	attempts := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts++
		w.Header().Set("Retry-After", "0")
		w.WriteHeader(http.StatusServiceUnavailable)
		io.WriteString(w, `{"error":"starting"}`)
	}))
	defer server.Close()

	client := newSignedClient(t, server, NewSigner(key))
	var waits []time.Duration
	client.Sleep = func(_ context.Context, wait time.Duration) error {
		waits = append(waits, wait)
		return nil
	}
	_, err = client.Me(context.Background())
	var failure *Error
	if !errors.As(err, &failure) || failure.Code != "starting" {
		t.Fatalf("error %v, want the last starting reply", err)
	}
	if attempts != 4 {
		t.Errorf("%d attempts, want the first try and three retries", attempts)
	}
	if len(waits) != 3 {
		t.Errorf("%d waits, want 3", len(waits))
	}
}

func TestStartingRetryHonoursContext(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Retry-After", "60")
		w.WriteHeader(http.StatusServiceUnavailable)
		io.WriteString(w, `{"error":"starting"}`)
	}))
	defer server.Close()

	client := newSignedClient(t, server, NewSigner(key))
	ctx, cancel := context.WithCancel(context.Background())
	client.Sleep = func(ctx context.Context, _ time.Duration) error {
		cancel()
		<-ctx.Done()
		return ctx.Err()
	}
	if _, err := client.Me(ctx); !errors.Is(err, context.Canceled) {
		t.Errorf("error %v, want context.Canceled", err)
	}
}

func TestBusyRetryKeepsClientID(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	const clientID = "6f1c2d3e-4a5b-4c6d-8e7f-901234567890"
	var mu sync.Mutex
	var sent []string
	attempts := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := verifyRequest(t, r, &key.PublicKey)
		var message struct {
			ClientID string `json:"clientId"`
		}
		_ = json.Unmarshal(body, &message)
		mu.Lock()
		sent = append(sent, message.ClientID)
		attempts++
		attempt := attempts
		mu.Unlock()
		if attempt == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
			io.WriteString(w, `{"error":"busy"}`)
			return
		}
		io.WriteString(w, `{"requestId":"app:`+clientID+`"}`)
	}))
	defer server.Close()

	client := newSignedClient(t, server, NewSigner(key))
	var waits []time.Duration
	client.Sleep = func(_ context.Context, wait time.Duration) error {
		waits = append(waits, wait)
		return nil
	}
	if _, err := client.SendMessage(context.Background(), clientID, "hello"); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(sent) != 2 || sent[0] != clientID || sent[1] != clientID {
		t.Errorf("client ids %v, want the same one twice", sent)
	}
	if len(waits) != 1 || waits[0] != busyBackoff {
		t.Errorf("waits %v", waits)
	}
}

func TestBusyIsNotRetriedWithoutClientID(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	attempts := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts++
		w.WriteHeader(http.StatusServiceUnavailable)
		io.WriteString(w, `{"error":"busy"}`)
	}))
	defer server.Close()

	client := newSignedClient(t, server, NewSigner(key))
	client.Sleep = func(context.Context, time.Duration) error {
		t.Error("slept for a request without a clientId")
		return nil
	}
	id := strings.Repeat("a", 32)
	_, err = client.Approve(context.Background(), id)
	var failure *Error
	if !errors.As(err, &failure) || failure.Code != "busy" {
		t.Errorf("error %v", err)
	}
	if attempts != 1 {
		t.Errorf("%d attempts, want 1", attempts)
	}
}

func TestErrorsAndValuesDoNotLeakSecrets(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	der, err := MarshalPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	const pairingCode = "pairing-code-value"
	const accessSecret = "access-secret-value"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		io.WriteString(w, `{"error":"unauthorized"}`)
	}))
	defer server.Close()

	signer := NewSigner(key)
	signer.DeviceID = "device-id"
	signer.Access = &AccessToken{ID: "access-id-value", Secret: accessSecret}
	client := newSignedClient(t, server, signer)
	_, err = client.Me(context.Background())
	if err == nil {
		t.Fatal("no error")
	}
	credentials := Credentials{URL: server.URL, DeviceID: "device-id", PrivateKey: der, Access: signer.Access}
	values := []string{
		err.Error(),
		fmt.Sprintf("%v", credentials),
		fmt.Sprintf("%#v", credentials),
		fmt.Sprintf("%v", signer.Access),
		fmt.Sprintf("%#v", signer.Access),
		fmt.Sprintf("%v", signer),
		fmt.Sprintf("%#v", signer),
		(Pairing{URL: "http://127.0.0.1:8790", Code: pairingCode, Access: signer.Access}).String(),
	}
	for _, text := range values {
		for _, secret := range []string{string(der), base64.StdEncoding.EncodeToString(der), pairingCode, accessSecret} {
			if strings.Contains(text, secret) {
				t.Errorf("%q prints a secret", text)
			}
		}
	}
}

func TestQuestionAnswerJSONOmitsUnsetFields(t *testing.T) {
	cases := []struct {
		name   string
		answer QuestionAnswer
		want   map[string]any
	}{
		{name: "selected", answer: SelectedAnswer(0, 0, 2), want: map[string]any{"index": float64(0), "selected": []any{float64(0), float64(2)}}},
		{name: "text", answer: TextAnswer(1, "other"), want: map[string]any{"index": float64(1), "text": "other"}},
		{name: "approve", answer: PlanAnswer(0, true, ""), want: map[string]any{"index": float64(0), "approve": true}},
		{name: "reject plan", answer: PlanAnswer(0, false, "change it"), want: map[string]any{"index": float64(0), "text": "change it", "approve": false}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			raw, err := json.Marshal(tc.answer)
			if err != nil {
				t.Fatal(err)
			}
			var got map[string]any
			if err := json.Unmarshal(raw, &got); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got, tc.want) {
				t.Errorf("%s, want %v", raw, tc.want)
			}
		})
	}
}

func TestNewClientID(t *testing.T) {
	first, err := NewClientID()
	if err != nil {
		t.Fatal(err)
	}
	second, err := NewClientID()
	if err != nil {
		t.Fatal(err)
	}
	if !validClientID(first) || !validClientID(second) || first == second {
		t.Errorf("ids %q and %q", first, second)
	}
	if strings.ToLower(first) != first {
		t.Errorf("%q is not lower case", first)
	}
}

func TestDecodesContractShapes(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/pending":
			io.WriteString(w, `{"items":[
				{"target":"approval","id":"`+strings.Repeat("a", 32)+`","outlet":"app","createdAt":1,"expiresAt":2,"eventId":120,
				 "approval":{"id":"`+strings.Repeat("a", 32)+`","tool":"Bash","preview":"rm -rf x","expiresAt":2,"summary":"删掉 x","label":"rm","why":"会删文件"}},
				{"target":"question","id":"`+strings.Repeat("b", 32)+`","index":0,"outlet":"discord-dm","createdAt":3,"expiresAt":4,"eventId":121,
				 "question":{"id":"`+strings.Repeat("b", 32)+`","index":0,"kind":"ask","expiresAt":4,
				   "item":{"question":"选哪个","header":"选择","options":[{"label":"A","description":"a"},{"label":"B"}],"multiSelect":true}},
				 "answered":false}]}`)
		case "/api/tasks":
			io.WriteString(w, `{"tasks":[{"id":3,"title":"修登录","status":"running","createdAt":5,"dir":"heya","kind":"claude","seat":null}]}`)
		case "/api/tasks/3":
			io.WriteString(w, `{"task":{"id":3,"title":"修登录","status":"running","createdAt":5,"dir":"heya","kind":"claude","seat":"codex","step":{"summary":"跑测试","at":6},"background":[{"label":"tsc","startedAt":4},{"kind":"agent","label":"研究员1：Mika 源码与实现","startedAt":5}]},
				"timeline":[{"kind":"heya","at":6,"text":"开始"},{"kind":"owner","at":7,"text":"快点"},{"kind":"report","at":8,"text":"好了"}]}`)
		case "/api/seats":
			io.WriteString(w, `{"seats":[{"name":"claude-opus","label":"Opus","adapter":"claude","model":"opus","effort":null,"cost":"paid","private":true,"canMain":true,"canLead":true,"local":false}],
				"main":{"seat":"claude-opus","label":"Opus","model":null,"effort":"high"},"roles":{"write":["claude-opus"],"review":[],"draft":[]}}`)
		case "/api/status":
			io.WriteString(w, `{"session":{"status":"active"},"turn":{"inFlight":0}}`)
		}
	}))
	defer server.Close()

	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client := newSignedClient(t, server, NewSigner(key))
	ctx := context.Background()

	pending, err := client.Pending(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(pending.Items) != 2 {
		t.Fatalf("pending items %d", len(pending.Items))
	}
	if approval := pending.Items[0].Approval; approval == nil || approval.Why != "会删文件" || approval.Label != "rm" {
		t.Errorf("approval %+v", pending.Items[0].Approval)
	}
	if question := pending.Items[1].Question; question == nil || !question.Item.MultiSelect || len(question.Item.Options) != 2 || question.Item.Options[1].Description != "" {
		t.Errorf("question %+v", pending.Items[1].Question)
	}

	tasks, err := client.Tasks(ctx)
	if err != nil || len(tasks.Tasks) != 1 || tasks.Tasks[0].Seat != nil {
		t.Errorf("tasks %+v, %v", tasks, err)
	}
	detail, err := client.Task(ctx, 3)
	if err != nil {
		t.Fatal(err)
	}
	if detail.Task.Seat == nil || *detail.Task.Seat != "codex" || detail.Task.Step == nil || detail.Task.Step.Summary != "跑测试" {
		t.Errorf("detail %+v", detail.Task)
	}
	// A command from a server before  has no kind; an agent says so.
	if want := []TaskBackground{{Label: "tsc", StartedAt: 4}, {Kind: "agent", Label: "研究员1：Mika 源码与实现", StartedAt: 5}}; !reflect.DeepEqual(detail.Task.Background, want) {
		t.Errorf("background %+v", detail.Task.Background)
	}
	if len(detail.Timeline) != 3 || detail.Timeline[2].Kind != "report" {
		t.Errorf("timeline %+v", detail.Timeline)
	}

	seats, err := client.Seats(ctx)
	if err != nil || len(seats.Seats) != 1 || !seats.Seats[0].Private || seats.Seats[0].Model == nil || *seats.Seats[0].Model != "opus" {
		t.Errorf("seats %+v, %v", seats, err)
	}
	if seats.Main == nil || seats.Main.Model != nil || seats.Main.Effort == nil || *seats.Main.Effort != "high" {
		t.Errorf("main %+v", seats.Main)
	}
	if len(seats.Roles.Write) != 1 || len(seats.Roles.Review) != 0 {
		t.Errorf("roles %+v", seats.Roles)
	}

	status, err := client.Status(ctx)
	if err != nil || !strings.Contains(string(status), `"turn"`) {
		t.Errorf("status %s, %v", status, err)
	}
}

func TestTaskConflictsAreOutcomes(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusConflict)
		io.WriteString(w, `{"error":"task-state","status":"stopped"}`)
	}))
	defer server.Close()
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client := newSignedClient(t, server, NewSigner(key))
	result, err := client.StopTask(context.Background(), 3)
	if err != nil {
		t.Fatal(err)
	}
	if !result.Conflict || result.Status != "stopped" {
		t.Errorf("result %+v", result)
	}
}

// Only prompt-secret keeps the body's hint; Error() never prints it.
func TestPromptSecretCarriesItsHint(t *testing.T) {
	code := "prompt-secret"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		io.WriteString(w, `{"error":"`+code+`","found":"API_KEY（ghp_…，38 字符）\n"}`)
	}))
	defer server.Close()
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client := newSignedClient(t, server, NewSigner(key))
	_, err = client.CreateTask(context.Background(), CreateTaskRequest{Prompt: "x", Seat: "free"})
	var failure *Error
	if !errors.As(err, &failure) || failure.Status != 400 || failure.Code != "prompt-secret" || failure.Found != "API_KEY（ghp_…，38 字符）" {
		t.Fatalf("err %#v", err)
	}
	if strings.Contains(err.Error(), "ghp_") {
		t.Errorf("error text %q", err.Error())
	}
	code = "invalid"
	_, err = client.CreateTask(context.Background(), CreateTaskRequest{Prompt: "x", Seat: "free"})
	if !errors.As(err, &failure) || failure.Code != "invalid" || failure.Found != "" {
		t.Fatalf("other code %#v", err)
	}
}
