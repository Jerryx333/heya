package firstrun

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// relay stands in for a relay or a maker's endpoint: it answers each path
// with what the test sets, and keeps what it was sent.
type relay struct {
	*httptest.Server
	mu      sync.Mutex
	answers map[string]func(http.ResponseWriter, *http.Request)
	seen    []*http.Request
	bodies  []map[string]any
}

func newRelay(t *testing.T) *relay {
	r := &relay{answers: map[string]func(http.ResponseWriter, *http.Request){}}
	r.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		var body map[string]any
		data, _ := io.ReadAll(req.Body)
		_ = json.Unmarshal(data, &body)
		r.mu.Lock()
		r.seen, r.bodies = append(r.seen, req), append(r.bodies, body)
		answer := r.answers[req.URL.Path]
		r.mu.Unlock()
		if answer == nil {
			http.Error(w, `{"error":{"message":"not found"}}`, http.StatusNotFound)
			return
		}
		answer(w, req)
	}))
	t.Cleanup(r.Close)
	return r
}

func (r *relay) answer(path string, code int, body string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.answers[path] = func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(code)
		_, _ = io.WriteString(w, body)
	}
}

const messageOK = `{"id":"msg_1","type":"message","role":"assistant","content":[{"type":"text","text":"OK"}]}`

