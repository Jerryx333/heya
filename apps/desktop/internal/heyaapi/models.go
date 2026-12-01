package heyaapi

import "encoding/json"

// Event is one row of the conversation event table, as /api/history and the
// SSE event frames carry it. Unknown kinds, types and fields are kept as
// strings or ignored, as the contract asks.
type Event struct {
	ID        int64  `json:"id"`
	Kind      string `json:"kind"` // in, out, session, decision, withdrawn, or one this client does not know
	Outlet    string `json:"outlet,omitempty"`
	Text      string `json:"text"`
	CreatedAt int64  `json:"createdAt"`
	// in events.
	Via      string `json:"via,omitempty"`      // discord, app, schedule
	Schedule string `json:"schedule,omitempty"` // a scheduled job's name, when Via is schedule
	ClientID string `json:"clientId,omitempty"`
	Handled  string `json:"handled,omitempty"` // command, approval, question
	Quote    *Quote `json:"quote,omitempty"`
	// session events.
	Reason string `json:"reason,omitempty"` // new, context, idle
	// out events.
	Type        string       `json:"type,omitempty"` // reply, notice, approval, question, image
	Approval    *Approval    `json:"approval,omitempty"`
	Question    *Question    `json:"question,omitempty"`
	Attachments []Attachment `json:"attachments,omitempty"` // images
	Files       []FileInfo   `json:"files,omitempty"`       // other files the owner sent
	// Tasks are the tasks a reply answers the reports of: the chat shows one
	// line, the tasks the whole reply.
	Tasks []int64 `json:"tasks,omitempty"`
	// TaskLines are what the reply says about each of them, in a sentence.
	TaskLines []TaskLine `json:"taskLines,omitempty"`
	// Excerpt is the start of a long reply to scheduled jobs, shown until
	// the owner opens the whole.
	Excerpt string `json:"excerpt,omitempty"`
	// Took is how long the turn a reply ended took, in milliseconds; 0 on a
	// reply from before 2026-11-02.
	Took int64 `json:"took,omitempty"`
	// Category is which kind of message this is, for the 要事 page:
	// alert, approval, question, digest, record, receipt, chatter; "" from
	// an older heya, and one this client does not know reads chatter.
	Category  string `json:"category,omitempty"`
	Task      int64  `json:"task,omitempty"`
	AlertKind string `json:"alertKind,omitempty"`
	// decision events. They are top-level fields, not a nested object.
	Target   string `json:"target,omitempty"`
	TargetID string `json:"targetId,omitempty"`
	Status   string `json:"status,omitempty"`
	Index    *int   `json:"index,omitempty"`
	// withdrawn events: the in event of the queued message the owner took back.
	EventID int64  `json:"eventId,omitempty"`
	Answer  string `json:"answer,omitempty"`
	// replyTo is reserved for phase 2 and its shape is not defined; keep it.
	ReplyTo json.RawMessage `json:"replyTo,omitempty"`
}

// Decision returns the decision fields of a kind:decision event, or nil.
func (e Event) Decision() *Decision {
	if e.Kind != "decision" || e.TargetID == "" {
		return nil
	}
	return &Decision{Target: e.Target, TargetID: e.TargetID, Status: e.Status, Index: e.Index, Answer: e.Answer}
}

// Decision is what a decision event says about one approval or question.
type Decision struct {
	Target   string
	TargetID string
	Status   string
	Index    *int
	Answer   string
}

// Approval is an approval card.
type Approval struct {
	ID        string `json:"id"`
	Tool      string `json:"tool"`
	Preview   string `json:"preview"`
	ExpiresAt int64  `json:"expiresAt"`
	Task      *int64 `json:"task,omitempty"`
	Summary   string `json:"summary,omitempty"`
	Label     string `json:"label,omitempty"`
	Why       string `json:"why,omitempty"`
	// Detail is a step's plain lines (what it deletes and sends, the file, the
	// arguments); nil from servers that send only the preview.
	Detail *string `json:"detail,omitempty"`
}

// Question is one sub-question of a question card, or a plan to confirm.
type Question struct {
	ID        string       `json:"id"`
	Index     int          `json:"index"`
	Kind      string       `json:"kind"` // ask, plan
	Item      QuestionItem `json:"item"`
	ExpiresAt int64        `json:"expiresAt"`
}

