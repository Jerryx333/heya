package main

import "pal/apps/mac/internal/palapi"

// palAccounts is /app/ais accounts as pal gives them for a fixture that only
// sets sources: each account source its own 号, its models its seats' names
// once each, its failed seats, its credential and sign-in the Agent page's
// for it.
func (f *testAPI) palAccounts(sources []palapi.AISource) []palapi.AIAccount {
	d := f.agentsData()
	d.mu.Lock()
	page := d.page
	d.mu.Unlock()
	accounts := []palapi.AIAccount{}
	for _, source := range sources {
		if source.Kind != "account" {
			continue
		}
		billing := source.Billing
		if billing == "" {
			billing = "metered"
			if aiSubscriptionSource(source) {
				billing = "subscription"
			}
		}
		account := palapi.AIAccount{ID: source.ID, Label: source.Label, Billing: billing, Entries: []string{source.ID}, Paused: source.Paused, Quota: source.Quota, QuotaAt: source.QuotaAt}
		if agent, entry := aiAgentAccount(&page, source.ID); entry != nil {
			account.Credential, account.SignedIn = entry.Credential, agent.SignedIn
		}
		seen := map[string]bool{}
		for _, model := range source.Models {
			if !seen[model.Label] {
				seen[model.Label] = true
				account.Models = append(account.Models, palapi.AIAccountItem{ID: model.Label, Label: model.Label})
			}
			if model.State == "error" {
				account.FailedSeats = append(account.FailedSeats, model.Seat)
			}
		}
		accounts = append(accounts, account)
	}
	return accounts
}
