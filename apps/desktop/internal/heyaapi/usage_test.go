package heyaapi

import (
	"context"
	"io"
	"net/http"
	"testing"
)

// GET /app/usage ( 第⑤步): signed, decoded as the contract says; null
// model, plan, balance and error read as empty.
func TestUsageContract(t *testing.T) {
	c := providersClient(t, func(w http.ResponseWriter, r *http.Request, _ []byte) {
		if r.Method != http.MethodGet || r.URL.Path != "/app/usage" {
			t.Fatal(r.Method, r.URL.Path)
		}
		io.WriteString(w, `{"accounts":[{"account":"claude-main","kind":"claude","label":"Claude 订阅","plan":"Max","at":1700000000000,"windows":[{"window":"week","model":null,"used":42,"resetsAt":1700100000000},{"window":"week","model":"Opus","used":30,"resetsAt":null}]},{"account":"codex","kind":"chatgpt","label":"ChatGPT 订阅","plan":null,"at":1700000000001,"windows":[{"window":"5h","model":null,"used":24,"resetsAt":null}]}],"balances":[{"provider":"deepseek","label":"DeepSeek","balance":"¥12.34","error":null,"at":1700000000002},{"provider":"openrouter","label":"OpenRouter","balance":null,"error":"unreadable","at":null}],"balancesReading":true}`)
	})
	usage, err := c.Usage(context.Background())
	if err != nil || len(usage.Accounts) != 2 || len(usage.Balances) != 2 || !usage.BalancesReading {
		t.Fatal(usage, err)
	}
	claude := usage.Accounts[0]
	if claude.Account != "claude-main" || claude.Kind != "claude" || claude.Label != "Claude 订阅" || claude.Plan != "Max" || claude.At != 1700000000000 || len(claude.Windows) != 2 {
		t.Fatal(claude)
	}
	if w := claude.Windows[0]; w.Window != "week" || w.Model != "" || w.Used != 42 || w.ResetsAt == nil || *w.ResetsAt != 1700100000000 {
		t.Fatal(w)
	}
	if w := claude.Windows[1]; w.Model != "Opus" || w.ResetsAt != nil {
		t.Fatal(w)
	}
	if gpt := usage.Accounts[1]; gpt.Plan != "" || gpt.Windows[0].Window != "5h" {
		t.Fatal(gpt)
	}
	if b := usage.Balances[0]; b.Provider != "deepseek" || b.Label != "DeepSeek" || b.Balance == nil || *b.Balance != "¥12.34" || b.Error != "" || b.At == nil {
		t.Fatal(b)
	}
	if b := usage.Balances[1]; b.Balance != nil || b.Error != "unreadable" || b.At != nil {
		t.Fatal(b)
	}
}
