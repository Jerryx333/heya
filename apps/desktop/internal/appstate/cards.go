package appstate

import (
	"context"
	"errors"
	"heya/apps/desktop/locales"
	"strings"
	"unicode/utf8"

	"heya/apps/desktop/internal/heyaapi"
)

// Approve approves an approval card.
func (s *State) Approve(ctx context.Context, id string) error {
	return s.answerApproval(ctx, id, true, "")
}

// Reject rejects an approval card, with an optional reason.
func (s *State) Reject(ctx context.Context, id, reason string) error {
	reason = strings.TrimSpace(reason)
	if utf8.RuneCountInString(reason) > maxReason {
		message := locales.CardsReasonLimit(maxReason)
		s.updateCard(id, -1, func(card *Card) { card.Error = message })
		return errors.New(message)
	}
	return s.answerApproval(ctx, id, false, reason)
}

func (s *State) answerApproval(ctx context.Context, id string, approve bool, reason string) error {
	api := s.currentAPI()
	if api == nil {
		message := locales.ActionNotConnected()
		s.updateCard(id, -1, func(card *Card) { card.Error = message })
		return errors.New(message)
	}
	s.markCard(id, -1, nil)
	var result heyaapi.CardResult
	var err error
	if approve {
		result, err = api.Approve(ctx, id)
	} else {
		result, err = api.Reject(ctx, id, reason)
	}
	if err != nil {
		return s.markCard(id, -1, err)
	}
	s.updateCard(id, -1, func(card *Card) {
		card.Submitting = false
		card.Status = result.Status
		card.StatusText = result.Text
	})
	if !result.Conflict {
		s.removeCard(id, -1)
	}
	s.changed()
	s.RefreshPending(ctx)
	return nil
}

// AnswerQuestion answers one sub-question. The answer is a selection, text
// of the owner's own, or a plan's approve / changes.
func (s *State) AnswerQuestion(ctx context.Context, id string, index int, answer heyaapi.QuestionAnswer) error {
	if utf8.RuneCountInString(answer.Text) > maxAnswer {
		return errors.New(locales.CardsAnswerLimit(maxAnswer))
	}
	api := s.currentAPI()
	if api == nil {
		return errors.New(locales.ActionNotConnected())
	}
	s.markCard(id, index, nil)
	result, err := api.AnswerQuestion(ctx, id, answer)
	if err != nil {
		return s.markCard(id, index, err)
	}
	s.updateCard(id, index, func(card *Card) {
		card.Submitting = false
		card.Status = result.Status
		card.StatusText = result.Text
		if result.Status == "answered" {
			card.Answered = true
		}
	})
	s.changed()
	s.RefreshPending(ctx)
	return nil
}

// markCard shows a card as submitting (err nil) or as failed with err,
// which it returns.
func (s *State) markCard(id string, index int, err error) error {
	s.updateCard(id, index, func(card *Card) {
		card.Submitting = err == nil
		card.Error = ""
		if err != nil {
			card.Error = keepError("describe", err)
		}
	})
	return err
}

func (s *State) updateCard(id string, index int, change func(*Card)) {
	s.mu.Lock()
	cards := make([]Card, len(s.pending))
	copy(cards, s.pending)
	for i := range cards {
		if cards[i].ID != id {
			continue
		}
		if index >= 0 && cards[i].SubIndex() != index {
			continue
		}
		change(&cards[i])
	}
	s.pending = cards
	s.mu.Unlock()
	s.changed()
}

func (s *State) removeCard(id string, index int) {
	s.mu.Lock()
	kept := make([]Card, 0, len(s.pending))
	for _, card := range s.pending {
		if card.ID == id && (index < 0 || card.SubIndex() == index) {
			continue
		}
		kept = append(kept, card)
	}
	s.pending = kept
	s.mu.Unlock()
	s.changed()
}
