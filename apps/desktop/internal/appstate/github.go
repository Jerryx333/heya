package appstate

import (
	"context"
	"heya/apps/desktop/locales"

	"heya/apps/desktop/internal/heyaapi"
)

// The GitHub page (docs/design.md「Heya 的 GitHub 页」) sits in the review
// group: heya's daily GitHub picks, read when the page opens.

// RefreshGitHub reads the picks; only the latest read lands.
func (s *State) RefreshGitHub(ctx context.Context) {
	readList(s, ctx, &s.review.githubSeq, func(api API) ([]heyaapi.GitHubDay, error) { return api.GitHubDaily(ctx) },
		&s.review.GitHub, &s.review.GitHubReady, &s.review.GitHubErr, "github")
}

func describeGitHub(err error) string {
	if code(err) == "not-found" {
		return locales.GithubUpdateRequired()
	}
	return locales.GithubReadFailed(describe(err))
}
