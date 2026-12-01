package heyaapi

// TaskActivity is the line under a task's title: what it is doing now,
// worked out by the server from the same facts and rules as the list's column.
// Kind is done, working, background, child, you, quiet or waiting.
type TaskActivity struct {
	Kind      string `json:"kind"`
	Step      string `json:"step,omitempty"`
	Label     string `json:"label,omitempty"`
	StartedAt int64  `json:"startedAt,omitempty"`
	Count     int    `json:"count,omitempty"`
	// Moving says it is at work now: a turn under way or work it left running, whatever Kind says.
	// Missing moving does not infer current work from the status line.
	Moving *bool `json:"moving,omitempty"`
	// child: the subtask it waits on, and what that one does now.
	ID         int64            `json:"id,omitempty"`
	Title      string           `json:"title,omitempty"`
	Background []TaskBackground `json:"background,omitempty"`
	// you: why the owner is waited on and how many cards.
	Reason       string               `json:"reason,omitempty"`
	Cards        int                  `json:"cards,omitempty"`
	ReportRef    string               `json:"reportRef,omitempty"`
	ClaudeAlert  bool                 `json:"claudeAlert,omitempty"`
	Decide       bool                 `json:"decide,omitempty"`
	Who          *TaskActivityWho     `json:"who,omitempty"`
	MoreChildren int                  `json:"moreChildren,omitempty"`
	Why          string               `json:"why,omitempty"`
	Actions      []TaskActivityAction `json:"actions,omitempty"`
	// quiet: how long nothing moved, and whether that is past the stuck limit.
	Since   int64 `json:"since,omitempty"`
	Minutes int   `json:"minutes,omitempty"`
	Stuck   bool  `json:"stuck,omitempty"`
}

type TaskActivityWho struct {
	ID    int64  `json:"id"`
	Title string `json:"title"`
}

type TaskActivityAction struct {
	ID        string `json:"id"`
	MessageID string `json:"messageId,omitempty"`
	Label     string `json:"label"`
	Method    string `json:"method"`
	Path      string `json:"path"`
	Body      *struct {
		Text string `json:"text"`
	} `json:"body,omitempty"`
}

// TaskBackground is a command or an agent a task session runs in the
// background, which goes on after the turn ends and the task shows idle.
type TaskBackground struct {
	// Kind is command or agent; a server before it gives none, for a command.
	Kind      string `json:"kind,omitempty"`
	Label     string `json:"label"`
	StartedAt int64  `json:"startedAt"`
	ActiveAt  *int64 `json:"activeAt,omitempty"`
	// Service is a command left up on purpose, a dev server or a watcher, by
	// what it was said to be for or its command line, never by how long it
	// runs: listed, but the task is not Running for it.
	Service bool `json:"service,omitempty"`
}