func TestCheckReadsTheAnswerAndSendsTheKeyAsTheAgentWould(t *testing.T) {
	r := newRelay(t)
	ctx := context.Background()
	for _, c := range []struct {
		code int
		body string
		want verdict
	}{
		{200, messageOK, reached},
		{401, `{"error":{"message":"invalid x-api-key sk-test-1"}}`, wrongKey},
		{403, `{"message":"api-key is required"}`, wrongKey},
		{404, `{"error":{"message":"model not found: kimi-x"}}`, wrongModel},
		{503, `{"error":{"message":"no available channel for model claude-haiku-4-5"}}`, wrongModel},
		{404, `{"error":"page not found"}`, notFound},
		{429, `{"error":{"message":"quota exceeded"}}`, limited},
		{400, `{"error":{"message":"max_tokens is too small for thinking"}}`, reached},
		{400, `{"error":{"message":"invalid api key format"}}`, wrongKey},
		// 智谱 answers what it refuses with 200.
		{200, `{"code":1001,"msg":"Header中未收到Authorization参数，无法进行身份验证。","success":false}`, wrongKey},
		{200, `<html>a web page</html>`, failed},
		{500, `upstream broke`, troubled},
		{502, "error code: 502\n", troubled},
		{503, `{"type":"error","error":{"type":"api_error","message":"No available accounts: this group only allows Claude Code clients"}}`, otherClient},
		{403, `{"error":{"message":"该分组仅允许 Claude Code 使用"}}`, otherClient},
		{403, `{"error":{"message":"Claude Code access suspended for this deployment"}}`, wrongKey},
		{503, `{"error":{"message":"Claude Code premium quota exhausted"}}`, troubled},
		{403, `{"error":{"message":"invalid api key: only Claude Code clients"}}`, wrongKey},
		{403, `{"error":{"message":"Only Claude Code clients are allowed"}}`, otherClient},
		{403, `{"error":{"message":"Claude Code clients only"}}`, otherClient},
		{503, `{"error":{"message":"Claude Code clients have exhausted their premium quota"}}`, troubled},
		{503, `{"error":{"message":"Claude Code clients only have a daily quota of 0 requests on this plan"}}`, troubled},
		{403, "Codex clients only.", otherClient},
		{403, `{"error":{"message":"Only premium requests from Claude Code are blocked"}}`, wrongKey},
		// Not what Claude Code reads back (codex-sol).
		{200, `{}`, failed},
		{200, `null`, failed},
		{200, `{"status":"ok"}`, failed},
		// A refusal that names the model is a refusal all the same.
		{403, `{"error":{"message":"Forbidden: no access to this model"}}`, wrongKey},
		{403, `{"error":{"message":"model qwen-old is retired"}}`, wrongModel},
		// The reason is read whole, past where it is shown cut.
		{403, `{"error":{"message":"model ` + strings.Repeat("x", 170) + ` invalid api key"}}`, wrongKey},
		// Taken as the API's own only when it answers as model APIs do (codex-sol).
		{400, `{"message":"max_tokens must be at least 32","type":"invalid_request_error"}`, reached},
		{400, `{"message":"invalid request"}`, failed},
		{422, `{"detail":"unsupported endpoint"}`, failed},
		{400, `model not found`, failed},
		// One that minds the key as well as the model is about the key, and a
		// reason inside another is read through its escapes (codex-sol).
		{400, `{"error":{"message":"invalid api key for model foo"}}`, wrongKey},
		{422, `{"error":{"message":"invalid api key for model foo"}}`, wrongKey},
		{400, `{"error":{"message":"upstream: {\"message\":\"invalid \\u0061pi key\"}"}}`, wrongKey},
		{400, `{"error":{"message":"upstream: {\"msg\": \"\\u5bc6\\u94a5\\u65e0\\u6548\"}"}}`, wrongKey},
		{403, `{"error":{"message":"upstream: {\"message\":\"\\u006dodel unavailable\"}"}}`, wrongModel},
		// One written over more times than are read is taken as minding the key.
		{400, `{"error":{"message":"model unavailable: ` + strings.Repeat(`\\`, 256) + `u5bc6` + strings.Repeat(`\\`, 256) + `u94a5无效"}}`, wrongKey},
	} {
		r.answer("/v1/messages", c.code, c.body)
		got, said := check(ctx, Claude, r.URL, "kimi-k3[1m]", "sk-test-1")
		if got != c.want || strings.Contains(said, "sk-test-1") {
			t.Fatalf("%d %s: %v %q, want %v and no key", c.code, c.body, got, said, c.want)
		}
	}
	req, body := r.seen[0], r.bodies[0]
	if req.Header.Get("Authorization") != "Bearer sk-test-1" || req.Header.Get("X-Api-Key") != "sk-test-1" || req.Header.Get("Anthropic-Version") == "" {
		t.Fatalf("Claude Code's headers: %v", req.Header)
	}
	if body["model"] != "kimi-k3" || body["max_tokens"] != 16.0 || req.Header.Get("User-Agent") != claudeAgent {
		t.Fatalf("[1m] is Claude Code's mark, not the API's: %v %v", body, req.Header)
	}
	// With no model of the friend's, Claude Code's own check: one token of its haiku.
	r.answer("/v1/messages", 200, messageOK)
	if got, _ := check(ctx, Claude, r.URL, "", "sk-test-1"); got != reached {
		t.Fatalf("Claude Code's check: %v", got)
	}
	if body = r.bodies[len(r.bodies)-1]; body["model"] != probeClaudeModel || body["max_tokens"] != 1.0 || body["stream"] != nil {
		t.Fatalf("Claude Code's check: %v", body)
	}
	r.answer("/v1/responses", 200, `{"id":"resp_1","object":"response","status":"completed","output":[]}`)
	if got, _ := check(ctx, Codex, r.URL+"/v1", "", "sk-test-1"); got != reached {
		t.Fatalf("codex: %v", got)
	}
	req, body = r.seen[len(r.seen)-1], r.bodies[len(r.bodies)-1]
	if req.URL.Path != "/v1/responses" || req.Header.Get("Authorization") != "Bearer sk-test-1" || req.Header.Get("X-Api-Key") != "" || body["model"] != probeCodexModel ||
		req.Header.Get("User-Agent") != codexAgent || req.Header.Get("Originator") != codexOriginator {
		t.Fatalf("codex's request: %s %v %v", req.URL.Path, req.Header, body)
	}
	if got, said := check(ctx, Claude, "http://127.0.0.1:1", "", "k"); got != unreachable || said == "" {
		t.Fatalf("nobody there: %v %q", got, said)
	}
	// Where the answer says the key back whole, in any way it can be read
	// here, none of what it says is shown; nor anything of an answer cut where
	// the reading stopped (codex-sol, rounds four to seven).
	for _, c := range []struct{ body, key, part string }{
		{strings.Repeat(" ", 64<<10-9) + "sk-test-12345", "sk-test-12345", "sk-"},
		{strings.Repeat(" ", 64<<10-15) + "sk-test-12345   ", "sk-test-12345", "sk-"},
		{strings.Repeat(" ", 64<<10-21) + "sk-123456sk-123456sk-", "sk-123456sk-", "123456"},
		{`{"error":{"message":"bad key sk-123456sk-123456sk-"}}`, "sk-123456sk-", "123456"},
		{`{"error":{"message":"bad key \u0073k-123456sk-123456sk-"}}`, "sk-123456sk-", "123456"},
		{`{"error":{"message":"bad key \u0073k-123456sk-` + strings.Repeat("x", 64<<10) + `"}}`, "sk-123456sk-", "123456"},
		{`upstream said {"error":"bad key \u0073k-123456sk-123456sk-"}`, "sk-123456sk-", "123456"},
		{`{"error":{"message":"upstream: {\"error\":\"bad key \\u0073k-123456sk-\"}"}}`, "sk-123456sk-", "123456"},
		{`bad \token-123456`, "token-123456", "123456"},
		{`bad sk-\uD83D\uDE00-123456`, "sk-😀-123456", "123456"},
		{"bad key sk-123\n456, wrapped", "sk-123456", "sk-123"},
		{`{"error":{"message":"` + strings.Repeat("x", 150) + ` sk-` + strings.Repeat("k", 60) + `"}}`, "sk-" + strings.Repeat("k", 60), "sk-k"},
	} {
		r.answer("/v1/messages", 401, c.body)
		if _, said := check(ctx, Claude, r.URL, "", c.key); strings.Contains(said, c.part) {
			t.Fatalf("a part of the key: %q", said)
		}
	}
	// What does not say the key back is shown; what does, says so.
	r.answer("/v1/messages", 429, `{"error":{"message":"quota exceeded"}}`)
	if _, said := check(ctx, Claude, r.URL, "", "sk-test-1"); said != "quota exceeded" {
		t.Fatalf("what it says: %q", said)
	}
	r.answer("/v1/messages", 401, `{"error":{"message":"invalid key sk-test-1"}}`)
	if _, said := check(ctx, Claude, r.URL, "", "sk-test-1"); said != "（对方的原话里带着你的密钥，不显示）" {
		t.Fatalf("what says the key back: %q", said)
	}
	r.answer("/v1/messages", 401, `{"error":{"message":"invalid api key sk-test-1234…"}}`)
	if _, said := check(ctx, Claude, r.URL, "", "sk-test-1234567890"); said != "（对方的原话里带着你的密钥，不显示）" {
		t.Fatalf("what says much of the key back: %q", said)
	}
	// A cut answer counts by its status alone, even one that starts as JSON
	// whole (codex-sol).
	pad := strings.Repeat(" ", 64<<10)
	for _, c := range []struct {
		code int
		body string
		want verdict
	}{
		{403, `{"error":{"message":"model unavailable"}}` + pad, wrongKey},
		{400, `{"error":{"code":"invalid_api_key"}}` + pad, failed},
		{401, `{"error":{"message":"model unavailable"}}` + pad, wrongKey},
	} {
		r.answer("/v1/messages", c.code, c.body)
		if got, said := check(ctx, Claude, r.URL, "", "sk-test-1"); got != c.want || strings.Contains(said, "model") || strings.Contains(said, "invalid") {
			t.Fatalf("%d cut: %v %q, want %v and nothing it said", c.code, got, said, c.want)
		}
	}
}

