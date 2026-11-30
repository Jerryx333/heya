package heyaapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The owner's words answering one report: its ref goes with them, a
// timeline names what the words answered, and a report gone is a 409 reply.
func TestTaskReply(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	var replies []string
	var sources []string
	gone := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := verifyRequest(t, r, &key.PublicKey)
		switch r.Method + " " + r.URL.Path {
		case "GET /api/tasks/3":
			fmt.Fprint(w, `{"task":{"id":3,"title":"任务","status":"idle","createdAt":1},"timeline":[{"kind":"report","ref":"report:r1","at":3000,"text":"改好了"},{"kind":"owner","at":4000,"text":"发布吧","reply":{"ref":"report:r1","kind":"report","at":3000,"text":"改好了"}}]}`)
		case "POST /api/tasks/3/messages":
			var message map[string]any
			if err := json.Unmarshal(body, &message); err != nil {
				t.Error(err)
			}
			reply, _ := message["reply"].(string)
			if quote, _ := message["quote"].(string); quote != "" {
				reply += "|" + quote
			}
			replies = append(replies, reply)
			source, _ := message["source"].(string)
			sources = append(sources, source)
			if gone {
				w.WriteHeader(409)
				fmt.Fprint(w, `{"error":"reply"}`)
				return
			}
			fmt.Fprintf(w, `{"requestId":"app:%s"}`, message["clientId"])
		default:
			t.Error("unexpected request")
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	client := newSignedClient(t, server, NewSigner(key))
	detail, err := client.Task(context.Background(), 3)
	if err != nil {
		t.Fatal(err)
	}
	if detail.Timeline[0].Ref != "report:r1" || detail.Timeline[1].Reply == nil || *detail.Timeline[1].Reply != (TaskReply{Ref: "report:r1", Kind: "report", At: 3000, Text: "改好了"}) {
		t.Fatalf("timeline: %+v", detail.Timeline)
	}
	if _, err := client.SendTaskMessage(context.Background(), 3, attachmentTestClientID, "好", "report:r1", "改好", "composer"); err != nil {
		t.Fatal(err)
	}
	if _, err := client.SendTaskMessage(context.Background(), 3, attachmentTestClientID, "不带", "", "", "action"); err != nil {
		t.Fatal(err)
	}
	gone = true
	_, err = client.SendTaskMessage(context.Background(), 3, attachmentTestClientID, "晚了", "review:9", "", "composer")
	var failure *Error
	if !errors.As(err, &failure) || failure.Status != 409 || failure.Code != "reply" {
		t.Fatalf("gone: %v", err)
	}
	if fmt.Sprint(replies) != "[report:r1|改好  review:9]" {
		t.Fatalf("replies sent: %q", replies)
	}
	if strings.Join(sources, ",") != "composer,action,composer" {
		t.Fatalf("sources: %v", sources)
	}
}

func TestTaskSafeguardedConflict(t *testing.T) {
	_, err := taskConflict([]byte(`{"error":"task-safeguarded","safeguardCyber":true,"note":"server text"}`))
	var failure *Error
	if !errors.As(err, &failure) || failure.Status != 409 || failure.Code != "task-safeguarded" || !failure.SafeguardCyber {
		t.Fatalf("safeguarded: %v", err)
	}
	if strings.Contains(err.Error(), "server text") {
		t.Fatal("the server's response body leaked into the error")
	}
}
