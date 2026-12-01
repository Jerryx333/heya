package heyaapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
)

// The AI accounts of this Mac (decided /; docs/app-api.md
// 「AI 账号」): who heya's agents run as — a Claude subscription (one per Mac),
// ChatGPT subscriptions (each signed in on its own), relays and model makers'
// APIs. Seats are an account's uses, listed under it. This Mac's Heya only.

type AccountSeat struct {
	Name  string `json:"name"`
	Label string `json:"label"`
}

// Account is one on the page. SignedIn is nil where heya cannot tell (Claude's
// sign-in is in the keychain; a relay has a key).
type Account struct {
	Name     string        `json:"name"`
	Kind     string        `json:"kind"` // claude, chatgpt, api
	Label    string        `json:"label"`
	Disabled bool          `json:"disabled"`
	Agent    string        `json:"agent,omitempty"` // a relay's: claude or codex
	BaseURL  string        `json:"baseUrl,omitempty"`
	SignedIn *bool         `json:"signedIn"`
	Seats    []AccountSeat `json:"seats"`
	Main     bool          `json:"main"`
	Local    bool          `json:"local,omitempty"`
}

// AccountLogin is the ChatGPT sign-in going on, or the last one's outcome.
type AccountLogin struct {
	Name  string `json:"name"`
	Again bool   `json:"again"`
	State string `json:"state"` // running, failed, done
	At    int64  `json:"at"`
}

// AccountDispatch is what dispatch needs on this Mac (decided): a
// component asked for once the accounts make two seats, until it is installed.
type AccountDispatch struct {
	Needed bool   `json:"needed"`
	Ready  bool   `json:"ready"`
	State  string `json:"state"` // idle, running, failed
	Done   int64  `json:"done"`
	Total  int64  `json:"total"`
	Error  string `json:"error,omitempty"`
}

type LocalCLI struct {
	Kind       string `json:"kind"`
	CLI        string `json:"cli"`
	Found      bool   `json:"found"`
	Version    string `json:"version,omitempty"`
	SignedIn   *bool  `json:"signedIn"`
	TooOld     bool   `json:"tooOld"`
	Added      bool   `json:"added"`
	MinVersion string `json:"minVersion"`
}

type AccountsResponse struct {
	Local       []LocalCLI       `json:"local"`
	Configured  bool             `json:"configured"`
	Accounts    []Account        `json:"accounts"`
	ClaudeTaken bool             `json:"claudeTaken"`
	Login       *AccountLogin    `json:"login"`
	Restarting  bool             `json:"restarting"`
	Dispatch    *AccountDispatch `json:"dispatch"`
}

// NewAccount is what POST /api/accounts takes. Key is a relay's: it goes to
// heya once and never comes back.
type NewAccount struct {
	Tool       string `json:"tool,omitempty"`
	Local      bool   `json:"local,omitempty"`
	Kind       string `json:"kind"`
	Label      string `json:"label,omitempty"`
	Agent      string `json:"agent,omitempty"`
	BaseURL    string `json:"baseUrl,omitempty"`
	SmallModel string `json:"smallModel,omitempty"`
	Key        string `json:"key,omitempty"`
}

// AccountError is heya's refusal, with what to tell the person. Existing is
// the provider already in magpie when adding one was refused as exists.
type AccountError struct {
	Code, Message string
	Existing      string
}

func (e *AccountError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return e.Code
}

var accountRefusals = map[int]bool{http.StatusBadRequest: true, http.StatusNotFound: true, http.StatusConflict: true, http.StatusAccepted: true}

func (c *Client) accountCall(ctx context.Context, method, path string, body []byte, slow ...bool) ([]byte, error) {
	status, data, err := c.perform(ctx, method, path, body, performOptions{okStatus: accountRefusals, slow: len(slow) > 0 && slow[0]})
	if err != nil {
		return nil, err
	}
	if status >= 400 {
		var refusal struct{ Error, Message string }
		_ = json.Unmarshal(data, &refusal)
		return nil, &AccountError{Code: refusal.Error, Message: refusal.Message}
	}
	return data, nil
}

func (c *Client) Accounts(ctx context.Context) (AccountsResponse, error) {
	data, err := c.accountCall(ctx, http.MethodGet, "/api/accounts", nil)
	if err != nil {
		return AccountsResponse{}, err
	}
	var response AccountsResponse
	if err := decode(data, &response); err != nil {
		return AccountsResponse{}, err
	}
	return response, nil
}

// AddAccount adds one: a Claude or a relay account at once; a ChatGPT one
// once its sign-in in the browser finished (Accounts' Login says how it went).
func (c *Client) AddAccount(ctx context.Context, account NewAccount) (string, error) {
	body, _ := json.Marshal(account)
	data, err := c.accountCall(ctx, http.MethodPost, "/api/accounts", body, account.Kind == "tool")
	if err != nil {
		return "", err
	}
	var response struct{ Name string }
	if err := decode(data, &response); err != nil {
		return "", err
	}
	return response.Name, nil
}

// RenameAccount sets what an account is called; heya needs no restart for it.
func (c *Client) RenameAccount(ctx context.Context, name, label string) error {
	body, _ := json.Marshal(map[string]string{"label": label})
	_, err := c.accountCall(ctx, http.MethodPost, "/api/accounts/"+url.PathEscape(name)+"/rename", body)
	return err
}

// AccountAction: "login" (a ChatGPT account signs in again), "disable",
// "enable" or "remove".
func (c *Client) AccountAction(ctx context.Context, name, action string) error {
	path := "/api/accounts/" + url.PathEscape(name)
	method := http.MethodPost
	switch action {
	case "login", "disable", "enable":
		path += "/" + action
	case "remove":
		method = http.MethodDelete
	default:
		return errors.New("heyaapi: unknown account action")
	}
	_, err := c.accountCall(ctx, method, path, nil)
	return err
}

// InstallDispatch downloads what dispatch needs; Accounts' Dispatch says how it goes.
func (c *Client) InstallDispatch(ctx context.Context) error {
	_, err := c.accountCall(ctx, http.MethodPost, "/api/dispatch/install", []byte("{}"))
	return err
}