func TestCheckFollowsNoRedirect(t *testing.T) {
	elsewhere := newRelay(t)
	elsewhere.answer("/v1/messages", 200, messageOK)
	r := newRelay(t)
	r.mu.Lock()
	r.answers["/v1/messages"] = func(w http.ResponseWriter, req *http.Request) {
		http.Redirect(w, req, elsewhere.URL+"/v1/messages", http.StatusTemporaryRedirect)
	}
	r.mu.Unlock()
	got, said := check(context.Background(), Claude, r.URL, "", "sk-test-6")
	if got != failed || !strings.Contains(said, "跳转到 "+elsewhere.URL+"，") {
		t.Fatalf("a redirect: %v %q", got, said)
	}
	if len(elsewhere.seen) != 0 {
		t.Fatal("the key went to the other host")
	}
	// Where it goes is shown, never what the other side put after it.
	for _, location := range []string{"/login?api_key=sk-test-6", "https://sk-test-6.example.com/v1?key=sk-test-6"} {
		r.mu.Lock()
		r.answers["/v1/messages"] = func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Location", location)
			w.WriteHeader(http.StatusFound)
		}
		r.mu.Unlock()
		if got, said := check(context.Background(), Claude, r.URL, "", "sk-test-6"); got != failed || strings.Contains(said, "sk-test-6") || !strings.Contains(said, "跳转") {
			t.Fatalf("%s: %v %q", location, got, said)
		}
	}
}

