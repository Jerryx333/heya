package appstate

import (
	"context"
	"errors"
	"heya/apps/desktop/locales"
	"strings"

	"heya/apps/desktop/internal/heyaapi"
)

// The Research page (docs/design.md「Heya 的 Research 页」) rides on the
// review page: the same Mac-only routes, hidden by the same 403 local-only.

// RefreshResearch reads the reports list; only the latest read lands.
func (s *State) RefreshResearch(ctx context.Context) {
	readList(s, ctx, &s.review.researchSeq, func(api API) ([]heyaapi.ResearchReport, error) { return api.ResearchReports(ctx) },
		&s.review.Research, &s.review.ResearchReady, &s.review.ResearchErr, "research")
}

// ResearchReport reads one report with its body, and why not if it can't.
func (s *State) ResearchReport(ctx context.Context, slug string) (heyaapi.ResearchReport, string) {
	api := s.reviewAPI()
	if api == nil {
		return heyaapi.ResearchReport{}, locales.ResearchNotConnected()
	}
	report, err := api.ResearchReport(ctx, slug)
	if s.reviewFailed(err) {
		return heyaapi.ResearchReport{}, ""
	}
	if err != nil {
		return heyaapi.ResearchReport{}, describeResearch(err)
	}
	return report, ""
}

// SaveResearch replaces a report's title, question and body (a published
// one goes back up on the site), then reads the list again. It returns the
// report as saved and why it failed, or a note on what is left undone.
func (s *State) SaveResearch(ctx context.Context, slug, title, question, body string) (heyaapi.ResearchSaved, string) {
	return changeResearch(s, ctx, func(api API) (heyaapi.ResearchSaved, error) {
		return api.SaveResearch(ctx, slug, strings.TrimSpace(title), strings.TrimSpace(question), body)
	}, func(saved heyaapi.ResearchSaved) string { return saved.Warning }, locales.ResearchSavedCommitFailed)
}

// changeResearch makes one change to a report with call, then reads the list
// again. It returns what call answered, and why it failed or, when the
// report's git commit failed (warning "commit"), commitFailed's note.
func changeResearch[T any](s *State, ctx context.Context, call func(API) (T, error), warning func(T) string, commitFailed func() string) (T, string) {
	var none T
	api := s.reviewAPI()
	if api == nil {
		return none, locales.ResearchNotConnected()
	}
	done, err := call(api)
	if s.reviewFailed(err) {
		return none, ""
	}
	if err != nil {
		return none, describeResearch(err)
	}
	s.RefreshResearch(ctx)
	if warning(done) == "commit" {
		return done, commitFailed()
	}
	return done, ""
}

// DeleteResearch removes a report and its notes (a published one comes off
// the site too, as Takedown says); one already gone counts as removed. It
// returns what the delete did, and why it failed or what it left undone.
func (s *State) DeleteResearch(ctx context.Context, slug string) (heyaapi.ResearchTakedown, string) {
	api := s.reviewAPI()
	if api == nil {
		return heyaapi.ResearchTakedown{}, locales.ResearchNotConnected()
	}
	removed, err := api.DeleteResearch(ctx, slug)
	if s.reviewFailed(err) {
		return heyaapi.ResearchTakedown{}, ""
	}
	if err != nil && code(err) != "not-found" {
		return heyaapi.ResearchTakedown{}, describeResearch(err)
	}
	if err != nil {
		removed = heyaapi.ResearchTakedown{OK: true}
	}
	s.mu.Lock()
	next := []heyaapi.ResearchReport{}
	for _, report := range s.review.Research {
		if report.Slug != slug {
			next = append(next, report)
		}
	}
	s.review.Research = next
	s.mu.Unlock()
	s.changed()
	if removed.Warning == "commit" {
		return removed, locales.ResearchDeletedCommitFailed()
	}
	return removed, ""
}

// PublishResearch puts a draft up on the site, with no tweet, then reads the
// list again. It returns what the publish did, and why it failed or what it
// left undone.
func (s *State) PublishResearch(ctx context.Context, slug string) (heyaapi.ResearchPublished, string) {
	return changeResearch(s, ctx, func(api API) (heyaapi.ResearchPublished, error) { return api.PublishResearch(ctx, slug) },
		func(published heyaapi.ResearchPublished) string { return published.Warning }, locales.ResearchPublishedCommitFailed)
}

// UnpublishResearch takes a report off the site, keeping it as a draft, then
// reads the list again; like PublishResearch otherwise.
func (s *State) UnpublishResearch(ctx context.Context, slug string) (heyaapi.ResearchTakedown, string) {
	return changeResearch(s, ctx, func(api API) (heyaapi.ResearchTakedown, error) { return api.UnpublishResearch(ctx, slug) },
		func(removed heyaapi.ResearchTakedown) string { return removed.Warning }, locales.ResearchWithdrawnCommitFailed)
}

// StartResearch has a task research question; its report shows up once the
// task has made it. It returns the task's ID and why it failed, if it did.
func (s *State) StartResearch(ctx context.Context, question string) (int64, string) {
	api := s.reviewAPI()
	if api == nil {
		return 0, locales.ResearchNotConnected()
	}
	id, err := api.StartResearch(ctx, question)
	if s.reviewFailed(err) {
		return 0, ""
	}
	if err != nil {
		return 0, describeResearch(err)
	}
	s.RefreshTasks(ctx)
	return id, ""
}

func describeResearch(err error) string {
	switch code(err) {
	case "no-research":
		return locales.ResearchHomeMissing()
	case "not-found":
		return locales.ResearchGone()
	case "deploy-failed":
		return locales.ResearchDeployFailed()
	case "research-failed":
		return locales.ResearchCommandFailed()
	case "research-timeout":
		return locales.ResearchTimeout()
	case "state-changed":
		return locales.ResearchStateChanged()
	case "busy":
		return locales.ResearchNotReady()
	}
	var failure *heyaapi.Error
	if errors.As(err, &failure) && failure.Status == 413 {
		return locales.ResearchBodyTooLong()
	}
	return describeReview(err)
}
