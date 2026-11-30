package heyaapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
)

// Settings → AI's self-managed providers (decided;
// docs/app-api.md 「设置 → AI：API key 供应商」). This Mac's Heya only. No answer
// carries a key in the clear: a provider has KeyMasked at most.

// AIProviderBinding is a Heya account a provider is bound to: one per Agent.
type AIProviderBinding struct {
	Agent    string `json:"agent"` // claude, codex
	Account  string `json:"account"`
	Disabled bool   `json:"disabled"`
	InUse    bool   `json:"inUse"`
}

// AIProviderEndpoints are the addresses a provider answers on, as heya shows
// them (no query, no user or password); "" for one it does not have.
type AIProviderEndpoints struct {
	Chat      string `json:"chat,omitempty"`
	Responses string `json:"responses,omitempty"`
	Anthropic string `json:"anthropic,omitempty"`
}

// AIProvider is one of Heya's key providers.
type AIProvider struct {
	UID             string              `json:"uid,omitempty"`
	ID              string              `json:"id"`
	Name            string              `json:"name"`
	Preset          string              `json:"preset,omitempty"`
	KeyMasked       string              `json:"keyMasked,omitempty"`
	Endpoints       AIProviderEndpoints `json:"endpoints"`
	AgentsAvailable []string            `json:"agentsAvailable"`
	Bound           []AIProviderBinding `json:"bound"`
}

// AILegacyProvider is an API-key account from before magpie, left as it is.
type AILegacyProvider struct {
	Account  string             `json:"account"`
	Label    string             `json:"label"`
	Agent    string             `json:"agent"` // claude, codex, pi, native-api
	Kind     string             `json:"kind"`  // api, native-api
	Legacy   bool               `json:"legacy"`
	Accounts []AILegacyProvider `json:"accounts,omitempty"`
}

// AIProviders is GET /api/ai/providers. Unreadable: heya could not read
// provider settings, so Providers is empty while Legacy is still listed.
type ProviderMigrationFailure struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Reason     string `json:"reason"`
	ReasonCode string `json:"reasonCode"`
	At         string `json:"at"`
}
type ProviderMigration struct {
	Failed []ProviderMigrationFailure `json:"failed"`
}

// ProviderSyncState is an unapplied remote change; it may have no local provider yet.
type ProviderSyncState struct {
	CanDelete   bool   `json:"canDelete"`
	ArchiveOnly bool   `json:"archiveOnly"`
	RemoteOnly  bool   `json:"remoteOnly,omitempty"`
	Source      string `json:"source,omitempty"`
	UID         string `json:"uid"`
	ID          string `json:"id,omitempty"`
	Name        string `json:"name,omitempty"`
	State       string `json:"state"`
	Reason      string `json:"reason"`
	At          int64  `json:"at"`
}
type ProviderSyncWarning struct {
	Name   string `json:"name,omitempty"`
	UID    string `json:"uid"`
	Reason string `json:"reason"`
	At     int64  `json:"at"`
}
type ProviderSyncLegacy struct {
	Account string `json:"account"`
	Reason  string `json:"reason"`
}
type ProviderSyncBlocked struct {
	Computer string `json:"computer"`
	Reason   string `json:"reason"`
}
type ProviderSync struct {
	Pending  []ProviderSyncState   `json:"pending"`
	Warnings []ProviderSyncWarning `json:"warnings"`
	Legacy   []ProviderSyncLegacy  `json:"legacy"`
	Blocked  []ProviderSyncBlocked `json:"blocked"`
}
type ProviderElsewhere struct {
	Identity     string `json:"identity,omitempty"`
	LocalAccount string `json:"localAccount"`
	Computer     string `json:"computer"`
	Kind         string `json:"kind"`
	Label        string `json:"label"`
	Here         string `json:"here"`
}

type AIProviders struct {
	Sync       ProviderSync
	Elsewhere  []ProviderElsewhere
	Migration  ProviderMigration
	Providers  []AIProvider
	Unreadable bool
	Legacy     []AILegacyProvider
}

