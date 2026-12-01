package heyaapi

// Dispatch belongs to a main chat, task or public owner-session ID.
type DispatchOwner struct {
	Kind    string `json:"kind"`
	Task    int64  `json:"task,omitempty"`
	Session string `json:"session,omitempty"`
}
type Dispatch struct {
	Activity  *DispatchActivity `json:"activity,omitempty"`
	Owner     DispatchOwner     `json:"owner"`
	Seat      string            `json:"seat"`
	Repo      string            `json:"repo"`
	RO        bool              `json:"ro"`
	State     string            `json:"state"`
	StartedAt int64             `json:"startedAt"`
	Timeout   *float64          `json:"timeout,omitempty"`
	EndedAt   *int64            `json:"endedAt,omitempty"`
	Error     *string           `json:"error,omitempty"`
}

// DispatchActivity holds the latest five actions, newest first. Times are milliseconds.
type DispatchActivity struct {
	Steps  []DispatchActivityStep `json:"steps"`
	LastAt int64                  `json:"lastAt"`
}
type DispatchActivityStep struct {
	Text string `json:"text"`
	At   int64  `json:"at"`
}
