package heyaapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
)

// A magpie provider's details ( 第②b4步; docs/app-api.md 「设置 → AI：
// magpie 供应商」): a new key (heya checks it with the vendor before it keeps
// it), the model list fetched again, which Agents sit on it, and removing it.
// Each refusal is an *AccountError with heya's code and message.

func providerPath(id, action string) string {
	path := "/api/ai/providers/" + url.PathEscape(id)
	if action != "" {
		path += "/" + action
	}
	return path
}

// providerSend is a provider request with a JSON body; slow for the ones that
// ask the vendor. The body is wiped once sent: it may hold a key.
func (c *Client) providerSend(ctx context.Context, method, path string, body []byte, slow bool) ([]byte, error) {
	status, data, err := c.perform(ctx, method, path, body, performOptions{okStatus: providerRefusals, slow: slow})
	clear(body)
	if err != nil {
		return nil, err
	}
	if status >= 400 {
		return nil, providerRefusal(status, data)
	}
	return data, nil
}

// ChangeAIProviderKey gives a provider a new key. heya tries it with the
// vendor first; when that fails (bad-key, no-balance, network…) the old key
// stays and nothing changes.
func (c *Client) ChangeAIProviderKey(ctx context.Context, id, key string) error {
	body, err := json.Marshal(struct {
		Key string `json:"key"`
	}{key})
	if err != nil {
		return err
	}
	_, err = c.providerSend(ctx, http.MethodPost, providerPath(id, "key"), body, true)
	return err
}

// RefreshAIProviderModels has magpie fetch the provider's model list again
// and returns the model ids.
func (c *Client) RefreshAIProviderModels(ctx context.Context, id string) ([]string, error) {
	data, err := c.providerSend(ctx, http.MethodPost, providerPath(id, "models"), nil, true)
	if err != nil {
		return nil, err
	}
	var out struct {
		Models []string `json:"models"`
	}
	if err := decode(data, &out); err != nil {
		return nil, err
	}
	return out.Models, nil
}

// SetAIProviderAgents says which Agents use the provider (claude, codex; at
// least one): heya adds and removes its accounts to match. Taking it from an
// Agent whose account is in use is refused as in-use.
func (c *Client) SetAIProviderAgents(ctx context.Context, id string, agents []string) error {
	body, err := json.Marshal(struct {
		Agents []string `json:"agents"`
	}{agents})
	if err != nil {
		return err
	}
	_, err = c.providerSend(ctx, http.MethodPost, providerPath(id, "agents"), body, false)
	return err
}

// DeleteAIProvider removes the provider from Heya and from magpie, with the
// accounts bound to it; one in use is refused as in-use.
func (c *Client) DeleteAIProvider(ctx context.Context, id string) error {
	_, err := c.providerSend(ctx, http.MethodDelete, providerPath(id, ""), nil, false)
	return err
}
