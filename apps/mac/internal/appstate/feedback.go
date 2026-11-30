package appstate

import (
	"context"
	"encoding/json"
	"slices"

	"pal/apps/mac/internal/palapi"
)

// AI-drafted feedback on Heya for friends (decided): pal's
// `feedback` frame lists the drafts waiting on the friend, whose card says
// sent or dismissed. Only a pal run from Heya's engine sends the frame; the
// card is the friends' build's alone (ui_feedback_card.go).

// feedbackAPI is what the card calls; an API without it (a test's) settles
// nothing.
type feedbackAPI interface {
	SettleFeedback(ctx context.Context, id int64, status string) error
}

func (s *State) feedbackFrame(data []byte) {
	var frame palapi.FeedbackFrame
	if json.Unmarshal(data, &frame) != nil {
		return
	}
	s.mu.Lock()
	s.feedback = frame.Drafts
	s.mu.Unlock()
	s.changed()
}

// FeedbackDrafts are the drafts waiting on the friend, oldest first.
func (s *State) FeedbackDrafts() []palapi.FeedbackDraft {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.feedback)
}

// SettleFeedback tells pal a draft went ("sent") or not ("dismissed"); once
// pal took it, the draft leaves at once, not at the next frame.
func (s *State) SettleFeedback(ctx context.Context, id int64, status string) error {
	api, ok := s.currentAPI().(feedbackAPI)
	if !ok {
		return nil
	}
	if err := api.SettleFeedback(ctx, id, status); err != nil {
		return err
	}
	s.mu.Lock()
	s.feedback = slices.DeleteFunc(slices.Clone(s.feedback), func(d palapi.FeedbackDraft) bool { return d.ID == id })
	s.mu.Unlock()
	s.changed()
	return nil
}
