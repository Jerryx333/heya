package appstate

// Task messages the owner sent from Heya: kept per clientId until the task
// shows them, so a failed send can be retried or put back.

import (
	"context"
	"errors"
	"heya/apps/desktop/locales"
	"slices"

	"heya/apps/desktop/internal/heyaapi"
)

// BeginTaskReply checks the owner's words to a running or idle task, answering
// one report by its Ref, or only quote, the part of it the owner
// selected; an empty reply answers none. It keeps them as on their way
// at once, under a clientId kept for a retry so the task takes them at most
// once, and lets the box let go of them before heya answers (「先发送
// 成功，然后 loading」); DeliverTaskMessage sends them.
func (s *State) BeginTaskReply(taskID int64, text, reply, quote, source string, attachments ...string) (string, error) {
	if err := s.CheckMessage(text, attachments); err != nil {
		return "", err
	}
	clientID, err := heyaapi.NewClientID()
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	s.taskMessages = append(s.taskMessages, taskMessage{taskID: taskID, clientID: clientID, text: text, reply: reply,
		quote: quote, source: source, attachments: attachments, at: s.nowMillis(), sending: true})
	s.mu.Unlock()
	s.changed()
	return clientID, nil
}

// RetryTaskMessage sends words that failed again with their clientId.
func (s *State) RetryTaskMessage(ctx context.Context, clientID string) error {
	s.mu.Lock()
	i := s.taskMessageAt(clientID)
	// Not while other words to the task are on their way: it takes them in order.
	if i < 0 || s.taskMessages[i].err == "" || slices.ContainsFunc(s.taskMessages, func(m taskMessage) bool {
		return m.taskID == s.taskMessages[i].taskID && m.sending
	}) {
		s.mu.Unlock()
		return nil
	}
	s.taskMessages[i].err, s.taskMessages[i].sending = "", true
	s.mu.Unlock()
	s.changed()
	return s.DeliverTaskMessage(ctx, clientID)
}

// DeliverTaskMessage posts words BeginTaskReply kept. Taken, they show as
// Sent until the task's page has them; refused, as failed, for Retry.
func (s *State) DeliverTaskMessage(ctx context.Context, clientID string) error {
	s.mu.Lock()
	i := s.taskMessageAt(clientID)
	if i < 0 || !s.taskMessages[i].sending || s.taskMessages[i].sent {
		s.mu.Unlock()
		return nil
	}
	m := s.taskMessages[i]
	s.mu.Unlock()
	err := errors.New(locales.ActionNotConnected())
	if api := s.currentAPI(); api != nil {
		_, err = api.SendTaskMessage(ctx, m.taskID, clientID, m.text, m.reply, m.quote, m.source, m.attachments...)
	}
	s.mu.Lock()
	if i := s.taskMessageAt(clientID); i >= 0 {
		s.taskMessages[i].sending = false
		if err != nil {
			s.taskMessages[i].err = keepError("describe", err)
		} else {
			s.taskSends++
			s.taskMessages[i].sent, s.taskMessages[i].sentSeq = true, s.taskSends
		}
	}
	s.mu.Unlock()
	s.changed()
	if err == nil {
		// A slow refresh must not hold anything up (: the list took 21 s).
		go func() {
			s.RefreshTask(ctx, m.taskID)
			s.RefreshTasks(ctx)
		}()
	}
	return err
}

// DiscardTaskMessage drops words that failed and returns them, for the box.
func (s *State) DiscardTaskMessage(clientID string) (TaskMessage, bool) {
	s.mu.Lock()
	i := s.taskMessageAt(clientID)
	if i < 0 || s.taskMessages[i].err == "" {
		s.mu.Unlock()
		return TaskMessage{}, false
	}
	m := s.taskMessages[i].view()
	s.taskMessages = slices.Delete(s.taskMessages, i, i+1)
	s.mu.Unlock()
	s.changed()
	return m, true
}

func (s *State) taskMessageAt(clientID string) int {
	return slices.IndexFunc(s.taskMessages, func(m taskMessage) bool { return m.clientID == clientID })
}

type taskMessage struct {
	source                       string
	taskID                       int64
	clientID, text, reply, quote string
	attachments                  []string
	at, sentSeq                  int64
	sending, sent                bool
	err                          string
}

func (m taskMessage) view() TaskMessage {
	return TaskMessage{ClientID: m.clientID, Text: m.text, Reply: m.reply, Quote: m.quote, Attachments: m.attachments,
		At: m.at, Sending: m.sending, Sent: m.sent, Error: localized(m.err)}
}

// TaskMessage is the owner's words to a task between its box and its page:
// on their way, taken by heya, or failed with why.
type TaskMessage struct {
	ClientID    string
	Text        string
	Reply       string
	Quote       string
	Attachments []string
	At          int64
	Sending     bool
	Sent        bool
	Error       string
}

// TaskMessages are the words between task taskID's box and its page, oldest first.
func (s *State) TaskMessages(taskID int64) []TaskMessage {
	s.mu.Lock()
	defer s.mu.Unlock()
	var messages []TaskMessage
	for _, m := range s.taskMessages {
		if m.taskID == taskID {
			messages = append(messages, m.view())
		}
	}
	return messages
}

// TaskSending reports whether words to task taskID are on their way: the
// next waits for them, so the task takes them in order.
func (s *State) TaskSending(taskID int64) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.ContainsFunc(s.taskMessages, func(m taskMessage) bool { return m.taskID == taskID && m.sending })
}
