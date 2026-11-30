package appstate

import (
	"context"
	"errors"

	"pal/apps/mac/internal/palapi"
	"pal/apps/mac/locales"
)

func queueError(err error) error {
	var failure *palapi.Error
	if errors.As(err, &failure) && failure.Status == 409 {
		switch failure.Code {
		case "sent":
			return errors.New(locales.ActionAlreadySent())
		case "dependent":
			return errors.New(locales.QueueWithdrawDependent())
		}
	}
	if errors.Is(err, palapi.ErrAlreadySent) {
		return errors.New(locales.ActionAlreadySent())
	}
	if err != nil {
		return errors.New(describe(err))
	}
	return nil
}

func (s *State) ResolveForwarded(ctx context.Context, id, action string) (palapi.Withdrawn, error) {
	api, ok := s.currentAPI().(interface {
		ResolveForwarded(context.Context, string, string) (palapi.Withdrawn, error)
	})
	if !ok {
		return palapi.Withdrawn{}, errors.New(locales.ActionNotConnected())
	}
	result, err := api.ResolveForwarded(ctx, id, action)
	return result, queueError(err)
}
