package heyaapi

type TaskUndo struct {
	Reason      string    `json:"reason,omitempty"`
	AutoWakeups int       `json:"autoWakeups,omitempty"`
	Mode        string    `json:"mode,omitempty"`
	Step        *TaskUndo `json:"step,omitempty"`
	Turn        *TaskUndo `json:"turn,omitempty"`
	Supported   bool      `json:"supported"`
	Request     string    `json:"request"`
	Revision    string    `json:"revision"`
	Tools       []string  `json:"tools"`
}

// TaskDetail is GET /api/tasks/<id>.
type TaskDetail struct {
	Autopilot *TaskAutopilot      `json:"autopilot,omitempty"`
	Undo      TaskUndo            `json:"undo"`
	Task      Task                `json:"task"`
	Timeline  []TaskTimelineEntry `json:"timeline"`
}

// TaskTimelineEntry is one line of a task's timeline. Words to the task
// (heya, owner) carry their queue frame ID and where they stand: queued,
// sending or sent (the turn has them), answered, interrupted or uncertain.
type TaskTimelineEntry struct {
	Kind        string       `json:"kind"` // heya, owner, report, review
	At          int64        `json:"at"`
	Text        string       `json:"text"`
	ID          int64        `json:"id,omitempty"`
	Status      string       `json:"status,omitempty"`
	Attachments []Attachment `json:"attachments,omitempty"` // images
	Files       []FileInfo   `json:"files,omitempty"`
	// Note marks words heya added to a task after its start: relay is
	// more to go on, allow a new dispatch, its text the new list. Cause is
	// the owner's message in the main chat that heya acted on. A daemon
	// before  sends neither; the start's words have neither.
	Note string `json:"note,omitempty"`
	// Screen marks a notice of a start stopped on a screen: "login" Codex's sign-in,
	// "look" any other; Heya offers the task's terminal under it.
	Screen string `json:"screen,omitempty"`
	// StartExit marks heya's notice that it gave up an Agent that exits as soon
	// as it starts: Heya offers the check-up and feedback under it,
	// read from this field, never from the notice's words.
	StartExit bool           `json:"startExit,omitempty"`
	Cause     *TimelineCause `json:"cause,omitempty"`
	// Ref names a report or heya's word on one, for the owner's words that
	// answer it. Reply is the one the owner's words answer: its kind,
	// time and start, or only Ref once it left the page.
	Ref   string     `json:"ref,omitempty"`
	Reply *TaskReply `json:"reply,omitempty"`
	// Handoff is the command a report hands to heya: under 「交给 heya：」,
	// for the main session to run; a click on its button sends it there.
	Handoff string `json:"handoff,omitempty"`
	// Outputs is how many files a report named for the Outputs page.
	Outputs int `json:"outputs,omitempty"`
}

// TaskReply is a report, or heya's word on one, that the owner's words in a
// task answer.
type TaskReply struct {
	Ref  string `json:"ref"`
	Kind string `json:"kind,omitempty"`
	At   int64  `json:"at,omitempty"`
	Text string `json:"text,omitempty"`
	// Quote is the part of it the owner selected to answer, whole;
	// empty when they answered all of it.
	Quote string `json:"quote,omitempty"`
}

// TimelineCause is the owner's message in the main chat behind heya's words
// to a task: its in event and when it was written.
type TimelineCause struct {
	EventID int64 `json:"eventId"`
	At      int64 `json:"at"`
}
