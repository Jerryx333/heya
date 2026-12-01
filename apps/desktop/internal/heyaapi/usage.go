package heyaapi

import (
	"context"
	"encoding/json"
	"net/http"
)

// Settings → AI → 用量 ( 第⑤步): each subscription account's limit
// windows as heya read them, and the pay-as-you-go providers' balances. Only
// percents, reset times and balance strings: no e-mail, key or error text.

// UsageWindow is one window an account has: Window is 5h or week, Model the
// model it is for ("" for all of them), Used a percent, ResetsAt (ms) nil
// when heya does not know.
type UsageWindow struct {
	Window   string  `json:"window"`
	Model    string  `json:"model,omitempty"`
	Used     float64 `json:"used"`
	ResetsAt *int64  `json:"resetsAt"`
}

// UsageAccount is one subscription account: Kind claude or chatgpt, Plan ""
// when heya does not know it, At (ms) the oldest of the readings it uses.
type UsageAccount struct {
	Account    string           `json:"account"`
	Kind       string           `json:"kind"`
	Label      string           `json:"label"`
	Plan       string           `json:"plan,omitempty"`
	At         int64            `json:"at"`
	Windows    []UsageWindow    `json:"windows"`
	AgyBuckets []AgyQuotaBucket `json:"-"`
}

type AgyQuotaBucket struct {
	ID        string   `json:"id"`
	Window    string   `json:"window"`
	Remaining *float64 `json:"remaining"`
	ResetAt   *int64   `json:"resetAt"`
}

// UnmarshalJSON turns an Antigravity account's windows into its buckets.
// heya sends agy like the other accounts (src/channels/app/usage-routes.ts):
// window "week" or "5h", model the bucket id (gemini-weekly, 3p-weekly,
// 3p-5h), used a percent, resetsAt ms or nil.
func (a *UsageAccount) UnmarshalJSON(data []byte) error {
	type account UsageAccount
	var wire account
	if err := json.Unmarshal(data, &wire); err != nil {
		return err
	}
	*a = UsageAccount(wire)
	if a.Kind == "agy" {
		a.AgyBuckets = agyBuckets(a.Windows)
	}
	return nil
}

func agyBuckets(windows []UsageWindow) []AgyQuotaBucket {
	out := make([]AgyQuotaBucket, 0, len(windows))
	for _, w := range windows {
		window := "5h"
		if w.Window == "week" {
			window = "weekly"
		}
		remaining := 1 - w.Used/100
		if remaining < 0 {
			remaining = 0
		}
		out = append(out, AgyQuotaBucket{ID: w.Model, Window: window, Remaining: &remaining, ResetAt: w.ResetsAt})
	}
	return out
}

// UsageBalance is a provider's balance: Balance nil and Error "unreadable"
// when it could not be read; At (ms) nil when it never was.
type UsageBalance struct {
	Provider string  `json:"provider"`
	Label    string  `json:"label"`
	Balance  *string `json:"balance"`
	Error    string  `json:"error,omitempty"`
	At       *int64  `json:"at"`
}

// AppUsage is GET /app/usage. BalancesReading: heya was reading the
// balances when it answered (the first open's balances are still empty).
type AppUsage struct {
	Accounts        []UsageAccount `json:"accounts"`
	Balances        []UsageBalance `json:"balances"`
	BalancesReading bool           `json:"balancesReading"`
}

// Usage reads the accounts' limits and the providers' balances.
func (c *Client) Usage(ctx context.Context) (AppUsage, error) {
	var out AppUsage
	_, data, err := c.perform(ctx, http.MethodGet, "/app/usage", nil, performOptions{})
	if err == nil {
		err = decode(data, &out)
	}
	return out, err
}