// usingProviders points the makers at the test's relays for a while.
func usingProviders(t *testing.T, providers []Provider) {
	saved := Providers
	Providers = providers
	t.Cleanup(func() { Providers = saved })
}

func TestConnectFindsTheEndpointTheKeyIsFor(t *testing.T) {
	home := t.TempDir()
	g := New(Options{Path: "/usr/bin:/bin"})
	g.home = home
	cn, intl := newRelay(t), newRelay(t)
	cn.answer("/v1/messages", 401, `{"error":{"message":"Invalid Authentication"}}`)
	intl.answer("/v1/messages", 200, messageOK)
	usingProviders(t, []Provider{{ID: "kimi", Label: "Kimi", Endpoints: []Endpoint{
		{"国内", cn.URL, "kimi-k3[1m]", "kimi-k2.7-code"}, {"海外", intl.URL, "kimi-k3[1m]", "kimi-k2.7-code"}}}})
	ctx := context.Background()
	set, err := g.connect(ctx, APIChoice{Agent: Claude, Provider: "kimi", Key: " sk-test-2\n"})
	if err != nil || set.baseURL != intl.URL || set.model != "kimi-k3[1m]" || set.smallModel != "kimi-k2.7-code" || set.key != "sk-test-2" || set.via != "Kimi 海外" {
		t.Fatalf("the second endpoint: %+v %v", set, err)
	}
	// A model of the friend's own instead of the maker's.
	set, err = g.connect(ctx, APIChoice{Agent: Claude, Provider: "kimi", Model: "kimi-k3.1-pro", Key: "sk-test-2"})
	if err != nil || set.model != "kimi-k3.1-pro" || intl.bodies[len(intl.bodies)-1]["model"] != "kimi-k3.1-pro" {
		t.Fatalf("the friend's model: %+v %v", set, err)
	}
	intl.answer("/v1/messages", 401, `{"error":{"message":"Invalid Authentication"}}`)
	if _, err = g.connect(ctx, APIChoice{Agent: Claude, Provider: "kimi", Key: "sk-test-2"}); err == nil || !strings.Contains(err.Error(), "Kimi 不认这个密钥（试了 2 个入口）") || strings.Contains(err.Error(), "sk-test-2") {
		t.Fatalf("no endpoint takes it: %v", err)
	}
	for _, c := range []APIChoice{{Agent: Claude, Provider: "kimi", Key: "sk a"}, {Agent: Claude, Provider: "kimi", Key: ""}, {Agent: Codex, Provider: "kimi", Key: "k"},
		{Agent: Claude, BaseURL: "relay.example.com", Key: "k"}, {Agent: Claude, BaseURL: "https://u:p@relay.example.com", Key: "k"}} {
		if _, err := g.connect(ctx, c); err == nil {
			t.Fatalf("taken: %+v", c)
		}
	}
}

