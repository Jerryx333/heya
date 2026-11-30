package appstate

import (
	"context"
	"errors"
	"net/http"

	"pal/apps/mac/internal/palapi"
	"pal/apps/mac/locales"
)

// doctorAPI is a pal that runs the check-up. It is kept out of API
// so a fake from before the route need not answer it: the page says Heya
// has not been updated.
type doctorAPI interface {
	Doctor(ctx context.Context, answer bool) (palapi.DoctorReport, error)
}

// Doctor runs POST /api/doctor, with answer when 试答一句 was pressed. The
// call is the page's own; nothing polls.
func (s *State) Doctor(ctx context.Context, answer bool) (palapi.DoctorReport, error) {
	api := s.currentAPI()
	if api == nil {
		return palapi.DoctorReport{}, errors.New(locales.ActionNotConnected())
	}
	doctor, ok := api.(doctorAPI)
	if !ok {
		// A pal before: the page says to update Heya.
		return palapi.DoctorReport{}, &palapi.Error{Status: http.StatusNotFound}
	}
	return doctor.Doctor(ctx, answer)
}
