package heyaapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// AgentsPage is the transition API: revisions are opaque strings, not counters.
type AgentPick struct {
	Agent   string `json:"agent"`
	Account string `json:"account"`
	Model   string `json:"model"`
	Effort  string `json:"effort,omitempty"`
}

func (p AgentPick) ModelKey() string {
	// Match JavaScript encodeURIComponent, including model IDs with /, @ or spaces.
	model := strings.NewReplacer("+", "%20", "%21", "!", "%27", "'", "%28", "(", "%29", ")", "%2A", "*").Replace(url.QueryEscape(p.Model))
	if p.Effort != "" {
		model += "@" + p.Effort
	}
	return model
}
func (p AgentPick) Key() string { return p.Agent + "/" + p.Account + ":" + p.ModelKey() }

type AgentAssignment struct {
	Kind string     `json:"kind"`
	Pick *AgentPick `json:"pick,omitempty"`
}
type AgentLane struct {
	Primary AgentAssignment `json:"primary"`
	Backups []AgentPick     `json:"backups"`
}
type AgentPause struct {
	Target string `json:"target"`
	Paused bool   `json:"paused"`
}
type AgentTeam struct {
	Main AgentPick `json:"main"`
	// MainBackups stand in for main, in order, when it cannot answer ( ④c1).
	MainBackups []AgentPick          `json:"mainBackups"`
	Hand        map[string]AgentLane `json:"hand"`
	Rev         string               `json:"rev"`
}
type AgentModel struct {
	AliasOf            string   `json:"aliasOf,omitempty"`
	AllowDefaultEffort bool     `json:"allowDefaultEffort"`
	ID                 string   `json:"id"`
	Label              string   `json:"label"`
	Efforts            []string `json:"efforts"`
	DefaultEffort      string   `json:"defaultEffort"`
	On                 bool     `json:"on"`
	PausedPicks        []string `json:"pausedPicks"`
	Maker              string   `json:"maker,omitempty"` // who serves it, when the catalog says
}
type AgentAccount struct {
	ToolKind     string `json:"toolKind,omitempty"`
	TextResearch bool   `json:"textResearch,omitempty"`
	ToolAccount  string `json:"toolAccount,omitempty"`
	ReadOnlyOK   bool   `json:"readOnlyOk"`
	Identity     string `json:"identity,omitempty"`
	APIHost      string `json:"apiHost,omitempty"`
	ID           string `json:"id"`
	Label        string `json:"label"`
	// Credential is the account's name in the credential table, the same name
	// GET /api/accounts lists. A local sign-in or a free tool has none.
	Credential string       `json:"credential,omitempty"`
	Cost       string       `json:"cost"`
	Private    bool         `json:"private"`
	Trusted    bool         `json:"trusted"`
	On         bool         `json:"on"`
	FreeOnly   bool         `json:"freeOnly"`
	Default    string       `json:"default"`
	Models     []AgentModel `json:"models"`
}
type AgentRow struct {
	Kind          string `json:"kind,omitempty"`
	DispatchRange string `json:"dispatchRange,omitempty"`
	Version       string `json:"version,omitempty"`
	VersionError  string `json:"versionError,omitempty"`
	ReadOnlyOK    bool   `json:"readOnlyOk"`
	Unsupported   bool   `json:"unsupported,omitempty"`
	InstallHint   string `json:"installHint,omitempty"`
	LoginHint     string `json:"loginHint,omitempty"`
	ID            string `json:"id"`
	Label         string `json:"label"`
	Installed     *bool  `json:"installed"`
	SignedIn      *bool  `json:"signedIn"`
	On            bool   `json:"on"`
	// LeadOnly: it chats and leads tasks, never takes a handed job (Claude API direct).
	LeadOnly bool           `json:"leadOnly,omitempty"`
	Accounts []AgentAccount `json:"accounts"`
}
type CheckSuggestion struct {
	Pick   AgentPick `json:"pick"`
	Label  string    `json:"label"`
	Reason string    `json:"reason"`
}

type AgentsPage struct {
	CheckSuggestion *CheckSuggestion  `json:"checkSuggestion,omitempty"`
	Connectable     []AgentRow        `json:"connectable,omitempty"`
	Team            AgentTeam         `json:"team"`
	Agents          []AgentRow        `json:"agents"`
	Labels          map[string]string `json:"labels"`
	Rev             string            `json:"rev"`
	// CheckSameMaker: keys of 做完把关 entries of main's own maker; with 「换一家公司检查」 on they are skipped.
	CheckSameMaker []string `json:"checkSameMaker"`
	// MainAutoMetered: nobody chose main and the default landed on an account billed by use (需求屏 8).
	MainAutoMetered bool `json:"mainAutoMetered"`
	// SyncSkipped: what another computer's division named and this one does not have, left as it was.
	SyncSkipped        []string `json:"syncSkipped"`
	DivisionSyncIssues []struct {
		Computer string   `json:"computer"`
		Labels   []string `json:"labels"`
	} `json:"divisionSyncIssues"`
}
type AgentsChange struct {
	Rev      string      `json:"rev"`
	Defaults []AgentPick `json:"defaults,omitempty"`
	Main     *AgentPick  `json:"main,omitempty"`
	// MainBackups replaces main's backups when set; an empty list clears them.
	MainBackups *[]AgentPick         `json:"mainBackups,omitempty"`
	Lanes       map[string]AgentLane `json:"lanes,omitempty"`
	Pauses      []AgentPause         `json:"pauses,omitempty"`
}

func (c *Client) Agents(ctx context.Context) (AgentsPage, error) {
	_, data, err := c.perform(ctx, http.MethodGet, "/app/agents", nil, performOptions{})
	var out AgentsPage
	if err == nil {
		err = decode(data, &out)
	}
	return out, err
}
func (c *Client) ChangeAgents(ctx context.Context, change AgentsChange) (AgentsPage, error) {
	body, err := json.Marshal(change)
	if err != nil {
		return AgentsPage{}, err
	}
	_, data, err := c.perform(ctx, http.MethodPut, "/app/agents/team", body, performOptions{})
	var out AgentsPage
	if err == nil {
		err = decode(data, &out)
	}
	return out, err
}

func (c *Client) AnswerCheckSuggestion(ctx context.Context, rev string, pick AgentPick, accept bool) (AgentsPage, error) {
	body, err := json.Marshal(struct {
		Rev    string `json:"rev"`
		Accept bool   `json:"accept"`
	}{rev, accept})
	if err != nil {
		return AgentsPage{}, err
	}
	_, data, err := c.perform(ctx, http.MethodPost, "/app/agents/check-suggestion", body, performOptions{header: map[string]string{"If-Match": strconv.Quote(pick.Key())}})
	var out AgentsPage
	if err == nil {
		err = decode(data, &out)
	}
	return out, err
}