// QuestionItem is what one sub-question asks.
type QuestionItem struct {
	Question    string           `json:"question"`
	Header      string           `json:"header,omitempty"`
	Options     []QuestionOption `json:"options"`
	MultiSelect bool             `json:"multiSelect"`
}

// QuestionOption is one choice of a question.
type QuestionOption struct {
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
}

// Quote is a late answer's reference to the question it answers.
type Quote struct {
	Target string `json:"target"`
	ID     string `json:"id"`
	Index  int    `json:"index"`
}

// Attachment is an image on an event.
type Attachment struct {
	ID   string `json:"id"`
	Mime string `json:"mime,omitempty"`
	Size int64  `json:"size,omitempty"`
	Name string `json:"name,omitempty"`
	Kind string `json:"kind,omitempty"` // "file" for a non-image; absent for an image
}

// TaskLine is one task's line in the chat from a reply about it.
type TaskLine struct {
	Task int64  `json:"task"`
	Line string `json:"line"`
}

// HistoryPage is GET /api/history: events newest first, plus the table's bounds.
type HistoryPage struct {
	Events    []Event `json:"events"`
	Oldest    int64   `json:"oldest"`
	Watermark int64   `json:"watermark"`
}

// PairResponse is POST /api/pair.
type PairResponse struct {
	DeviceID    string `json:"deviceId"`
	Fingerprint string `json:"fingerprint"`
	Status      string `json:"status"`
}

// MeResponse is GET /api/me.
type MeResponse struct {
	LocalSocket   string `json:"localSocket,omitempty"`
	LocalInstance string `json:"localInstance,omitempty"`
	DeviceID      string `json:"deviceId"`
	Name          string `json:"name"`
	Fingerprint   string `json:"fingerprint"`
	Status        string `json:"status"`
	// Locked: heya in Heya for friends stopped working, "removed", "offline" or "unjoined".
	Locked string `json:"locked,omitempty"`
}

// SendResponse is a message or task message the daemon took.
type SendResponse struct {
	RequestID string `json:"requestId"`
}

// PendingList is GET /api/pending.
type PendingList struct {
	Items []PendingItem `json:"items"`
}

// PendingItem is one approval, or one sub-question, still waiting for the owner.
type PendingItem struct {
	Target    string    `json:"target"` // approval, question
	ID        string    `json:"id"`
	Index     *int      `json:"index,omitempty"`
	Outlet    string    `json:"outlet"`
	CreatedAt int64     `json:"createdAt"`
	ExpiresAt int64     `json:"expiresAt"`
	EventID   int64     `json:"eventId"`
	Approval  *Approval `json:"approval,omitempty"`
	Question  *Question `json:"question,omitempty"`
	// Task is the task whose page shows the card, 0 absent. A subtask's card
	// names the top ancestor that shows and answers it, Child the
	// subtask itself; both absent from a heya before them.
	Task        *int64 `json:"task,omitempty"`
	Child       *int64 `json:"child,omitempty"`
	ClaudeAlert bool   `json:"claudeAlert,omitempty"`
	// Answered is only meaningful for a question: answered sub-questions stay
	// listed until the whole question is done.
	Answered bool `json:"answered"`
}

// CardResult is the outcome of answering an approval or a question. A 409 is
// an outcome, not an error: the card was decided elsewhere, expired or ended.
type CardResult struct {
	Status   string
	Text     string
	Conflict bool
}

