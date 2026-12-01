//go:build js && wasm

package demo

import (
	"strings"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// demoAISource is the source the Agent page pairs with its claude account.
const demoAISource = "claude/subscription"

// pagesRoute answers the pages around the tasks: seats, highlights, plugins.
func (s *Server) pagesRoute(q req) (int, any, bool) {
	w := s.w
	get := q.Method == "GET"
	switch {
	case get && q.Path == "/app/agents", q.Method == "PUT" && q.Path == "/app/agents/team":
		return s.agentsRoute(q)
	case get && q.Path == "/api/seats":
		return 200, w.seats(), false
	case q.Method == "PUT" && q.Path == "/api/seats/model":
		// The Agent page's default tier, kept in memory like the rest. The
		// real route takes exactly these three strings (src/channels/app/seat-routes.ts).
		var b map[string]any
		if !q.decode(&b) || b == nil {
			return 400, map[string]string{"error": "invalid"}, false
		}
		name, nameOK := b["name"].(string)
		model, modelOK := b["model"].(string)
		effort, effortOK := b["effort"].(string)
		if len(b) != 3 || !nameOK || !modelOK || !effortOK {
			return 400, map[string]string{"error": "invalid"}, false
		}
		if !demoSeatExists(name) {
			return 400, map[string]string{"error": "seat"}, false
		}
		if w.seatModels == nil {
			w.seatModels = map[string]seatModel{}
		}
		w.seatModels[name] = seatModel{model: model, effort: effort}
		return 200, heyaapi.SeatModelResponse{Name: name, Model: model, Effort: effort}, true
	case get && q.Path == "/api/task-options":
		tier := "high"
		return 200, heyaapi.TaskOptions{
			Models: []heyaapi.TaskOptionModel{
				{Choice: "anthropic/claude-opus-5-5", Selection: heyaapi.ModelRef{NS: "anthropic", ID: "claude-opus-5-5"}, Label: "Opus 5.5", Efforts: []*string{&tier}}, // l10n:content 演示模型
				{Choice: "openai/gpt-5.5", Selection: heyaapi.ModelRef{NS: "openai", ID: "gpt-5.5"}, Label: "GPT-5.5", Efforts: []*string{nil}},                          // l10n:content 演示模型
			},
			Computers: []heyaapi.TaskOptionComputer{{ID: "local", Name: "Demo Mac", Self: true}},
			Cells: []heyaapi.TaskCell{
				{Choice: "anthropic/claude-opus-5-5", Effort: &tier, Computer: "local", State: "ready", Billing: "subscription"},
				{Choice: "openai/gpt-5.5", Computer: "local", State: "ready", Billing: "subscription"},
			},
		}, false
	case get && q.Path == "/api/plugins":
		if s.english == nil {
			return 200, map[string]any{"plugins": []any{}}, false
		}
		return 200, map[string]any{"plugins": []map[string]string{{"name": "english"}}}, false
	case get && q.Path == "/app/today":
		return 200, demoToday(s.now()), false
	case get && q.Path == "/api/highlights":
		return 200, w.highlights(), false
	case q.Method == "POST" && q.Path == "/api/highlights/dismiss":
		var b struct {
			EventID int64  `json:"eventId"`
			Ref     string `json:"ref"`
		}
		q.decode(&b)
		kept := w.alerts[:0]
		for _, a := range w.alerts {
			if a.EventID != b.EventID || a.Ref != b.Ref {
				kept = append(kept, a)
			}
		}
		w.alerts = kept
		return 204, nil, true
	case q.Method == "POST" && q.Path == "/api/suggest":
		return 503, map[string]string{"error": "busy"}, false // no small model here: no grey text, as such a heya
	case get && q.Path == "/api/sessions":
		return 200, heyaapi.SessionsResponse{}, false
	case get && q.Path == "/api/seats/status":
		return 200, heyaapi.SeatStatusResponse{Dispatches: []heyaapi.Dispatch{}, DispatchToday: []heyaapi.DispatchToday{}, Seats: []heyaapi.SeatStatus{}, Quota: []heyaapi.Quota{}}, false
	case get && q.Path == "/app/team":
		return 200, heyaapi.Team{Guards: map[string]bool{}, Rules: []heyaapi.TeamRule{}, Fallback: map[string][]string{}, FallbackOwned: map[string]bool{}, DispatchOn: true, Recent: []heyaapi.RecentPick{}}, false
	case get && q.Path == "/app/ais":
		// The Agent page pairs an account with its 「agent/account」 source, then
		// shows the source's quota. The demo's Agent rows run on the
		// first seat's 「claude/subscription」 account.
		sub := "subscription"
		return 200, heyaapi.AIs{Sources: []heyaapi.AISource{{
			ID: demoAISource, Label: locales.AisSubscription(), Kind: "account", Vendor: "claude",
			Quota:  []heyaapi.QuotaWindow{{Window: "week", Used: 28}},
			Models: []heyaapi.AIModel{{Seat: "claude", Label: "opus", Cost: &sub, State: "idle", Dispatchable: true}}, // l10n:content 演示数据
		}}}, false
	case get && q.Path == "/api/relay":
		return 404, map[string]string{"error": "no relay"}, false // a heya without the relay: Heya asks nothing more
	case get && q.Path == "/api/skills":
		return 200, heyaapi.SkillsResponse{Installed: []heyaapi.InstalledSkill{}, Available: []heyaapi.SkillCatalogEntry{}}, false
	case get && q.Path == "/api/review":
		return 200, heyaapi.ReviewInfo{Machines: []string{demoDevice}, At: "23:30"}, false
	case get && (q.Path == "/api/review/recent" || q.Path == "/api/review/search"):
		return 200, w.review(q.q("q")), false
	case get && q.Path == "/api/projects":
		return 200, map[string]any{"projects": demoProjects()}, false
	case get && q.Path == "/api/accounts":
		yes := true
		return 200, heyaapi.AccountsResponse{Configured: true, Accounts: []heyaapi.Account{},
			Local: []heyaapi.LocalCLI{{Kind: "claude", CLI: "claude", Found: true, Version: "2.3.1", SignedIn: &yes, Added: true}, {Kind: "codex", CLI: "codex", Found: true, Version: "0.98.0", SignedIn: &yes, Added: true}}}, false
	case get && q.Path == "/api/ai/providers":
		return 200, map[string]any{"providers": []heyaapi.AIProvider{}, "legacy": []heyaapi.AILegacyProvider{}}, false
	case get && q.Path == "/app/usage":
		// 用量 ( 第⑤步): heya has read no limits or balances here, the page's empty state.
		return 200, heyaapi.AppUsage{Accounts: []heyaapi.UsageAccount{}, Balances: []heyaapi.UsageBalance{}}, false
	case get && q.Path == "/api/ai/presets":
		// 演示版列出示例预设，写操作仍限本机。
		return 200, map[string]any{"groups": []heyaapi.AIPresetGroup{{ID: "vendors", Label: "vendors", Items: []heyaapi.AIPresetItem{{ID: "deepseek", Name: "DeepSeek"}}}}}, false // l10n:content 演示供应商名称与协议分组 id
	case q.Method == "POST" && (q.Path == "/api/ai/providers/migrate" || q.Path == "/api/ai/providers" ||
		strings.HasPrefix(q.Path, "/api/ai/providers/") && (strings.HasSuffix(q.Path, "/sync-keep") || strings.HasSuffix(q.Path, "/sync-delete"))):
		return 403, map[string]string{"error": "local-only"}, false // nothing is installed or added from the web
	case get && q.Path == "/api/cloud/users":
		return 404, map[string]string{"error": "not found"}, false // the owner's admin page: not this heya's
	case get && q.Path == "/api/todos":
		return 200, heyaapi.TodoList{Items: []heyaapi.Todo{}, Pages: []string{}}, false
	}
	if strings.HasPrefix(q.Path, "/api/circle") {
		return s.circleRoute(q)
	}
	return 404, nil, false
}

func demoSeats() heyaapi.SeatsResponse {
	str := func(s string) *string { return &s }
	return heyaapi.SeatsResponse{
		Seats: []heyaapi.Seat{
			{Name: "claude", Label: "Claude Code", Adapter: "claude", Model: str("opus"), Effort: str("high"), Cost: "paid", CanMain: true, CanLead: true, Local: true}, // l10n:content 演示数据
			{Name: "codex", Label: "Codex", Adapter: "codex", Model: str("gpt-5.5"), Cost: "paid", CanLead: true, Local: true},
		},
		Main:  &heyaapi.MainSeat{Seat: "claude", Label: "Claude Code", Model: str("opus"), Effort: str("high")}, // l10n:content 演示数据
		Roles: heyaapi.SeatRoles{Write: []string{"claude"}, Review: []string{"codex"}, Draft: []string{"codex"}},
	}
}

// seats is GET /api/seats with the model and tier the page wrote, so the page
// reads back its own change.
func (w *world) seats() heyaapi.SeatsResponse {
	out := demoSeats()
	for i := range out.Seats {
		if set, ok := w.seatModels[out.Seats[i].Name]; ok {
			model, effort := set.model, set.effort
			out.Seats[i].Model, out.Seats[i].Effort = &model, &effort
		}
	}
	if out.Main != nil {
		if set, ok := w.seatModels[out.Main.Seat]; ok {
			model, effort := set.model, set.effort
			out.Main.Model, out.Main.Effort = &model, &effort
		}
	}
	return out
}

func demoSeatExists(name string) bool {
	for _, seat := range demoSeats().Seats {
		if seat.Name == name {
			return true
		}
	}
	return false
}

func (w *world) highlights() heyaapi.Highlights {
	return heyaapi.Highlights{Pending: heyaapi.HighlightsPending{Live: []heyaapi.Alert{}, Alerts: append([]heyaapi.HighlightItem{}, w.alerts...), Cards: w.pending().Items},
		Digests: append([]heyaapi.HighlightItem{}, w.digests...), Records: append([]heyaapi.HighlightItem{}, w.records...)}
}
