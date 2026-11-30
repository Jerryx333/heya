package report

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
)

// MaxMessage is the most of feedback the relay takes, in bytes of UTF-8.
const MaxMessage = 32 << 10

// Errors Send reports, for the words the user sees.
var (
	ErrOffline  = errors.New("report: the relay could not be reached")
	ErrTooMany  = errors.New("report: too many reports for now")
	ErrBusy     = errors.New("report: the relay is busy or full")
	ErrRejected = errors.New("report: the relay did not take it")
)

// Send posts r to url, within a minute, following no redirect.
func Send(ctx context.Context, url string, r Report) error {
	body, err := json.Marshal(r)
	if err != nil {
		return err
	}
	if len(body) > maxBody {
		return fmt.Errorf("%w: %d bytes", ErrRejected, len(body))
	}
	ctx, cancel := context.WithTimeout(ctx, sendWithin)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Heya")
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrOffline, err)
	}
	defer resp.Body.Close()
	// What the relay answers is not kept: past it, a proxy's words could
	// be anything, and errors go to heya.log.
	io.Copy(io.Discard, io.LimitReader(resp.Body, 512))
	switch {
	case resp.StatusCode == http.StatusOK:
		return nil
	case resp.StatusCode == http.StatusTooManyRequests:
		return fmt.Errorf("%w: %d", ErrTooMany, resp.StatusCode)
	case resp.StatusCode == http.StatusServiceUnavailable:
		return fmt.Errorf("%w: %d", ErrBusy, resp.StatusCode)
	case resp.StatusCode >= 500:
		return fmt.Errorf("%w: %d", ErrOffline, resp.StatusCode)
	case resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusMethodNotAllowed:
		// A relay that takes no reports for now (heya-relay without
		// HEYA_RELAY_REPORTS): nothing is wrong with the report, which
		// another relay, or this one later, may take.
		return fmt.Errorf("%w: %d", ErrOffline, resp.StatusCode)
	}
	return fmt.Errorf("%w: %d", ErrRejected, resp.StatusCode)
}

// SendFirst posts r to urls in turn until one takes it (: the relay of
// the Mac's region first, the cn one for friends in mainland China, then the
// others). Only a relay that could not be reached, or takes no reports for
// now (ErrOffline), has the next one tried; one that refused this report, or is busy, answers for
// all. A relay that kept the report and was cut off before it said so is
// followed by a second copy at the next: two reports of one crash are better
// than none. The error is the last relay's.
func SendFirst(ctx context.Context, urls []string, r Report) error {
	err := fmt.Errorf("%w: nowhere to send", ErrOffline)
	for _, url := range urls {
		err = Send(ctx, url, r)
		if err == nil || ctx.Err() != nil || !errors.Is(err, ErrOffline) {
			return err
		}
	}
	return err
}
