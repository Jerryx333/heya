package heyaapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
)

type PersonalSettings struct {
	NameError       string `json:"-"`
	HabitsError     string `json:"-"`
	CallName        string `json:"callName"`
	Base            string `json:"base"`
	CallNameManaged bool   `json:"callNameManaged"`
	Text            string `json:"text"`
}

func (c *Client) PersonalSettings(ctx context.Context) (PersonalSettings, error) {
	var out PersonalSettings
	for _, path := range []string{"/api/settings/call-name", "/api/settings/habits"} {
		_, data, err := c.perform(ctx, http.MethodGet, path, nil, performOptions{})
		if err == nil {
			err = decode(data, &out)
		}
		if err != nil {
			code := "load"
			var api *Error
			if errors.As(err, &api) {
				code = api.Code
			}
			if path == "/api/settings/habits" {
				out.HabitsError = code
			} else {
				out.NameError = code
			}
		}
	}
	return out, nil
}
func (c *Client) SavePersonalSetting(ctx context.Context, habits bool, value, base string) (PersonalSettings, error) {
	path, key := "/api/settings/call-name", "callName"
	if habits {
		path, key = "/api/settings/habits", "text"
	}
	fields := map[string]string{key: value}
	if habits {
		fields["base"] = base
	}
	body, _ := json.Marshal(fields)
	_, data, err := c.perform(ctx, http.MethodPut, path, body, performOptions{})
	var out PersonalSettings
	if err == nil {
		err = decode(data, &out)
	}
	return out, err
}

func (c *Client) ResetPersonalHabits(ctx context.Context) (PersonalSettings, error) {
	_, data, err := c.perform(ctx, http.MethodPut, "/api/settings/habits", []byte(`{"text":"","reset":true}`), performOptions{})
	var out PersonalSettings
	if err == nil {
		err = decode(data, &out)
	}
	return out, err
}
