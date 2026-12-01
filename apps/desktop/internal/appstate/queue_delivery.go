package appstate

import (
	"context"
	"errors"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

func queueError(err error) error {
	var failure *heyaapi.Error
	if errors.As(err, &failure) && failure.Status == 409 {
		switch failure.Code {
		case "sent":
			return errors.New(locales.ActionAlreadySent())
		case "dependent":
			return errors.New(locales.QueueWithdrawDependent())
		}
	}
	if errors.Is(err, heyaapi.ErrAlreadySent) {
		return errors.New(locales.ActionAlreadySent())
	}
	if err != nil {
		return errors.New(describe(err))
	}
	return nil
}

func (s *State) ResolveForwarded(ctx context.Context, id, action string) (heyaapi.Withdrawn, error) {
	api, ok := s.currentAPI().(interface {
		ResolveForwarded(context.Context, string, string) (heyaapi.Withdrawn, error)
	})
	if !ok {
		return heyaapi.Withdrawn{}, errors.New(locales.ActionNotConnected())
	}
	result, err := api.ResolveForwarded(ctx, id, action)
	return result, queueError(err)
}