func TestConnectTakesARelayAddressEitherWay(t *testing.T) {
	g := New(Options{Path: "/usr/bin:/bin"})
	r := newRelay(t)
	ctx := context.Background()
	// Claude Code adds /v1 itself: an address written with it still works.
	r.answer("/v1/messages", 200, messageOK)
	set, err := g.connect(ctx, APIChoice{Agent: Claude, BaseURL: r.URL + "/v1/", Key: "sk-test-3"})
	if err != nil || set.baseURL != r.URL || set.model != "" {
		t.Fatalf("without /v1: %+v %v", set, err)
	}
	// Tried without it first: whatever /v1/v1/messages answers is not asked.
	for _, req := range r.seen {
		if req.URL.Path == "/v1/v1/messages" {
			t.Fatal("tried the address as written before the one Claude Code takes")
		}
	}
	// codex does not: one written without it gets it.
	r.answer("/v1/responses", 200, `{"id":"resp_1","object":"response","status":"completed","output":[]}`)
	set, err = g.connect(ctx, APIChoice{Agent: Codex, BaseURL: r.URL, Key: "sk-test-3"})
	if err != nil || set.baseURL != r.URL+"/v1" {
		t.Fatalf("with /v1: %+v %v", set, err)
	}
	// A relay that does not serve the model a try names, when the friend named none: the key was taken.
	r.answer("/v1/messages", 503, `{"error":{"message":"no available channel for model claude-haiku-4-5"}}`)
	if set, err = g.connect(ctx, APIChoice{Agent: Claude, BaseURL: r.URL, Key: "sk-test-3"}); err != nil {
		t.Fatalf("the agent names its own model: %v", err)
	}
	if _, err = g.connect(ctx, APIChoice{Agent: Claude, BaseURL: r.URL, Model: "gpt-x", Key: "sk-test-3"}); err == nil || !strings.Contains(err.Error(), "模型「gpt-x」用不了") {
		t.Fatalf("the friend's model it does not serve: %v", err)
	}
	if _, err = g.connect(ctx, APIChoice{Agent: Claude, BaseURL: r.URL + "/nothing", Key: "sk-test-3"}); err == nil || !strings.Contains(err.Error(), "这个地址不对") {
		t.Fatalf("nothing there: %v", err)
	}
	// A relay that fails on the agent's model without saying so: the friend may name one it has.
	r.answer("/v1/responses", 502, "error code: 502\n")
	if _, err = g.connect(ctx, APIChoice{Agent: Codex, BaseURL: r.URL + "/v1", Key: "sk-test-3"}); err == nil || !strings.Contains(err.Error(), "把它给的模型名填在「模型」里") {
		t.Fatalf("its trouble, no model named: %v", err)
	}
	if _, err = g.connect(ctx, APIChoice{Agent: Codex, BaseURL: r.URL + "/v1", Model: "gpt-x", Key: "sk-test-3"}); err == nil || strings.Contains(err.Error(), "模型名填") || !strings.Contains(err.Error(), "连不上") {
		t.Fatalf("its trouble, a model named: %v", err)
	}
}

// A relay for Claude Code only turns away a try with the friend's model as
// from another client; Claude Code's own check tells the key, and the model is
// the friend's (codex-sol).
func TestConnectTriesARelayForClaudeCodeOnlyAsClaudeCodeChecks(t *testing.T) {
	g := New(Options{Path: "/usr/bin:/bin"})
	r := newRelay(t)
	ctx := context.Background()
	turnAway := `{"type":"error","error":{"type":"api_error","message":"No available accounts: this group only allows Claude Code clients"}}`
	answers := func(key, refusal string) {
		r.mu.Lock()
		defer r.mu.Unlock()
		r.answers["/v1/messages"] = func(w http.ResponseWriter, req *http.Request) {
			r.mu.Lock()
			body := r.bodies[len(r.bodies)-1]
			r.mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			switch {
			case req.Header.Get("X-Api-Key") != key:
				w.WriteHeader(401)
				_, _ = io.WriteString(w, `{"type":"error","error":{"type":"authentication_error","message":"Invalid API key"}}`)
			case body["model"] == probeClaudeModel && body["max_tokens"] == 1.0:
				_, _ = io.WriteString(w, messageOK)
			default:
				w.WriteHeader(503)
				_, _ = io.WriteString(w, refusal)
			}
		}
	}
	answers("sk-test-4", turnAway)
	set, err := g.connect(ctx, APIChoice{Agent: Claude, BaseURL: r.URL, Model: "claude-x", Key: "sk-test-4"})
	if err != nil || set.model != "claude-x" {
		t.Fatalf("the key, as Claude Code checks it: %+v %v", set, err)
	}
	// A wrong key is still wrong, however it is tried.
	if _, err = g.connect(ctx, APIChoice{Agent: Claude, BaseURL: r.URL, Model: "claude-x", Key: "sk-test-5"}); err == nil || !strings.Contains(err.Error(), "密钥不对") {
		t.Fatalf("a wrong key: %v", err)
	}
	// Said past what is shown, or beside the key said back: read in full all the same.
	answers("sk-test-4", `{"type":"error","error":{"type":"api_error","message":"`+strings.Repeat("upstream ", 30)+`this group only allows Claude Code clients"}}`)
	if set, err = g.connect(ctx, APIChoice{Agent: Claude, BaseURL: r.URL, Model: "claude-x", Key: "sk-test-4"}); err != nil || set.model != "claude-x" {
		t.Fatalf("said past what is shown: %+v %v", set, err)
	}
	// Claude Code's access, quota or plan is not the client: not tried again.
	answers("sk-test-4", `{"type":"error","error":{"type":"api_error","message":"Claude Code premium quota exhausted"}}`)
	before := len(r.seen)
	if _, err = g.connect(ctx, APIChoice{Agent: Claude, BaseURL: r.URL, Model: "claude-x", Key: "sk-test-4"}); err == nil || len(r.seen) != before+1 {
		t.Fatalf("Claude Code's quota: %v, %d tries", err, len(r.seen)-before)
	}
	// The same refusal without Claude Code in it is no account for the model: not tried again.
	answers("sk-test-4", `{"type":"error","error":{"type":"api_error","message":"No available accounts"}}`)
	before = len(r.seen)
	if _, err = g.connect(ctx, APIChoice{Agent: Claude, BaseURL: r.URL, Model: "claude-x", Key: "sk-test-4"}); err == nil || !strings.Contains(err.Error(), "连不上") || len(r.seen) != before+1 {
		t.Fatalf("no account for the model: %v, %d tries", err, len(r.seen)-before)
	}
}

