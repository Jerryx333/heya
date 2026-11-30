package appstate

import (
	"context"
	"errors"
	"io"
	"pal/apps/mac/locales"
	"slices"

	"pal/apps/mac/internal/palapi"
)

// The Outputs page  sits in the review group: the files tasks made,
// read when the page opens. It shows once pal says a task has named one.

// HasOutputs is whether pal lists the Outputs page; a pal from before
// has no such route, so only its own word counts.
func (r ReviewView) HasOutputs() bool { return slices.Contains(r.Pages, "outputs") }

// RefreshOutputs reads the list; only the latest read lands.
func (s *State) RefreshOutputs(ctx context.Context) {
	readLatest(s, ctx, &s.review.outputsSeq, func(api API) ([]palapi.Output, error) { return api.Outputs(ctx) }, func(list []palapi.Output, err error) {
		if err != nil {
			s.review.OutputsErr = locales.Message("outputsReadFailed", keepError("describe", err))
			return
		}
		s.review.Outputs, s.review.OutputsReady, s.review.OutputsErr = append([]palapi.Output{}, list...), true, ""
	})
}

// outputFileAPI fetches one output off pal's disk.
type outputFileAPI interface {
	OutputFile(ctx context.Context, path string, w io.Writer) error
}

// FetchOutput writes a listed output, a folder as a zip, to w: for a Heya
// on another Mac than pal's, where the paths are not on this disk.
func (s *State) FetchOutput(ctx context.Context, path string, w io.Writer) error {
	api, ok := s.currentAPI().(outputFileAPI)
	if !ok {
		return errors.New(locales.ActionNotConnected())
	}
	if err := api.OutputFile(ctx, path, w); err != nil {
		return errors.New(describe(err))
	}
	return nil
}
