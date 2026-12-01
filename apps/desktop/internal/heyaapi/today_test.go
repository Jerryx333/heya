package heyaapi

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestTodayRequest(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		verifyRequest(t, r, &key.PublicKey)
		if r.Method != "GET" || r.URL.RequestURI() != "/app/today" {
			t.Errorf("request %s %s", r.Method, r.URL.RequestURI())
		}
		io.WriteString(w, `{"updatedAt":42,"from":1,"to":42,"rings":[{"key":"heya","name":"Heya","cells":[1.5],"wait":[2.5],"tasks":[[1124]]}],"levels":[1,2,3],"busiest":null,"heya":{"workMs":1.5,"waitAgentMs":2,"waitApprovalMs":2.5,"tasks":[1124],"main":true},"agents":[{"key":"codex","name":"Codex","ms":4.5,"runs":2,"running":1}],"results":{"done":1,"partial":2,"notStarted":3,"unknown":4,"running":5,"reasons":{"quota":1,"network":1,"other":1}},"complete":false,"issues":["source-unreadable"],"machines":[{"name":"Test Mac","ok":false,"asOf":42}]}`)
	}))
	defer server.Close()
	v, err := newSignedClient(t, server, NewSigner(key)).Today(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if v.Complete || v.Busiest != nil || v.UpdatedAt != 42 || v.Rings[0].Cells[0] != 1.5 || v.Rings[0].Wait[0] != 2.5 || v.Rings[0].Tasks[0][0] != 1124 || !v.Heya.Main || v.Agents[0].Running != 1 || v.Results.Unknown != 4 || v.Machines[0].AsOf != 42 {
		t.Fatalf("unexpected view: %+v", v)
	}
}