func TestGuideWithARelaySkipsTheSignInAndHandsHeyaTheKeyOnItsInput(t *testing.T) {
	m := newMac(t, "Applications")
	r := newRelay(t)
	r.answer("/v1/messages", 200, messageOK)
	ctx := context.Background()
	m.guide.Begin(ctx)
	m.until("waits for a choice", func(s Snapshot) bool { return s.Step == Choose })
	m.guide.ChooseAPI(ctx, APIChoice{Agent: Claude, BaseURL: r.URL + "/v1", Model: "kimi-k3[1m]", Key: "sk-test-4"})
	select {
	case <-m.done:
	case <-time.After(10 * time.Second):
		t.Fatalf("heya never started: %+v", m.guide.Snapshot())
	}
	s := m.guide.Snapshot()
	if s.Step != Done || s.Error != "" || !s.API || s.Signed[Claude] || s.Via != strings.TrimPrefix(r.URL, "http://") || !s.Have["claude"] {
		t.Fatalf("done without a sign-in: %+v", s)
	}
	args, _ := os.ReadFile(filepath.Join(m.home, ".init-args"))
	key, _ := os.ReadFile(filepath.Join(m.home, ".init-key"))
	if want := "--api-base\n" + r.URL + "\n--model\nkimi-k3[1m]\n--small-model\nkimi-k3[1m]\n--api-key-stdin\n"; !strings.Contains(string(args), want) || strings.Contains(string(args), "sk-test-4") {
		t.Fatalf("heya init's words: %q", args)
	}
	if string(key) != "sk-test-4\n" {
		t.Fatalf("the key on its input: %q", key)
	}
	data, _ := os.ReadFile(filepath.Join(m.home, ".claude.json"))
	if !strings.Contains(string(data), `"hasCompletedOnboarding": true`) {
		t.Fatalf("Claude Code's first screens marked seen: %s", data)
	}
	if !configAPI(m.home) {
		t.Fatal("heya's config has the API")
	}
}

func TestGuideKeepsToAnAPIHeyaIsSetUpWith(t *testing.T) {
	m := newMac(t, "Applications")
	write(t, filepath.Join(m.home, ".heya", "config.json"), `{"accounts":{"main":{"kind":"api"}},"agent":{"kind":"codex","account":"main"},"app":{"port":`+os.Getenv("FAKE_PORT")+`}}`, 0o600)
	m.guide.Begin(context.Background())
	select {
	case <-m.done:
	case <-time.After(10 * time.Second):
		t.Fatalf("heya never started: %+v", m.guide.Snapshot())
	}
	if s := m.guide.Snapshot(); s.Agent != Codex || !s.API || !s.FixedAPI || s.Signed[Codex] || s.Error != "" {
		t.Fatalf("started without a sign-in or a new key: %+v", s)
	}
	if _, err := os.Stat(filepath.Join(m.home, ".init-args")); err == nil {
		t.Fatal("the config there was kept")
	}
}