// Task is one item of GET /api/tasks, and the task inside a detail.
type Task struct {
	RuleOffer   *RuleOffer `json:"ruleOffer,omitempty"`
	Pick        *TeamPick  `json:"pick,omitempty"`
	PausedAIs   []string   `json:"pausedAis,omitempty"`
	StopBlocked []string   `json:"stopBlocked,omitempty"` // stopped for a used-up quota: seats it may not move to
	// LeadPick is the full pick a seat alias stands for (agent/account:model@effort), for the model menu.
	LeadPick     *string   `json:"leadPick,omitempty"`
	Locked       *TaskLock `json:"locked,omitempty"` // only these makers' models work on it
	LatestReport string    `json:"latestReport"`
	ClosedAt     *int64    `json:"closedAt"`   // closure time in milliseconds, nil for older tasks
	ReportedAt   int64     `json:"reportedAt"` // the latest report's time, 0 for none
	Unseen       bool      `json:"unseen"`
	DisplayState string    `json:"displayState"`
	Incomplete   bool      `json:"incomplete,omitempty"`
	// Column is the group heya puts it in: you, running, waiting,
	// done or closed; ColumnReason why (card, error, stuck, decide, do, halfway,
	// asking, background, scheduled…). Empty from a heya before them: the app
	// groups by DisplayState as it did.
	Column       string      `json:"column,omitempty"`
	Icon         string      `json:"icon,omitempty"`
	ColumnReason string      `json:"columnReason,omitempty"`
	WaitReason   *WaitReason `json:"waitReason,omitempty"`
	// Activity is what the task is doing now, from the detail: the line
	// under its title. Nil from an older heya.
	Activity *TaskActivity `json:"activity,omitempty"`
	// WaitingFor is what a task in 在等别的 waits for: its soonest schedule.
	WaitingFor *TaskWaitingFor `json:"waitingFor,omitempty"`
	Decide     bool            `json:"decide"`           // done, but the last report asks the owner to decide
	Asks       bool            `json:"asks,omitempty"`   // what Decide waits on is a question, 「问你：」
	Advice     bool            `json:"advice,omitempty"` // the report has a line opening with 「要你定：」: 「按建议做」 goes under it
	Stuck      string          `json:"stuck,omitempty"`  // why an errored task stopped, in a line
	// A task another started is part of it while it is open: Parent names it on the
	// child's detail, Children lists a parent's on its detail, ChildNeeds says which child
	// put a parent in Needs you and why, in the list.
	Parent     int64       `json:"parent,omitempty"`
	Children   []TaskChild `json:"children,omitempty"`
	ChildNeeds []TaskChild `json:"childNeeds,omitempty"`
	// ChildCounts is how many direct children a listed task has, by column:
	// its row's bar and 做完/总数. Only on the list's rows, not on a child's detail.
	ChildCounts *TaskChildCounts `json:"childCounts,omitempty"`
	// ChildRunning is the child that keeps this task under way when its own
	// turn has ended: that child's number and title, and the step it is
	// on when known.
	ChildRunning *TaskChildRunning `json:"childRunning,omitempty"`
	Gist         string            `json:"gist,omitempty"` // optional report summary
	Pinned       bool              `json:"pinned"`         // the owner pinned it to the top of the list, on every device
	Later        bool              `json:"later"`          // the owner kept it for later, under Later, on every device
	ID           int64             `json:"id"`
	Title        string            `json:"title"`
	Status       string            `json:"status"`
	CreatedAt    int64             `json:"createdAt"`
	Dir          string            `json:"dir"`
	// Cwd is the task's whole directory (detail only). CwdAuto is "path" or
	// "name" when heya chose it from what the task says, empty when
	// it was given, kept by the owner, or the default.
	Cwd     string `json:"cwd,omitempty"`
	CwdAuto string `json:"cwdAuto,omitempty"`
	Machine string `json:"machine,omitempty"` // the other Mac it runs on; empty for this one
	// Computer is the other computer the whole task moved to, in
	// the list; nil for one running here.
	Computer *TaskComputer `json:"computer,omitempty"`
	Kind     string        `json:"kind"`
	Seat     *string       `json:"seat,omitempty"`  // null on tasks started before phase 3
	Model    *string       `json:"model,omitempty"` // as the task started; null for the tool's own
	Effort   *string       `json:"effort,omitempty"`
	// Selection is the model contract of a task another computer runs exactly: its model and
	// tier, with no account here; nil for a task of this Mac's and from an older heya.
	Selection *Selection `json:"selection,omitempty"`
	Step      *TaskStep  `json:"step,omitempty"` // in the list and the detail, for a running or idle task
	// TurnAt is when a running task's turn began, kept by the server
	// across a restart that forgets the steps; 0 otherwise or from an older one.
	TurnAt int64 `json:"turnAt,omitempty"`
	// Background is the shell commands and agents the task left running: the
	// detail's for a running or idle task, the list's for an idle one.
	Background []TaskBackground `json:"background,omitempty"`
	// Actual is the model and tier its session really runs on (detail only);
	// nil before its first message or from an older server.
	Actual *TaskActual `json:"actual,omitempty"`
	// DirWait is set while the task waits for another to finish with its
	// directory; the owner can let it go ahead (GoTask).
	DirWait *TaskDirWait `json:"dirWait,omitempty"`
	// Usage is what the task spent: tokens and time (detail only); nil
	// with nothing to read or from an older server.
	Usage *TaskUsage `json:"usage,omitempty"`
	// Plan is the steps the task reported and how many are done; nil
	// for one that reported none. Then is what runs once it is done (detail).
	Orders   []TaskOrder     `json:"orders,omitempty"`
	Handsoff []HandsOffEvent `json:"handsoff,omitempty"`
	Plan     *TaskPlan       `json:"plan,omitempty"`
	Then     []TaskThen      `json:"then,omitempty"`
}

