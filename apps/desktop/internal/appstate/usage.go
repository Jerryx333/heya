package appstate

import (
	"context"
	"errors"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// Settings → AI → 用量 ( 第⑤步): read when the segment opens; the page
// keeps what it read.

type usageAPI interface {
	Usage(context.Context) (heyaapi.AppUsage, error)
}

// Usage reads the accounts' limits and the providers' balances.
func (s *State) Usage(ctx context.Context) (heyaapi.AppUsage, error) {
	api, ok := s.currentAPI().(usageAPI)
	if !ok {
		return heyaapi.AppUsage{}, errors.New(locales.AiUsageFailed())
	}
	return api.Usage(ctx)
}
