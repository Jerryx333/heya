//go:build js && wasm

package demo

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

// demoReply is one request answered by the demo's heya, as the App's client
// would send it; nothing listens on a port (AGENTS.md wants heyaDemoMissing()
// empty, so every request the Agent page can make must be registered).
func demoReply(t *testing.T, s *Server, method, path, body string) (int, []byte) {
	t.Helper()
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		request.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, request)
	return rec.Code, rec.Body.Bytes()
}

func demoDecode[T any](t *testing.T, data []byte) T {
	t.Helper()
	var out T
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatalf("decode %s: %v", data, err)
	}
	return out
}

func demoAIs(t *testing.T, s *Server) heyaapi.AIs {
	t.Helper()
	status, body := demoReply(t, s, "GET", "/app/ais", "")
	if status != 200 {
		t.Fatalf("GET /app/ais = %d %s", status, body)
	}
	return demoDecode[heyaapi.AIs](t, body)
}

// TestAgentModelRoutesAnswerInMemory: the Agent page's claude model row
// carries its default tier and the chat action. Each request they send must
// be answered here, in memory, with the real backend's reply shape, so the
// demo's missing table stays empty and the page reads back its own changes.
func TestAgentModelRoutesAnswerInMemory(t *testing.T) {
	s := New(Options{})

	ais := demoAIs(t, s)
	if len(ais.Sources) != 1 || ais.Sources[0].ID != demoAISource {
		t.Fatalf("GET /app/ais = %+v", ais.Sources)
	}
	// The page shows the source the agent page pairs with (agent id + "/" +
	// account id), so the demo's seed must line up.
	status, body := demoReply(t, s, "GET", "/app/agents", "")
	if status != 200 {
		t.Fatalf("GET /app/agents = %d %s", status, body)
	}
	page := demoDecode[heyaapi.AgentsPage](t, body)
	if len(page.Agents) == 0 || len(page.Agents[0].Accounts) == 0 || page.Agents[0].ID+"/"+page.Agents[0].Accounts[0].ID != ais.Sources[0].ID {
		t.Fatalf("agents %+v do not pair with source %q", page.Agents, ais.Sources[0].ID)
	}

	// The default tier: PUT /api/seats/model, then GET /api/seats reads it back.
	status, body = demoReply(t, s, "PUT", "/api/seats/model", `{"name":"claude","model":"opus","effort":""}`)
	if status != 200 {
		t.Fatalf("PUT /api/seats/model = %d %s", status, body)
	}
	set := demoDecode[heyaapi.SeatModelResponse](t, body)
	if set.Name != "claude" || set.Model != "opus" || set.Effort != "" {
		t.Fatalf("PUT /api/seats/model = %s", body)
	}
	status, body = demoReply(t, s, "GET", "/api/seats", "")
	if status != 200 {
		t.Fatalf("GET /api/seats = %d %s", status, body)
	}
	seats := demoDecode[heyaapi.SeatsResponse](t, body)
	found := false
	for _, seat := range seats.Seats {
		if seat.Name != "claude" {
			continue
		}
		found = true
		if seat.Model == nil || *seat.Model != "opus" || seat.Effort == nil || *seat.Effort != "" {
			t.Fatalf("seat read back model=%v effort=%v", seat.Model, seat.Effort)
		}
	}
	if !found {
		t.Fatalf("GET /api/seats lost the claude seat: %+v", seats.Seats)
	}
	for _, bad := range []string{
		`{"name":"gone","model":"x","effort":""}`,
		`{"name":"claude","model":"opus"}`,
		`{"name":"claude","model":1,"effort":""}`,
		`{"name":"claude","model":"opus","effort":"","extra":true}`,
	} {
		if status, _ := demoReply(t, s, "PUT", "/api/seats/model", bad); status != 400 {
			t.Fatalf("%s = %d, want 400", bad, status)
		}
	}

	// 用作聊天 sends the seat hand-over as a normal message.
	status, body = demoReply(t, s, "POST", "/api/messages", `{"clientId":"demo-chat","text":"/seat claude"}`)
	if status != 200 {
		t.Fatalf("POST /api/messages = %d %s", status, body)
	}

	if missing := s.Missing(); len(missing) != 0 {
		t.Fatalf("requests no demo route answered: %v", missing)
	}
}

// The demo answers provider reads and refuses local-only writes.
func TestProvidersRoutesAnswer(t *testing.T) {
	s := New(Options{})
	status, body := demoReply(t, s, "GET", "/api/ai/providers", "")
	if list := demoDecode[heyaapi.AIProviders](t, body); status != 200 || list.Unreadable || len(list.Providers) != 0 {
		t.Fatalf("GET /api/ai/providers = %d %s", status, body)
	}
	// 用量 ( 第⑤步): answered, empty.
	status, body = demoReply(t, s, "GET", "/app/usage", "")
	if usage := demoDecode[heyaapi.AppUsage](t, body); status != 200 || len(usage.Accounts) != 0 || len(usage.Balances) != 0 {
		t.Fatalf("GET /app/usage = %d %s", status, body)
	}
	// 添加供应商：预设可读，写操作只限本机。
	if status, body = demoReply(t, s, "GET", "/api/ai/presets", ""); status != 200 || !strings.Contains(string(body), `"groups"`) {
		t.Fatalf("GET /api/ai/presets = %d %s", status, body)
	}
	for _, path := range []string{"/api/ai/providers", "/api/ai/providers/migrate", "/api/ai/providers/example/sync-keep", "/api/ai/providers/example/sync-delete"} {
		if status, body = demoReply(t, s, "POST", path, "{}"); status != 403 || !strings.Contains(string(body), "local-only") {
			t.Fatalf("POST %s = %d %s", path, status, body)
		}
	}
}