// TaskUsage is a task's tokens and time, its own sessions and its dispatches
// together. Tokens is nil when no part could be read (unknown, not 0); Unknown
// counts the sessions and runs that could not be.
type TaskUsage struct {
	TaskTokens
	Tokens   *int64      `json:"tokens"`
	ActiveMs int64       `json:"activeMs"`
	Unknown  int         `json:"unknown"`
	Parts    []UsagePart `json:"parts"`
	// Context is the newest session's context as of its latest call (:
	// what the header shows); nil before that call.
	Context *int64 `json:"context"`
	// CostUsd is the priced parts at the providers' list prices (	//), not money paid: heya runs on subscriptions; nil when none is
	// priced. Unpriced is the tokens of parts with no price.
	CostUsd  *float64 `json:"costUsd"`
	Unpriced int64    `json:"unpriced"`
}

// UsagePart is one group of it: the task itself or a dispatch, by seat and model.
type UsagePart struct {
	TaskTokens
	Kind     string  `json:"kind"` // task or dispatch
	Seat     *string `json:"seat"`
	Model    *string `json:"model"`
	Runs     int     `json:"runs"`
	Unknown  int     `json:"unknown"`
	Tokens   *int64  `json:"tokens"`
	ActiveMs *int64  `json:"activeMs"`
	// CostUsd is its tokens at the model's list price, nil without; CostFrom
	// is "seat" when only the seat's configured model priced it.
	CostUsd  *float64 `json:"costUsd"`
	CostFrom *string  `json:"costFrom"`
}

// TaskTokens are the four kinds of tokens; their sum is the Tokens beside them.
type TaskTokens struct {
	Input      int64 `json:"input"`
	Output     int64 `json:"output"`
	CacheRead  int64 `json:"cacheRead"`
	CacheWrite int64 `json:"cacheWrite"`
}

// TaskActual is what a task's session runs on, read from its transcript. Switched
// is set while that model is the one Opus's safeguards put in instead of
// Switched.From ( ran on Opus 4.8 at low that way, unseen).
type TaskActual struct {
	Model    string  `json:"model"`
	Effort   *string `json:"effort"`
	Switched *struct {
		From string `json:"from"`
	} `json:"switched,omitempty"`
}

// TaskStep is the step a task's current turn is on.
type TaskStep struct {
	Summary string `json:"summary"`
	At      int64  `json:"at"`
}

// TaskList is GET /api/tasks.
type TaskList struct {
	Tasks []Task `json:"tasks"`
}

// TaskTerminal is GET /api/tasks/<id>/terminal: one read of the
// task's hc terminal. State is live or none (Status then says why).
type TaskTerminal struct {
	State    string              `json:"state"`
	Status   string              `json:"status"`
	Terminal string              `json:"terminal"`
	Text     string              `json:"text"`
	Host     string              `json:"host"`
	Machine  *string             `json:"machine"`
	Attach   *TaskTerminalAttach `json:"attach"`
}

// TaskTerminalAttach is how to attach to it: HC_SESSION=<Session> <Bin>
// attach <terminal>, over `ssh -t <SSH>` when SSH is set.
type TaskTerminalAttach struct {
	Session string  `json:"session"`
	Bin     *string `json:"bin"`
	SSH     *string `json:"ssh"`
}

// TaskMutation is a task message, stop or close. A 409 task-state is an
// outcome: Conflict is true and Status is where the task stands.
type TaskMutation struct {
	RequestID string
	Status    string
	Conflict  bool
}

// TaskAllow is the seat each role uses for a new task; nil means the role does
// not use a seat. Every role is sent, null included.
type TaskAllow struct {
	Write  *string `json:"write"`
	Review *string `json:"review"`
	Draft  *string `json:"draft"`
}

