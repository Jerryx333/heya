package heyaapi

// TaskPlan is the acceptance steps a task reported when it started (//): Done of Total for the list, every step on the task page.
// Dropped counts the steps the owner called off: they are not in Total.
// Earlier is the rounds reported before this one, oldest first (detail only).
type TaskPlan struct {
	Done    int         `json:"done"`
	Total   int         `json:"total"`
	Dropped int         `json:"dropped,omitempty"`
	Steps   []PlanStep  `json:"steps,omitempty"` // list and detail
	Earlier []PlanRound `json:"earlier,omitempty"`
}

// PlanAcceptance is the evidence recorded for a completed step.
type PlanAcceptance struct {
	Kind    string `json:"kind"`
	Command string `json:"command,omitempty"`
	Output  string `json:"output,omitempty"`
	Path    string `json:"path,omitempty"`
	Reason  string `json:"reason,omitempty"`
}

// PlanStep is one step of a task's plan; Dropped when it was called off.
type PlanStep struct {
	Acceptance *PlanAcceptance `json:"acceptance,omitempty"`
	Text       string          `json:"text"`
	Done       bool            `json:"done"`
	Dropped    bool            `json:"dropped,omitempty"`
}

// PlanRound is a plan the task reported before its current one.
type PlanRound struct {
	Done    int        `json:"done"`
	Total   int        `json:"total"`
	Dropped int        `json:"dropped,omitempty"`
	At      int64      `json:"at"`
	Steps   []PlanStep `json:"steps"`
}

// TaskThen is a schedule that runs once the task is done (「某单做完后」).
type TaskThen struct {
	ID    int64  `json:"id"`
	Title string `json:"title"`
}
