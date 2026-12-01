package heyaapi

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
)

// The queue bar's three calls: their paths and methods, a withdrawal's
// text and images, and 409 sent as ErrAlreadySent.
func TestQueueCalls(t *testing.T) {
	var calls []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.Method+" "+r.URL.Path)
		switch r.URL.Path {
		case "/api/queue/41":
			io.WriteString(w, `{"status":"withdrawn","text":"全文","attachments":["a1"]}`)
		case "/api/queue/42/now":
			io.WriteString(w, `{"status":"sending"}`)
		case "/api/tasks/7/interrupt":
			io.WriteString(w, `{"status":"idle"}`)
		default:
			w.WriteHeader(http.StatusConflict)
			io.WriteString(w, `{"error":"sent"}`)
		}
	}))
	defer server.Close()
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client, ctx := newSignedClient(t, server, NewSigner(key)), context.Background()
	got, err := client.Withdraw(ctx, 41)
	if err != nil || !reflect.DeepEqual(got, Withdrawn{Text: "全文", Attachments: []string{"a1"}}) {
		t.Errorf("withdraw %+v, %v", got, err)
	}
	if err := client.SendNow(ctx, 42); err != nil {
		t.Errorf("send now: %v", err)
	}
	if result, err := client.InterruptTask(ctx, 7); err != nil || result.Status != "idle" {
		t.Errorf("interrupt %+v, %v", result, err)
	}
	if _, err := client.Withdraw(ctx, 43); !errors.Is(err, ErrAlreadySent) {
		t.Errorf("a message that went in: %v", err)
	}
	if err := client.SendNow(ctx, 0); !errors.Is(err, ErrBadRequest) {
		t.Errorf("id 0: %v", err)
	}
	want := []string{"DELETE /api/queue/41", "POST /api/queue/42/now", "POST /api/tasks/7/interrupt", "DELETE /api/queue/43"}
	if !reflect.DeepEqual(calls, want) {
		t.Errorf("calls %q", calls)
	}
}

func TestQueueTaskView(t *testing.T) {
	q := Queue{Tasks: map[string]QueueView{"7": {Paused: true}}}
	if !q.Task(7).Paused || q.Task(8).Paused {
		t.Errorf("views %+v / %+v", q.Task(7), q.Task(8))
	}
}

// An undone turn gives its images and files back with the words, as a withdrawal does.
func TestUndoTaskGivesBackAttachments(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/tasks/9/undo" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		io.WriteString(w, `{"status":"idle","text":"原话","attachments":["img"],"files":[{"id":"doc","name":"a.pdf","size":3}]}`)
	}))
	defer server.Close()
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	client := newSignedClient(t, server, NewSigner(key))
	got, err := client.UndoTask(context.Background(), 9, TaskUndo{Supported: true, Request: "r", Revision: "v"})
	want := Withdrawn{Text: "原话", Attachments: []string{"img"}, Files: []FileInfo{{ID: "doc", Name: "a.pdf", Size: 3}}}
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Errorf("undo %+v, %v", got, err)
	}
}