func TestGuideRetriesARelayThatFailedWithTheSameChoice(t *testing.T) {
	m := newMac(t, "Applications")
	r := newRelay(t)
	r.answer("/v1/responses", 401, `{"error":{"message":"bad key"}}`)
	ctx := context.Background()
	m.guide.Begin(ctx)
	m.until("waits for a choice", func(s Snapshot) bool { return s.Step == Choose })
	m.guide.ChooseAPI(ctx, APIChoice{Agent: Codex, BaseURL: r.URL + "/v1", Model: "gpt-test", Key: "sk-test-5"})
	s := m.until("stops", func(s Snapshot) bool { return s.Error != "" && !s.Running })
	if s.Step != Choose || !strings.Contains(s.Error, "密钥不对") || s.Have["codex"] {
		t.Fatalf("stopped before installing: %+v", s)
	}
	r.answer("/v1/responses", 200, `{"id":"resp_1","object":"response","status":"completed","output":[]}`)
	m.guide.Retry(ctx)
	select {
	case <-m.done:
	case <-time.After(10 * time.Second):
		t.Fatalf("heya never started: %+v", m.guide.Snapshot())
	}
	if key, _ := os.ReadFile(filepath.Join(m.home, ".init-key")); string(key) != "sk-test-5\n" {
		t.Fatalf("the same key: %q", key)
	}
}

func TestEchoesFindsTheKeyHoweverItIsWritten(t *testing.T) {
	for _, c := range []struct {
		text, key string
		want      bool
	}{
		{"bad key sk-123", "sk-123", true},
		{`bad key \u0073k-123`, "sk-123", true},
		{`{\"m\":\"\\u0073k-123\"}`, "sk-123", true},
		{"bad key sk-1\n23", "sk-123", true},
		{`bad sk-\uD83D\uDE00-1`, "sk-😀-1", true},
		{`bad \token-1`, "token-1", true},
		// Only one reading on the way has it: \t, read once more, is a tab.
		{`\u005c\u0074oken-1`, "token-1", true},
		{"bad key sk-12…", "sk-123", false},
		// Half the key or more, as a service cutting it short says it back.
		{"invalid api key sk-test-1234…", "sk-test-1234567890", true},
		{"Incorrect API key provided: sk-proj-****abcd", "sk-proj-" + strings.Repeat("x", 40) + "abcd", false},
		{"no key", "", false},
		// Written over more times than are read: it may, so it counts.
		{strings.Repeat(`\`, 512) + "u0073k-1", "sk-1", true},
		{strings.Repeat(`\`, 512) + "x", "sk-1", true},
		// Read through on the last of them: settled.
		{"quota exceeded " + strings.Repeat(`\`, 256) + "x", "sk-test-1", false},
		{`C:\\Users\\name`, "sk-1", false},
	} {
		if got := echoes(c.text, c.key); got != c.want {
			t.Errorf("echoes(%q, %q) = %v, want %v", c.text, c.key, got, c.want)
		}
	}
}

func TestUnescapeReadsWhatJSONWritesWithABackslash(t *testing.T) {
	for _, c := range []struct{ text, want string }{
		{`\u0073k-1`, "sk-1"},
		{`a\/b \"c\" d\\e`, `a/b "c" d\e`},
		{`\\u0073k-1`, `\u0073k-1`},
		{`line\nnext`, "line\nnext"},
		{`\uD83D\uDE00`, "😀"},
		{`\uD83D alone`, "\uFFFD alone"},
		{`not \x one`, `not \x one`},
		{`cut \u00`, `cut \u00`},
	} {
		if got := unescape(c.text); got != c.want {
			t.Errorf("unescape(%q) = %q, want %q", c.text, got, c.want)
		}
	}
	if got, settled := readings(`\\\\u0073k-1`); len(got) != 4 || got[3] != "sk-1" || !settled {
		t.Errorf("readings of JSON inside JSON: %q %v", got, settled)
	}
	if got, settled := readings("plain"); len(got) != 1 || !settled {
		t.Errorf("readings of plain text: %q %v", got, settled)
	}
}

// An answer that is not HTTP at all, the key in its status line: what went
// wrong quotes it, and is not shown (codex-sol).
func TestCheckShowsNoKeyFromAnAnswerThatIsNotHTTP(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			_, _ = conn.Read(make([]byte, 4096))
			_, _ = conn.Write([]byte("HTTP/1.1 sk-test-1234567890\r\n\r\n"))
			conn.Close()
		}
	}()
	got, said := check(context.Background(), Claude, "http://"+listener.Addr().String(), "", "sk-test-1234567890")
	if got != unreachable || strings.Contains(said, "sk-test-1234") {
		t.Fatalf("not HTTP: %v %q", got, said)
	}
}