func (p *AIProviders) UnmarshalJSON(data []byte) error {
	var raw struct {
		Sync      ProviderSync        `json:"sync"`
		Elsewhere []ProviderElsewhere `json:"elsewhere"`
		Migration ProviderMigration   `json:"migration"`
		Providers json.RawMessage     `json:"providers"`
		Legacy    []AILegacyProvider  `json:"legacy"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	*p = AIProviders{Legacy: raw.Legacy, Migration: raw.Migration, Sync: raw.Sync, Elsewhere: raw.Elsewhere}
	if len(raw.Providers) == 0 || string(raw.Providers) == "null" {
		return nil
	}
	if raw.Providers[0] == '{' {
		var failure struct{ Error string }
		if err := json.Unmarshal(raw.Providers, &failure); err != nil {
			return err
		}
		p.Unreadable = true
		return nil
	}
	return json.Unmarshal(raw.Providers, &p.Providers)
}

// providerRefusals are the {error, message} answers of the provider routes.
// A 403 is the vendor's forbidden (with heya's message) or local-only (a
// phone): providerRefusal tells them apart.
var providerRefusals = map[int]bool{http.StatusBadRequest: true, http.StatusPaymentRequired: true, http.StatusForbidden: true,
	http.StatusNotFound: true, http.StatusConflict: true, http.StatusInternalServerError: true, http.StatusBadGateway: true}

// providerRefusal is a refused provider request as an *AccountError carrying
// heya's message; a 403 that is not the vendor's forbidden (local-only) stays
// an *Error, as before 403 was among the refusals.
func providerRefusal(status int, data []byte) error {
	var refusal struct{ Error, Message, Existing string }
	_ = json.Unmarshal(data, &refusal)
	if status == http.StatusForbidden && refusal.Error != "forbidden" {
		return responseError(status, data, nil)
	}
	return &AccountError{Code: refusal.Error, Message: refusal.Message, Existing: refusal.Existing}
}

// providerCall is one provider request; a refusal comes back as an
// *AccountError carrying heya's message for the person.
func (c *Client) providerCall(ctx context.Context, method, path string) ([]byte, error) {
	status, data, err := c.perform(ctx, method, path, nil, performOptions{okStatus: providerRefusals})
	if err != nil {
		return nil, err
	}
	if status >= 400 {
		return nil, providerRefusal(status, data)
	}
	return data, nil
}

// AIProviders lists Heya's providers and the API-key accounts from before.
func (c *Client) AIProviders(ctx context.Context) (AIProviders, error) {
	var out AIProviders
	data, err := c.providerCall(ctx, http.MethodGet, "/api/ai/providers")
	if err == nil {
		err = decode(data, &out)
	}
	return out, err
}

// SetAIProviderDisabled turns a provider off (every account bound to it) or
// on again. One in use cannot be turned off: heya answers 409 in-use.
func (c *Client) SetAIProviderDisabled(ctx context.Context, id string, disabled bool) error {
	action := "enable"
	if disabled {
		action = "disable"
	}
	_, err := c.providerCall(ctx, http.MethodPost, "/api/ai/providers/"+url.PathEscape(id)+"/"+action)
	return err
}

// MigrateAIProviders retries the bound legacy accounts on this Mac.
func (c *Client) MigrateAIProviders(ctx context.Context) error {
	_, err := c.providerCall(ctx, http.MethodPost, "/api/ai/providers/migrate")
	return err
}

// RetryAIProviderSync requests an immediate pull and application of one pending provider.
func (c *Client) RetryAIProviderSync(ctx context.Context, id string) (ProviderSync, error) {
	return c.providerSyncAction(ctx, id, "sync-retry")
}

func (c *Client) ResolveAIProviderSync(ctx context.Context, id string, keep bool) (ProviderSync, error) {
	if keep {
		return c.providerSyncAction(ctx, id, "sync-keep")
	}
	return c.providerSyncAction(ctx, id, "sync-delete")
}

func (c *Client) providerSyncAction(ctx context.Context, id, action string) (ProviderSync, error) {
	var out struct {
		Sync ProviderSync `json:"sync"`
	}
	data, err := c.providerCall(ctx, http.MethodPost, "/api/ai/providers/"+url.PathEscape(id)+"/"+action)
	if err == nil {
		err = decode(data, &out)
	}
	return out.Sync, err
}