// CreateTaskRequest is POST /api/tasks, the App form of `heya task start`.
// Without a title, the first line stands in until the task names itself.
type CreateTaskRequest struct {
	Autopilot bool       `json:"autopilot,omitempty"`
	Selection *Selection `json:"selection,omitempty"`
	MeteredOK bool       `json:"meteredOk,omitempty"`
	Title     string     `json:"title,omitempty"`
	Prompt    string     `json:"prompt"`
	Cwd       string     `json:"cwd,omitempty"`
	Seat      string     `json:"seat,omitempty"`
	Kind      string     `json:"kind,omitempty"` // old form; not with Seat
	Allow     *TaskAllow `json:"allow,omitempty"`
	Model     string     `json:"model,omitempty"`
	Effort    string     `json:"effort,omitempty"`
	// Attachments are uploaded IDs; with them the prompt may be empty.
	Attachments []string `json:"attachments,omitempty"`
	// Lock keeps the task to these makers' models; Seat must be one of theirs.
	Lock *TaskLock `json:"lock,omitempty"`
	// Computer is New task's 电脑: empty lets heya place it, "local" the
	// Mac heya runs on, else another computer's ID from GET /api/computers.
	Computer string `json:"computer,omitempty"`
}

// TaskLock is a locked task's makers: only their models work on it.
type TaskLock struct {
	Makers []string `json:"makers"`
}

// TaskLockChoice is a maker a task can be locked to, with its seats that can
// lead a task and those a task can hand jobs to.
type TaskLockChoice struct {
	Maker    string   `json:"maker"`
	Label    string   `json:"label"`
	Lead     []string `json:"lead"`
	Dispatch []string `json:"dispatch"`
}

// TaskLockOptions is GET /api/tasks/lock: the makers, and what a lock cannot
// stop, shown before the owner opens a locked task.
type TaskLockOptions struct {
	Makers []TaskLockChoice `json:"makers"`
	Notice []string         `json:"notice"`
}

// CreateTaskResponse is POST /api/tasks.
type CreateTaskResponse struct {
	ID int64 `json:"id"`
}

// TaskDirsResponse is GET /api/tasks/dirs: the directories tasks worked in,
// full paths, the one used last first.
type TaskDirsResponse struct {
	Dirs []string `json:"dirs"`
}

// SeatsResponse is GET /api/seats.
type SeatsResponse struct {
	Seats  []Seat     `json:"seats"`
	Main   *MainSeat  `json:"main"`
	Roles  SeatRoles  `json:"roles"`
	Models SeatModels `json:"models"`
	SeatPlan
}

// SeatPlan is a friend's recommended order, nil on a Mac whose seats
// are written by hand; Suggested names the roles the friend changed whose
// recommendation has moved since.
type SeatPlan struct {
	Recommended *SeatRoles `json:"recommended,omitempty"`
	Suggested   []string   `json:"suggested,omitempty"`
}

// SeatModels are the models a seat can be set to, by adapter: Claude's few,
// and the newest Codex lists (empty until heya has read it).
type SeatModels struct {
	Claude []ModelOption            `json:"claude"`
	Codex  []ModelOption            `json:"codex"`
	Seats  map[string][]ModelOption `json:"seats"`
}

// ModelOption is one model and the tiers it takes.
type ModelOption struct {
	ID            string   `json:"id"`
	Label         string   `json:"label"`
	Efforts       []string `json:"efforts"`
	DefaultEffort *string  `json:"defaultEffort"`
}

// SeatModelResponse is PUT /api/seats/model; Aiw says aiw's config took it too.
type SeatModelResponse struct {
	Name   string `json:"name"`
	Model  string `json:"model"`
	Effort string `json:"effort"`
	Aiw    bool   `json:"aiw"`
}

