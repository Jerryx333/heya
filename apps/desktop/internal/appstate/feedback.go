package appstate

import (
	"context"
	"encoding/json"
	"slices"

	"heya/apps/desktop/internal/heyaapi"
)

// AI-drafted feedback on Heya for friends (decided): heya's
// `feedback` frame lists the drafts waiting on the friend, whose card says
// sent or dismissed. Only a heya run from Heya's engine sends the frame; the
// card is the friends' build's alone (ui_feedback_card.go).

// feedbackAPI is what the card calls; an API without it (a test's) settles
// nothing.
type feedbackAPI interface {
	SettleFeedback(ctx context.Context, id int64, status string) error
}

func (s *State) feedbackFrame(data []byte) {
	var frame heyaapi.FeedbackFrame
	if json.Unmarshal(data, &frame) != nil {
		return
	}
	s.mu.Lock()
	s.feedback = frame.Drafts
	s.mu.Unlock()
	s.changed()
}

// FeedbackDrafts are the drafts waiting on the friend, oldest first.
func (s *State) FeedbackDrafts() []heyaapi.FeedbackDraft {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.feedback)
}

// SettleFeedback tells heya a draft went ("sent") or not ("dismissed"); once
// heya took it, the draft leaves at once, not at the next frame.
func (s *State) SettleFeedback(ctx context.Context, id int64, status string) error {
	api, ok := s.currentAPI().(feedbackAPI)
	if !ok {
		return nil
	}
	if err := api.SettleFeedback(ctx, id, status); err != nil {
		return err
	}
	s.mu.Lock()
	s.feedback = slices.DeleteFunc(slices.Clone(s.feedback), func(d heyaapi.FeedbackDraft) bool { return d.ID == id })
	s.mu.Unlock()
	s.changed()
	return nil
}
