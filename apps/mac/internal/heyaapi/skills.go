package heyaapi

import (
	"context"
	"encoding/json"
	"net/http"
)

// Skills follows docs/app-api.md「技能」 and src/skills' public value types.
type SkillUses struct {
	Scripts  []string `json:"scripts"`
	Network  string   `json:"network"`
	Secrets  string   `json:"secrets"`
	Declared bool     `json:"declared"`
	Notes    []string `json:"notes"`
	Hints    []string `json:"hints"`
}
type SkillGithubSource struct {
	URL    string `json:"url"`
	Owner  string `json:"owner"`
	Repo   string `json:"repo"`
	Commit string `json:"commit"`
	Path   string `json:"path"`
}
type SkillOrigin struct {
	Kind    string             `json:"kind"`
	Source  *SkillGithubSource `json:"source,omitempty"`
	Version int                `json:"version,omitempty"`
	SHA256  string             `json:"sha256,omitempty"`
	Program string             `json:"program,omitempty"` // borrowed: claude, codex or agents
}

// ElsewhereSkill is a skill another program keeps on this Mac and Heya does not use yet.
type ElsewhereSkill struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Program     string `json:"program"`
	Dir         string `json:"dir"`
}
type SkillUpdate struct {
	Version int `json:"version"`
}
type SkillWithdrawn struct {
	Reason  string `json:"reason"`
	Blocked bool   `json:"blocked"`
}
type InstalledSkill struct {
	Name        string          `json:"name"`
	Title       *string         `json:"title"`
	Description string          `json:"description"`
	Dir         string          `json:"dir"`    // where it is on the Mac heya runs on
	Linked      bool            `json:"linked"` // a link to a folder kept elsewhere: removing it leaves the folder
	Group       string          `json:"group"`
	Origin      SkillOrigin     `json:"origin"`
	Enabled     bool            `json:"enabled"`
	Uses        SkillUses       `json:"uses"`
	Changed     bool            `json:"changed"`
	Problem     *string         `json:"problem"`
	Update      *SkillUpdate    `json:"update"`
	Withdrawn   *SkillWithdrawn `json:"withdrawn"`
}
type SkillCatalogEntry struct {
	Name        string    `json:"name"`
	Title       string    `json:"title"`
	Description string    `json:"description"`
	Version     int       `json:"version"`
	SHA256      string    `json:"sha256"`
	Bytes       int64     `json:"bytes"`
	Uses        SkillUses `json:"uses"`
	MinAPI      int       `json:"minApi"`
}
type SkillsResponse struct {
	Managed   bool                `json:"managed"`
	Installed []InstalledSkill    `json:"installed"`
	Available []SkillCatalogEntry `json:"available"`
	Elsewhere []ElsewhereSkill    `json:"elsewhere"`
	Catalog   struct {
		FetchedAt *string `json:"fetchedAt"`
		Error     *string `json:"error"`
	} `json:"catalog"`
}
type SkillSource struct {
	Store  string `json:"store,omitempty"`
	Path   string `json:"path,omitempty"`
	Github string `json:"github,omitempty"`
}
type SkillPlanRequest struct {
	From   *SkillSource `json:"from,omitempty"`
	Update string       `json:"update,omitempty"`
}
type SkillReplacement struct {
	Group   string `json:"group"`
	Version *int   `json:"version"`
	Changed bool   `json:"changed"`
}
type SkillFile struct {
	Path  string `json:"path"`
	Bytes int64  `json:"bytes"`
}
type SkillPlan struct {
	ID          string            `json:"id"`
	Name        string            `json:"name"`
	Description string            `json:"description"`
	Origin      SkillOrigin       `json:"origin"`
	Files       []SkillFile       `json:"files"`
	Bytes       int64             `json:"bytes"`
	Uses        SkillUses         `json:"uses"`
	Replaces    *SkillReplacement `json:"replaces"`
	Confirm     []string          `json:"confirm"`
}

func (c *Client) skillCall(ctx context.Context, method, path string, value, out any) error {
	var body []byte
	var err error
	if value != nil {
		body, err = json.Marshal(value)
		if err != nil {
			return err
		}
	}
	_, data, err := c.perform(ctx, method, path, body, performOptions{slow: path == "/api/skills/plan" || path == "/api/skills/refresh"})
	if err == nil && out != nil {
		err = decode(data, out)
	}
	return err
}
func (c *Client) Skills(ctx context.Context) (SkillsResponse, error) {
	var out SkillsResponse
	err := c.skillCall(ctx, http.MethodGet, "/api/skills", nil, &out)
	return out, err
}
func (c *Client) RefreshSkills(ctx context.Context) (SkillsResponse, error) {
	var out SkillsResponse
	err := c.skillCall(ctx, http.MethodPost, "/api/skills/refresh", nil, &out)
	return out, err
}
func (c *Client) PlanSkill(ctx context.Context, request SkillPlanRequest) (SkillPlan, error) {
	var out SkillPlan
	err := c.skillCall(ctx, http.MethodPost, "/api/skills/plan", request, &out)
	return out, err
}
func (c *Client) ApplySkill(ctx context.Context, id string, confirmed []string) (string, error) {
	if confirmed == nil {
		confirmed = []string{}
	}
	var out struct {
		Name string `json:"name"`
	}
	err := c.skillCall(ctx, http.MethodPost, "/api/skills/apply", struct {
		ID        string   `json:"id"`
		Confirmed []string `json:"confirmed"`
	}{id, confirmed}, &out)
	return out.Name, err
}
func (c *Client) SetSkillEnabled(ctx context.Context, name string, enabled bool) error {
	return c.skillCall(ctx, http.MethodPost, "/api/skills/set", struct {
		Name    string `json:"name"`
		Enabled bool   `json:"enabled"`
	}{name, enabled}, nil)
}
func (c *Client) RemoveSkill(ctx context.Context, name string) error {
	return c.skillCall(ctx, http.MethodPost, "/api/skills/remove", map[string]string{"name": name}, nil)
}

// BorrowSkill gives Heya a skill another program keeps, by a link; UnborrowSkill takes the
// link back and leaves the other program's folder alone.
func (c *Client) BorrowSkill(ctx context.Context, name string) error {
	return c.skillCall(ctx, http.MethodPost, "/api/skills/borrow", map[string]string{"name": name}, nil)
}
func (c *Client) UnborrowSkill(ctx context.Context, name string) error {
	return c.skillCall(ctx, http.MethodPost, "/api/skills/unborrow", map[string]string{"name": name}, nil)
}
