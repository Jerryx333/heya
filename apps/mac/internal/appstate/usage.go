package appstate

import (
	"context"
	"errors"

	"pal/apps/mac/internal/palapi"
	"pal/apps/mac/locales"
)

// Settings → AI → 用量 ( 第⑤步): read when the segment opens; the page
// keeps what it read.

type usageAPI interface {
	Usage(context.Context) (palapi.AppUsage, error)
}

// Usage reads the accounts' limits and the providers' balances.
func (s *State) Usage(ctx context.Context) (palapi.AppUsage, error) {
	api, ok := s.currentAPI().(usageAPI)
	if !ok {
		return palapi.AppUsage{}, errors.New(locales.AiUsageFailed())
	}
	return api.Usage(ctx)
}