// Seat is one configured seat.
type Seat struct {
	Identity string `json:"identity,omitempty"`
	Name     string `json:"name"`
	// Pick is the full name (agent/account:model@effort) an alias row stands for; none when Name is one.
	Pick    string  `json:"pick,omitempty"`
	Label   string  `json:"label"`
	Short   string  `json:"short,omitempty"` // a short name; none for some
	Adapter string  `json:"adapter"`         // claude, codex, aiw
	Model   *string `json:"model"`
	Effort  *string `json:"effort"`
	Cost    string  `json:"cost"` // paid, free
	// Billing is how the account behind it bills: subscription, free, credits or metered; "" from an older server.
	Billing string `json:"billing,omitempty"`
	Private bool   `json:"private"`
	CanMain bool   `json:"canMain"`
	CanLead bool   `json:"canLead"`
	Local   bool   `json:"local"`
	// HereOnly: runs only on the Mac this heya is on, not on another of the owner's; false from an older server.
	HereOnly bool `json:"hereOnly"`
}

// MainSeat is the seat the main session uses, or the configured default.
type MainSeat struct {
	Seat   string  `json:"seat"`
	Label  string  `json:"label"`
	Model  *string `json:"model"`
	Effort *string `json:"effort"`
}

// SeatStatusResponse is GET /api/seats/status: what each seat is doing and
// whether dispatch is on.
type SeatStatusResponse struct {
	Dispatches    []Dispatch      `json:"dispatches"`
	DispatchToday []DispatchToday `json:"dispatchToday"`
	Seats         []SeatStatus    `json:"seats"`
	Dispatch      DispatchState   `json:"dispatch"`
	// Quota is Claude Code's and Codex's subscription quota (2026-10-30);
	// empty from an older server or when none is fresh enough to show.
	Quota []Quota `json:"quota"`
}

// DispatchToday is how many of a session's dispatches ended today, and how
// many of those failed.
type DispatchToday struct {
	Owner  DispatchOwner `json:"owner"`
	Count  int           `json:"count"`
	Failed int           `json:"failed"`
}

// Quota is one account's subscription quota: Name is claude or codex, At
// (ms) when it was fetched.
type Quota struct {
	Name    string        `json:"name"`
	At      int64         `json:"at"`
	Windows []QuotaWindow `json:"windows"`
}

// QuotaWindow is one window, 5h or week: Used percent, ResetsAt (ms) nil
// once it has reset.
type QuotaWindow struct {
	Window   string  `json:"window"`
	Used     float64 `json:"used"`
	ResetsAt *int64  `json:"resetsAt"`
}

// SeatStatus is one seat's state: idle, working, paused or error.
type SeatStatus struct {
	Name    string  `json:"name"`
	State   string  `json:"state"`
	Working int     `json:"working"`
	Error   *string `json:"error"`   // a short label of the last failure, within a day
	ErrorAt *int64  `json:"errorAt"` // ms
	Until   *int64  `json:"until"`   // ms, when a pause ends
	// Disabled: the owner turned it off; Switchable: aiw dispatches to it,
	// so it can be turned on and off.
	Disabled   bool `json:"disabled"`
	Switchable bool `json:"switchable"`
}

// DispatchState is aiw's dispatch switch; Until is ms, nil while on or
// when off until turned on.
type DispatchState struct {
	Off   bool   `json:"off"`
	Until *int64 `json:"until"`
}

// SeatSwitchResponse is PUT /api/seats/disabled.
type SeatSwitchResponse struct {
	Name     string `json:"name"`
	Disabled bool   `json:"disabled"`
	Changed  bool   `json:"changed"`
}

// SeatRoles is the dispatch order of the three roles.
type SeatRoles struct {
	Write  []string `json:"write"`
	Review []string `json:"review"`
	Draft  []string `json:"draft"`
}

// ApprovalAnswer is POST /api/approvals/<id>.
type ApprovalAnswer struct {
	Decision string `json:"decision"` // approve, reject
	Reason   string `json:"reason,omitempty"`
}

// QuestionAnswer is one answer to one sub-question: Selected, Text or Approve,
// never two of them. Unset fields are left out, because the server rejects
// unknown or mixed fields.
type QuestionAnswer struct {
	Index    int    `json:"index"`
	Selected []int  `json:"selected,omitempty"`
	Text     string `json:"text,omitempty"`
	Approve  *bool  `json:"approve,omitempty"`
	// Attachments are uploaded pictures and files sent with an answer in
	// words: Other, or what to change in a plan.
	Attachments []string `json:"attachments,omitempty"`
}

// SelectedAnswer answers a question by its option indexes.
func SelectedAnswer(index int, selected ...int) QuestionAnswer {
	return QuestionAnswer{Index: index, Selected: selected}
}

