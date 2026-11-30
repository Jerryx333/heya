package heyaapi

import (
	"context"
	"fmt"
	"net/http"
)

// DoctorCheck is one item of POST /api/doctor: the check-up Heya
// runs for a friend's Mac. ID is fixed and English (daemon, agent-start…),
// Status is ok, warn, fail or skip, and Title, Detail and Fix are meant for
// the person reading them. Action, when set, names a button the Mac offers:
// login, privacy, reinstall, settings, tasks or terminal. Data carries the
// machine-readable few fields a report keeps.
type DoctorCheck struct {
	ID     string         `json:"id"`
	Status string         `json:"status"`
	Title  string         `json:"title"`
	Detail string         `json:"detail,omitempty"`
	Fix    string         `json:"fix,omitempty"`
	Action string         `json:"action,omitempty"`
	Data   map[string]any `json:"data,omitempty"`
}

// DoctorReport is what POST /api/doctor answers: when it ran, which Heya
// ran it, and every check in the order of the main flow. Answer asks the
// Agent for one word first ( 「试答一句」, which spends tokens).
type DoctorReport struct {
	// At is an ISO 8601 time, as heya writes it (docs/app-api.md): a number here
	// made every real checkup fail to decode.
	At         string        `json:"at"`
	Version    string        `json:"version"`
	AppVersion string        `json:"appVersion,omitempty"` // the App's own, filled in here before diagnostics.json
	Checks     []DoctorCheck `json:"checks"`
}

// Doctor runs the check-up (POST /api/doctor), with answer when the owner
// pressed 「试答一句」. A heya before  answers 404.
func (c *Client) Doctor(ctx context.Context, answer bool) (DoctorReport, error) {
	body := []byte("{}")
	if answer {
		body = []byte(`{"answer":true}`)
	}
	// A checkup may run a login shell, two --version calls, a real start and a
	// test turn: more than the usual 30 seconds.
	_, data, err := c.perform(ctx, http.MethodPost, "/api/doctor", body, performOptions{slow: true})
	if err != nil {
		return DoctorReport{}, err
	}
	var out DoctorReport
	if err := decode(data, &out); err != nil {
		return DoctorReport{}, err
	}
	if out.Version == "" {
		return DoctorReport{}, fmt.Errorf("%w: doctor reply has no version", ErrBadResponse)
	}
	return out, nil
}