func TestConnectTakesOnlyKeysOfLettersDigitsAndSigns(t *testing.T) {
	g := &Guide{}
	for _, key := range []string{"sk-test 1", "sk-test-１", "sk-测试", "sk-\x7f1"} {
		if _, err := g.connect(context.Background(), APIChoice{Agent: Claude, BaseURL: "http://127.0.0.1:1", Key: key}); err == nil || !strings.Contains(err.Error(), "重新复制") {
			t.Errorf("%q: %v", key, err)
		}
	}
}

// pi: a relay's address and a model, checked with Chat Completions, the way
// pi's openai-completions provider asks; no Codex or Claude Code headers.
func TestConnectAPIForPi(t *testing.T) {
	r := newRelay(t)
	ctx := context.Background()
	r.answer("/v1/chat/completions", 200, `{"id":"c1","object":"chat.completion","choices":[{"index":0,"message":{"role":"assistant","content":"OK"}}]}`)
	got, err := ConnectAPI(ctx, APIChoice{Agent: Pi, BaseURL: r.URL, Model: "deepseek-flash", Key: "sk-test-pi"}, func(string) {})
	if err != nil || got.BaseURL != r.URL+"/v1" || got.Model != "deepseek-flash" {
		t.Fatalf("ConnectAPI = %+v, %v", got, err)
	}
	req, body := r.seen[len(r.seen)-1], r.bodies[len(r.bodies)-1]
	if req.Header.Get("Authorization") != "Bearer sk-test-pi" || req.Header.Get("X-Api-Key") != "" || req.Header.Get("Originator") != "" || body["model"] != "deepseek-flash" {
		t.Fatalf("pi check sent %v %v", req.Header, body)
	}
	for _, c := range []APIChoice{{Agent: Pi, BaseURL: r.URL, Key: "sk-test-pi"}, {Agent: Pi, Provider: "deepseek", Model: "deepseek-flash", Key: "sk-test-pi"}} {
		if _, err := ConnectAPI(ctx, c, func(string) {}); err == nil || !strings.Contains(err.Error(), "pi") {
			t.Fatalf("%+v: want the model-and-address refusal, got %v", c, err)
		}
	}
	r.answer("/v1/chat/completions", 200, messageOK)
	if v, _ := check(ctx, Pi, r.URL+"/v1", "deepseek-flash", "sk-test-pi"); v != failed {
		t.Fatalf("a Messages answer to pi's check = %v, want failed", v)
	}
}

func TestAccountModelRequiredAndFallsBackToProbedModel(t *testing.T) {
	for _, agent := range []Agent{Claude, Codex, Pi} {
		if (APIChoice{Agent: agent, Model: "  "}).HasAccountModel() {
			t.Fatalf("%s accepted a blank relay model", agent)
		}
		if !(APIChoice{Agent: agent, Model: "gpt-test"}).HasAccountModel() {
			t.Fatalf("%s refused a named relay model", agent)
		}
	}
	if !(APIChoice{Agent: Claude, Provider: "kimi"}).HasAccountModel() {
		t.Fatal("the preset already carries a model")
	}
	if got := (APIResult{Model: "gpt-base", SmallModel: "gpt-small"}).AccountModel(); got != "gpt-small" {
		t.Fatal(got)
	}
	if got := (APIResult{Model: " gpt-base ", SmallModel: "  "}).AccountModel(); got != "gpt-base" {
		t.Fatal(got)
	}
}