// TextAnswer answers a question with text of the owner's own.
func TextAnswer(index int, text string) QuestionAnswer {
	return QuestionAnswer{Index: index, Text: text}
}

// PlanAnswer approves or rejects a plan, with the changes wanted when not
// approving.
func PlanAnswer(index int, approve bool, text string) QuestionAnswer {
	answer := QuestionAnswer{Index: index, Approve: &approve}
	if !approve {
		answer.Text = text
	}
	return answer
}

// Alert is one line of the `alerts` frame: what stops heya now (Claude logged
// out, out of quota, its token about to expire), shown over the window until
// heya takes it down. Level is "error" or "warn".
type Alert struct {
	Actions []string `json:"actions,omitempty"`
	Key     string   `json:"key"`
	Level   string   `json:"level"`
	Title   string   `json:"title"`
	Fix     string   `json:"fix"`
	Since   int64    `json:"since"`
}

// AlertsFrame is the live `alerts` frame.
type AlertsFrame struct {
	Alerts []Alert `json:"alerts"`
}

// StillRunning is an idle task, done by its status, that left commands or
// agents running: its work goes on though the turn ended. A service
// left up on purpose does not count, nor does a turn that errored.
func (t Task) StillRunning() bool {
	if t.Status != "idle" || t.DisplayState == "error" {
		return false
	}
	for _, b := range t.Background {
		if !b.Service {
			return true
		}
	}
	return false
}

// Interim is a report said on the way while the work it started runs on
// (「正在查…等查完回来给结论」) and that asks the owner nothing: the task wakes
// by itself when that ends, so the report is not news yet. It stays in
// Running without a chime until the work ends or a report asks (// 「任务跳上来又自己跳下去，然后还有提示音」).
func (t Task) Interim() bool {
	return t.StillRunning() && t.DisplayState == "done" && !t.Decide
}

// TaskChild is a task another started, as its parent shows it. Column is
// you, running, waiting, done or closed (empty in ChildNeeds, which are all you);
// Reason why: card, error, stuck, long-command, quiet-stuck, decide, do…
type TaskChild struct {
	Why    string `json:"why,omitempty"`
	ID     int64  `json:"id"`
	Title  string `json:"title"`
	Column string `json:"column,omitempty"`
	Reason string `json:"reason"`
	// On a parent's page, its row opened: how far it got, where it
	// is stuck, on which computer.
	Plan    *TaskChildPlan `json:"plan,omitempty"`
	Step    string         `json:"step,omitempty"`
	Stuck   string         `json:"stuck,omitempty"`
	Machine string         `json:"machine,omitempty"`
	// Background is what it left running: a card in 在做 says what runs
	// instead of a quiet age while anything does; nil from an older heya.
	Background []TaskBackground `json:"background,omitempty"`
	// Moving says it is at work now: a turn under way or work it left
	// running. Nil from an older heya, read from Reason and Background instead.
	Moving *bool `json:"moving,omitempty"`
	// LastActionAt is when it last did anything, in ms: its turn, step,
	// report or plan. 0 from an older heya, which shows no quiet line.
	LastActionAt int64 `json:"lastActionAt,omitempty"`
}

// TaskChildCounts is a listed parent's direct children by column:
// done counts finished and closed children together.
type TaskChildCounts struct {
	You     int `json:"you"`
	Running int `json:"running"`
	Waiting int `json:"waiting"`
	Done    int `json:"done"`
	Total   int `json:"total"`
}

type TaskChildPlan struct {
	Done  int `json:"done"`
	Total int `json:"total"`
}

// TaskChildRunning identifies the running or eligible waiting descendant keeping its parent under way.
// Waiting means delivery/asking or only one-shot schedules not waiting on an ancestor; no Step is sent.
// Column is running/waiting; an absent Column from an older server means running.
type TaskChildRunning struct {
	Column string `json:"column,omitempty"`
	ID     int64  `json:"id"`
	Title  string `json:"title"`
	Step   string `json:"step,omitempty"`
}

// TaskWaitingFor is a schedule a task waits on: when it comes next (At, ms), or
// the task it waits to finish (After).
type TaskWaitingFor struct {
	Title string `json:"title"`
	At    int64  `json:"at,omitempty"`
	After int64  `json:"after,omitempty"`
}
