package heyaapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
)

// Adding a provider to Heya ( 第②b3步; docs/app-api.md 「设置 → AI：
// API key 供应商」): the presets to pick from, the add itself (heya tests the key
// before it keeps anything).

// AIPresetItem is one preset. Agents is nil when heya does not know which
// Agents it can serve (the page says 「添加后确认」).
type AIPresetItem struct {
	ID     string    `json:"id"`
	Name   string    `json:"name"`
	Agents *[]string `json:"agents"`
}

// AIPresetGroup is a heading of the picker: vendors, relays, local, remote,
// or a heading heya passed on as magpie printed it.
type AIPresetGroup struct {
	ID    string         `json:"id"`
	Label string         `json:"label"`
	Items []AIPresetItem `json:"items"`
}

// AICustomProvider is a provider by address: a name and at least one of its
// interfaces' base addresses.
type AICustomProvider struct {
	Name      string `json:"name"`
	Chat      string `json:"chat,omitempty"`
	Responses string `json:"responses,omitempty"`
	Anthropic string `json:"anthropic,omitempty"`
}

// NewAIProvider is POST /api/ai/providers: a preset or a custom one, its key
// and the Agents to give it to. Key is the key in the clear; String and
// GoString never print it.
type NewAIProvider struct {
	Preset string            `json:"preset,omitempty"`
	Custom *AICustomProvider `json:"custom,omitempty"`
	Key    string            `json:"key"`
	Agents []string          `json:"agents"`
}

func (n NewAIProvider) String() string {
	what := n.Preset
	if n.Custom != nil {
		what = "custom " + n.Custom.Name
	}
	return fmt.Sprintf("NewAIProvider{%s, key hidden, agents %v}", what, n.Agents)
}

// GoString hides the key from %#v too.
func (n NewAIProvider) GoString() string { return n.String() }

// AddedAIProvider is the provider heya added and the Heya accounts it made.
type AddedAIProvider struct {
	ID       string   `json:"id"`
	Accounts []string `json:"accounts"`
}

// addRefusals are the add's {error, message} answers: forbidden is 403.
var addRefusals = map[int]bool{http.StatusBadRequest: true, http.StatusForbidden: true, http.StatusPaymentRequired: true,
	http.StatusNotFound: true, http.StatusConflict: true, http.StatusInternalServerError: true, http.StatusBadGateway: true}

// AIPresets lists the presets magpie knows, grouped.
func (c *Client) AIPresets(ctx context.Context) ([]AIPresetGroup, error) {
	data, err := c.providerCall(ctx, http.MethodGet, "/api/ai/presets")
	if err != nil {
		return nil, err
	}
	var out struct {
		Groups []AIPresetGroup `json:"groups"`
	}
	if err := decode(data, &out); err != nil {
		return nil, err
	}
	return out.Groups, nil
}

// AddAIProvider adds a provider: heya tests the key first and keeps nothing
// when the test fails. A refusal is an *AccountError with heya's message
// (the key masked already) and, for exists, the provider already there.
func (c *Client) AddAIProvider(ctx context.Context, provider NewAIProvider) (AddedAIProvider, error) {
	body, err := json.Marshal(provider)
	if err != nil {
		return AddedAIProvider{}, err
	}
	// Testing the key may take a while: the slow client.
	status, data, err := c.perform(ctx, http.MethodPost, "/api/ai/providers", body, performOptions{okStatus: addRefusals, slow: true})
	clear(body)
	if err != nil {
		return AddedAIProvider{}, err
	}
	if status >= 400 {
		return AddedAIProvider{}, providerRefusal(status, data) // local-only stays an *Error: a phone, not the vendor
	}
	var out AddedAIProvider
	err = decode(data, &out)
	return out, err
}
