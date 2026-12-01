package heyaapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// TestComputersContract: GET /api/computers decodes as docs/app-api.md
// 「电脑」 says; an agent's ready is true, false or "unknown".
func TestComputersContract(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/api/computers" {
			t.Errorf("unexpected route %s %s", r.Method, r.URL.Path)
		}
		io.WriteString(w, `{"computers":[`+
			`{"id":"d_1","name":"mac-a","mode":"peer","lastOk":1794470000000,"reading":{"receivedAt":1794470000001,"status":{"cores":16,"cpuIdle":0.92,"memFreeMiB":40000,"memTotalMiB":65536,"memPressure":1,"userActive":false,"onBattery":true,"capacity":2,"running":1,"agents":[{"kind":"claude","ready":true},{"kind":"codex","ready":false},{"kind":"claude","ready":"unknown"}],"extra":1}}},`+
			`{"id":"d_2","name":"mac-b","mode":"peer","error":"key-changed"},`+
			`{"id":"d_3","name":"mac-c","mode":"ssh"}]}`)
	}))
	defer server.Close()
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	got, err := newSignedClient(t, server, NewSigner(key)).Computers(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Computers) != 3 {
		t.Fatalf("%+v", got)
	}
	a := got.Computers[0]
	if a.ID != "d_1" || a.Name != "mac-a" || a.Mode != "peer" || a.LastOk != 1794470000000 || a.Reading == nil || a.Reading.ReceivedAt != 1794470000001 {
		t.Fatalf("%+v", a)
	}
	s := a.Reading.Status
	if s.Cores != 16 || s.CPUIdle != 0.92 || s.MemFreeMiB != 40000 || s.MemTotalMiB != 65536 || s.MemPressure != 1 || s.UserActive || !s.OnBattery || s.Capacity == nil || *s.Capacity != 2 || s.Running != 1 {
		t.Fatalf("%+v", s)
	}
	var states []string
	for _, agent := range s.Agents {
		states = append(states, agent.Kind+":"+agent.State())
	}
	if want := "claude:ready codex:not-ready claude:unknown"; strings.Join(states, " ") != want {
		t.Fatalf("%v", states)
	}
	if b := got.Computers[1]; b.Error != "key-changed" || b.Reading != nil {
		t.Fatalf("%+v", b)
	}
	if c := got.Computers[2]; c.Mode != "ssh" || c.Error != "" || c.Reading != nil {
		t.Fatalf("%+v", c)
	}
}

// TestComputersOldHeya: a heya without the route answers 404, which the App
// tells apart.
func TestComputersOldHeya(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(404)
		io.WriteString(w, `{"error":"not-found"}`)
	}))
	defer server.Close()
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	_, err = newSignedClient(t, server, NewSigner(key)).Computers(context.Background())
	var failure *Error
	if !errors.As(err, &failure) || failure.Status != 404 {
		t.Fatalf("%v", err)
	}
}

// TestTaskComputerField: a moved task's row carries computer; a local one has none.
func TestTaskComputerField(t *testing.T) {
	var tasks []Task
	if err := json.Unmarshal([]byte(`[{"id":1,"title":"a","computer":{"name":"mac-a","quiet":true}},{"id":2,"title":"b"}]`), &tasks); err != nil {
		t.Fatal(err)
	}
	if c := tasks[0].Computer; c == nil || c.Name != "mac-a" || !c.Quiet {
		t.Fatalf("%+v", tasks[0].Computer)
	}
	if tasks[1].Computer != nil {
		t.Fatalf("%+v", tasks[1].Computer)
	}
}
