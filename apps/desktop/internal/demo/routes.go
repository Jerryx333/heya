//go:build js && wasm

package demo

import (
	"crypto/sha256"
	"fmt"
	"strconv"
	"strings"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// route answers one request under s.mu: its status, the value to send (nil
// for none, raw for bytes) and whether the world changed. A request no case
// answers is 404 with nil, which Missing records.
func (s *Server) route(q req) (int, any, bool) {
	w, now := s.w, s.now()
	get, post := q.Method == "GET", q.Method == "POST"
	switch {
	case (get || post) && q.Path == "/api/settings/switches":
		w.switches.Machine = "Demo Mac"
		if post {
			var patch struct {
				AutopilotDefault *bool `json:"autopilotDefault"`
				Handsoff         *bool `json:"handsoff"`
				PrivacyMask      *bool `json:"privacyMask"`
			}
			if !q.decode(&patch) {
				return 400, map[string]string{"error": "invalid"}, false
			}
			if patch.AutopilotDefault != nil {
				w.switches.AutopilotDefault = *patch.AutopilotDefault
			}
			if patch.Handsoff != nil {
				w.switches.Handsoff = *patch.Handsoff
			}
			if patch.PrivacyMask != nil {
				w.switches.PrivacyMask = *patch.PrivacyMask
			}
		}
		return 200, w.switches, post
	case (get || q.Method == "PUT") && (q.Path == "/api/settings/call-name" || q.Path == "/api/settings/habits"):
		w.personal.Base = fmt.Sprintf("%x", sha256.Sum256([]byte(w.personal.Text)))
		if q.Method == "PUT" {
			var value heyaapi.PersonalSettings
			if !q.decode(&value) {
				return 400, map[string]string{"error": "invalid"}, false
			}
			if q.Path == "/api/settings/habits" {
				if value.Base != w.personal.Base {
					return 409, map[string]string{"error": "habits-changed"}, false
				}
				w.personal.Text = value.Text
				w.personal.Base = fmt.Sprintf("%x", sha256.Sum256([]byte(w.personal.Text)))
			} else {
				w.personal.CallName = value.CallName
			}
		}
		return 200, w.personal, false
	case get && q.Path == "/api/status":
		return 200, map[string]any{"apiMajor": heyaapi.APIMajor}, false
	case get && q.Path == "/api/me":
		return 200, heyaapi.MeResponse{DeviceID: "demo-device", Name: demoDevice, Fingerprint: "demo", Status: "active"}, false
	case get && q.Path == "/api/pending":
		return 200, w.pending(), false
	case get && q.Path == "/api/history":
		return 200, heyaapi.HistoryPage{Events: append([]heyaapi.Event{}, w.events...), Watermark: w.lastEvent()}, false
	case get && q.Path == "/api/tasks":
		return 200, w.list(), false
	case post && q.Path == "/api/tasks":
		var r heyaapi.CreateTaskRequest
		if !q.decode(&r) || strings.TrimSpace(r.Prompt) == "" {
			return 400, map[string]string{"error": "invalid"}, false
		}
		t := w.start(now, r)
		return 200, heyaapi.CreateTaskResponse{ID: t.t.ID}, true
	case get && q.Path == "/api/tasks/dirs":
		return 200, heyaapi.TaskDirsResponse{Dirs: []string{demoHome + "/Documents", demoHome + "/Downloads"}}, false
	case get && q.Path == "/api/tasks/lock":
		return 200, heyaapi.TaskLockOptions{Makers: []heyaapi.TaskLockChoice{}, Notice: []string{}}, false
	case strings.HasPrefix(q.Path, "/api/tasks/"):
		return s.taskRoute(q)
	case post && strings.HasPrefix(q.Path, "/api/questions/"):
		var a heyaapi.QuestionAnswer
		if !q.decode(&a) {
			return 400, map[string]string{"error": "invalid"}, false
		}
		if !w.answer(now, strings.TrimPrefix(q.Path, "/api/questions/"), a) {
			return 409, map[string]string{"error": "decided", "status": "answered"}, false
		}
		return 200, map[string]string{"status": "answered"}, true
	case post && q.Path == "/api/messages":
		var m struct {
			ClientID string `json:"clientId"`
			Text     string `json:"text"`
		}
		q.decode(&m)
		w.chat(now, m.ClientID, m.Text)
		return 200, heyaapi.SendResponse{RequestID: "m" + strconv.FormatInt(w.lastEvent(), 10)}, true
	case post && q.Path == "/api/doctor":
		var body struct {
			Answer bool `json:"answer"`
		}
		q.decode(&body)
		return 200, heyaapi.DoctorReport{At: now.UTC().Format(time.RFC3339Nano), Version: "0.3.25", Checks: demoDoctor(now, body.Answer)}, false
	case get && q.Path == "/api/outputs":
		return 200, map[string]any{"outputs": w.outputs()}, false
	case get && q.Path == "/api/outputs/file":
		if text, ok := w.files[q.q("path")]; ok {
			return 200, raw{Type: "text/markdown; charset=utf-8", Data: []byte(text)}, false
		}
		return 404, map[string]string{"error": "missing"}, false
	}
	return s.pagesRoute(q)
}

func (s *Server) taskRoute(q req) (int, any, bool) {
	w, now := s.w, s.now()
	rest := strings.TrimPrefix(q.Path, "/api/tasks/")
	idText, action, _ := strings.Cut(rest, "/")
	id, err := strconv.ParseInt(idText, 10, 64)
	if err != nil {
		return 404, nil, false
	}
	t, ok := w.tasks[id]
	if !ok {
		return 404, map[string]string{"error": "no task"}, false
	}
	switch {
	case q.Method == "GET" && action == "orderruns":
		return 200, map[string]any{"runs": []any{}, "notice": "legacy"}, false
	case q.Method == "GET" && action == "":
		d, _ := w.detail(id)
		return 200, d, false
	case q.Method == "POST" && action == "seen":
		var b struct {
			Report string `json:"report"`
		}
		q.decode(&b)
		t.seen = b.Report
		return 204, nil, true
	case q.Method == "POST" && action == "messages":
		var m struct {
			ClientID string `json:"clientId"`
			Text     string `json:"text"`
		}
		if !q.decode(&m) || strings.TrimSpace(m.Text) == "" {
			return 400, map[string]string{"error": "invalid"}, false
		}
		w.follow(now, t, m.Text)
		return 200, heyaapi.SendResponse{RequestID: "t" + strconv.Itoa(len(t.timeline))}, true
	case q.Method == "POST" && (action == "stop" || action == "interrupt"):
		if t.t.Status != "running" {
			return 409, map[string]string{"error": "task-state", "status": t.t.Status}, false
		}
		t.newTurn()
		t.t.Status = "idle"
		t.t.Step = nil
		t.say(now, "heya", texts.stopped)
		return 200, map[string]string{"status": "idle"}, true
	case q.Method == "POST" && action == "done":
		if t.t.Activity == nil || t.t.Activity.Reason != "halfway" {
			return 409, map[string]string{"error": "task-state", "status": t.t.Status}, false
		}
		t.t.Activity = &heyaapi.TaskActivity{Kind: "done"}
		t.t.Column, t.t.ColumnReason, t.t.DisplayState = "done", "done", "done"
		return 200, map[string]string{"status": t.t.Status}, true
	case q.Method == "POST" && action == "close":
		t.newTurn()
		t.t.Status = "closed"
		w.dropCards(id)
		return 200, map[string]string{"status": "closed"}, true
	case q.Method == "POST" && action == "reopen":
		if t.t.Status != "closed" && t.t.Status != "stopped" {
			return 409, map[string]string{"error": "task-state", "status": t.t.Status}, false
		}
		t.newTurn()
		t.t.Status = "idle"
		resumed := true
		return 200, map[string]any{"status": "idle", "resumed": &resumed}, true
	case q.Method == "PUT" && action == "pin":
		var b struct {
			Pinned bool `json:"pinned"`
		}
		q.decode(&b)
		t.t.Pinned = b.Pinned
		return 204, nil, true
	}
	return 404, nil, false
}
