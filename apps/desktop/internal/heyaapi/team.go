package heyaapi

import (
	"context"
	"encoding/json"
	"net/http"
)

// Team and AIs follow docs/app-api.md; lane identifiers never become UI labels.
type TeamRule struct {
	ID         int64    `json:"id"`
	Revision   int      `json:"revision"`
	Kind       string   `json:"kind"`
	Lane       string   `json:"lane"`
	Seats      []string `json:"seats"`
	Origin     string   `json:"origin"`
	Uses       int      `json:"uses"`
	LastUsedAt *int64   `json:"lastUsedAt"`
	UpdatedAt  int64    `json:"updatedAt"`
}
type PickLane struct {
	Seat   *string `json:"seat"`
	Reason string  `json:"reason"`
	// ByDefault: the lane just followed the default split (heya marks it since; older picks say so in Reason).
	ByDefault bool `json:"byDefault"`
}
type RuleOffer struct {
	Kind  string `json:"kind"`
	Lane  string `json:"lane"`
	Seat  string `json:"seat"`
	Label string `json:"label"`
}

type TeamPick struct {
	Kind  *string             `json:"kind"`
	By    string              `json:"by"`
	Rule  *int64              `json:"rule"`
	Lanes map[string]PickLane `json:"lanes"`
}
type RecentPick struct {
	TaskID int64    `json:"taskId"`
	Title  string   `json:"title"`
	Pick   TeamPick `json:"pick"`
}
type Team struct {
	Guards        map[string]bool     `json:"guards"`
	Rules         []TeamRule          `json:"rules"`
	Fallback      map[string][]string `json:"fallback"`
	FallbackOwned map[string]bool     `json:"fallbackOwned"`
	FallbackLabel string              `json:"fallbackLabel"`
	UpdatedAt     int64               `json:"updatedAt"`
	DispatchOn    bool                `json:"dispatchOn"`
	// DraftOn is false when heya has no small model to write a rule draft; nil is a heya from before the field.
	DraftOn      *bool        `json:"draftOn"`
	DispatchNote string       `json:"dispatchNote"`
	Recent       []RecentPick `json:"recent"`
}
type AIRecent struct {
	ID       int64  `json:"id"`
	Title    string `json:"title"`
	Dispatch *struct {
		Owner     DispatchOwner `json:"owner"`
		State     string        `json:"state"`
		StartedAt int64         `json:"startedAt"`
	} `json:"dispatch"`
}
type AIModel struct {
	Seat         string    `json:"seat"`
	Source       string    `json:"source"`
	Maker        *string   `json:"maker"`
	Label        string    `json:"label"`
	Cost         *string   `json:"cost"`
	CostLabel    string    `json:"costLabel"`
	CanWrite     bool      `json:"canWrite"`
	ReadOnly     bool      `json:"readOnly"` // aiw turns it down for writing
	Dispatchable bool      `json:"dispatchable"`
	State        string    `json:"state"`
	Paused       bool      `json:"paused"`
	PauseReason  *string   `json:"pauseReason"`
	UsedBy       []string  `json:"usedBy"`
	Recent       *AIRecent `json:"recent"`
}
type AISource struct {
	QuotaAt int64  `json:"quotaAt"`
	ID      string `json:"id"`
	Label   string `json:"label"`
	Kind    string `json:"kind"`
	Vendor  string `json:"vendor"`
	Trusted bool   `json:"trusted"`
	// Billing is how the account is paid for: "subscription" or "metered"
	//; "" for a tool, one heya cannot tell, or an older heya.
	Billing string        `json:"billing"`
	Quota   []QuotaWindow `json:"quota"`
	Paused  bool          `json:"paused"`
	Models  []AIModel     `json:"models"`
}
type AIs struct {
	// Accounts are the 号s: nil from an older heya that does not send them.
	Accounts []AIAccount `json:"accounts"`
	Sources  []AISource  `json:"sources"`
}

// AIAccount is one 号 as heya counts them (docs/app-api.md「GET /app/ais」):
// the catalog entries on one sign-in or one key, their models once each.
type AIAccount struct {
	ID         string          `json:"id"` // the first entry, whose details the list opens
	Label      string          `json:"label"`
	Billing    string          `json:"billing"` // subscription, metered or free
	Credential string          `json:"credential"`
	Agents     []AIAccountItem `json:"agents"`
	Entries    []string        `json:"entries"` // agent/account, the first first
	SignedIn   *bool           `json:"signedIn"`
	Paused     bool            `json:"paused"`
	Quota      []QuotaWindow   `json:"quota"`
	QuotaAt    int64           `json:"quotaAt"`
	Models     []AIAccountItem `json:"models"`
	// FailedSeats are its seats whose last job failed; /api/seats/status says why.
	FailedSeats []string `json:"failedSeats"`
	// Fault is the last fault heya met using it, until it answers again or 24 hours pass; nil when none or from
	// an older heya.
	Fault *AIAccountFault `json:"fault"`
}

// AIAccountFault is a 号's last fault: kind auth, quota or other, at (ms) when heya met it.
type AIAccountFault struct {
	Kind string `json:"kind"`
	At   int64  `json:"at"`
}

// AIAccountItem is an Agent or a model of an AIAccount: its id and name.
type AIAccountItem struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}
type RuleDraft struct {
	Kind  string   `json:"kind"`
	Lane  string   `json:"lane"`
	Seats []string `json:"seats"`
	Error string   `json:"error"`
}

func (c *Client) Team(ctx context.Context) (Team, error) {
	var out Team
	_, data, err := c.perform(ctx, http.MethodGet, "/app/team", nil, performOptions{})
	if err == nil {
		err = decode(data, &out)
	}
	return out, err
}
func (c *Client) AIs(ctx context.Context) (AIs, error) {
	var out AIs
	_, data, err := c.perform(ctx, http.MethodGet, "/app/ais", nil, performOptions{})
	if err == nil {
		err = decode(data, &out)
	}
	return out, err
}

// ChangeTeam uses the signed client, including revision/updatedAt supplied by
// the snapshot being edited. A 409 stays an error; never retry it as a write.
func (c *Client) ChangeTeam(ctx context.Context, method, path string, value map[string]any) error {
	body, err := json.Marshal(value)
	if err != nil {
		return err
	}
	_, _, err = c.perform(ctx, method, path, body, performOptions{})
	return err
}
func (c *Client) DraftTeamRule(ctx context.Context, text string) (RuleDraft, error) {
	body, _ := json.Marshal(map[string]string{"text": text})
	_, data, err := c.perform(ctx, http.MethodPost, "/app/team/rules/draft", body, performOptions{})
	var out RuleDraft
	if err == nil {
		err = decode(data, &out)
	}
	return out, err
}
