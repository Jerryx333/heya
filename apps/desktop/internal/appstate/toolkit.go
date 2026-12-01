package appstate

import (
	"context"
	"heya/apps/desktop/locales"

	"heya/apps/desktop/internal/heyaapi"
)

// The Toolkit page (docs/design.md「Heya 的全家桶页」) sits in the
// review group under GitHub: the daily check of the owner's tool family on
// each Mac, read when the page opens.

// pagesAPI is what the review group's read-only pages read.
type pagesAPI interface {
	GitHubDaily(ctx context.Context) ([]heyaapi.GitHubDay, error)
	Toolkit(ctx context.Context) (heyaapi.Toolkit, error)
	Outputs(ctx context.Context) ([]heyaapi.Output, error)
	highlightsAPI
}

// RefreshToolkit reads the last check; only the latest read lands.
func (s *State) RefreshToolkit(ctx context.Context) {
	readLatest(s, ctx, &s.review.toolkitSeq, func(api API) (heyaapi.Toolkit, error) { return api.Toolkit(ctx) }, func(toolkit heyaapi.Toolkit, err error) {
		if err != nil {
			s.review.ToolkitErr = keepError("toolkit", err)
			return
		}
		s.review.Toolkit, s.review.ToolkitReady, s.review.ToolkitErr = toolkit, true, ""
	})
}

func describeToolkit(err error) string {
	if code(err) == "not-found" {
		return locales.GithubUpdateRequired()
	}
	return locales.ToolkitReadFailed(describe(err))
}
