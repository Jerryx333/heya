package main

import (
	"context"
	"log/slog"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/applog"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/firstrun"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// App wires the state to the windows, the tray and the notifications.
//
// The state is changed from any goroutine; it calls OnChange after every
// change, which invalidates the windows (mygo coalesces the frames) and
// updates the tray title. The views build on the main thread from a
// Snapshot; the only UI state they change themselves is what they own
// (drafts, which card shows its preview). A background action that has to
// change that state runs its change through uiUpdate, which is
// Window.Update on the main thread.
type App struct {
	pageSet
	alertDismissFile string
	dismissedAlerts  map[string]int64
	// logs are this run's logs (internal/applog); log is never nil, and
	// writes nothing in tests.
	logs     *applog.Logs
	log      *slog.Logger
	frames   frameWatch
	state    *appstate.State
	ctx      context.Context
	cancel   context.CancelFunc
	dispatch func(func())
	now      func() time.Time

	// signedOut: the window is the sign-in page; no notification and
	// no count in the menu bar tell what is behind it. Set each frame.
	signedOut   atomic.Bool
	trialLocked atomic.Bool

	cardReminderMu sync.Mutex
	cardReminders  cardReminders

	mu                sync.Mutex
	approvalsInFlight map[string]bool // guarded by mu
	win               *mygo.Window
	// settingsWin is Settings' own window while it is open.
	settingsWin *mygo.Window
	// settingsMake keeps two clicks from making two Settings windows.
	settingsMake sync.Mutex
	// sideWin is the feature's own window while it is open, and
	// sideMake keeps two clicks from making two of it.
	sideWin  *mygo.Window
	sideMake sync.Mutex
	// guideWin is the panel that floats over System Settings with a process
	// to drag into its list; guide is what it shows.
	guideWin *mygo.Window
	grant    privacyGuide
	// What Settings → Permissions shows of Heya.app's own. notifyState
	// is how the last notification went: "granted", "denied", "" before any
	// (macOS is only asked by sending one). automation reads whether Heya may
	// drive Ghostty; nil without Ghostty or a desktop, and the row is left out.
	notifyState, automationState string
	automation                   func(bundle string, ask bool) string
	tray                         *mygo.Tray
	// updates: Heya updates itself (useUpdates, set once at launch). The menu
	// made again on a language change asks this, not useUpdates: mygo.Use
	// panics on a plugin used twice (0.3.19 quit on switching language).
	updates           bool
	trayTitle         string
	quitting, desktop bool
	// web is the website's demo (main_web.go): one page, windows over it.
	web bool

	// The Apps group's features and their pages (owned by the main UI thread).
	apps appsView

	// The Outputs page (main UI thread) and why its last action failed.
	outputs    outputsView
	outputsErr string
	// projectsTotal is 成果 · 项目's count: all the projects at their last read of all ( 第 4 批).
	projectsTotal int

	// guide sets heya up on a Mac new to it; nil when heya is there.
	// guideCode is the sign-in code being typed, guideAPI a relay's or a maker's
	// address and key (main UI thread).
	guide *firstrun.Guide
	// setupOver: Heya answered once since the guide; main thread.
	setupOver bool
	windows   windowsSetup
	// cloud is the Heya cloud account (cloud_account.go); nil in a build
	// that knows no nodes. credStore is where the pairing is kept.
	cloud *cloudState
	// invites: 邀请码 on 所有用户, for an admin account.
	invites   invitesView
	credStore heyaapi.Store
	guideCode string
	guideAPI  guideAPIForm
	personal  personalForm
	switches  switchesForm

	// accountForm adds an account on Settings' AI 账号 page (main UI thread).
	accountForm accountForm
	teamForm    teamForm
	aiAdd       aiAddForm        // Settings → AI → 添加供应商
	aiDetail    aiProviderDetail // Settings → AI → a provider's details

	teamMore map[string]bool // AI 页点开的几处（lane key、recent、advanced、free、idle）
	// mainBackupsSavedAt: when main's backups were last changed here; the row says so for a few seconds ( ④c1).
	mainBackupsSavedAt time.Time
	// agentsSeg is Settings → AI's segment ("" is 供应商), the tool opened in
	// it, the ⋯ menu stages, and whether the add panel is open.
	aiManaging                             bool
	divisionPrefs                          divisionPreferences
	agentConnectedAt                       time.Time
	agentConnectedLane, agentConnectedName string
	agentConnect                           *agentConnectFlow
	agentsSeg                              string
	agentsTool                             string
	agentsAdding                           bool
	taskRuleOffers                         map[int64]heyaapi.RuleOffer

	// Main window. sel is what the right column shows (selNew,
	// selHighlights, selChat for 完整记录, taskSel…); selCard keeps a Needs you row chosen while its card shows.
	sel            string
	needsOpen      bool
	needsReport    int64 // report kept in Needs you until another selection
	selCard        string
	sessionsClosed bool
	// sessionsShown draws the Sessions group in the column; off since 删掉.
	// A session waiting on the owner is still in Needs you, and its notice still opens it.
	sessionsShown bool
	// earlierOpen shows the done sessions already looked at, folded by default.
	// openedHere is each session opened while the App runs: those never fold
	// into Earlier, whatever turns end afterwards.
	earlierOpen bool
	openedHere  map[string]int64
	// tasksEarlierOpen shows the tasks folded into Tasks' own Earlier.
	tasksEarlierOpen bool
	// commandsOpen is each folded run of commands or thinking opened.
	commandsOpen map[string]bool
	// planOpen is each task whose plan the owner unfolded on its page; plans
	// start folded to the count and bar.
	planOpen map[int64]bool
	// orderListOpen is each task whose work orders the owner unfolded from
	// the one-line summary; orderOpen is the single order whose body is shown.
	orderListOpen   map[int64]bool
	orderOpen       map[int64]bool
	orderRunRecords map[[2]int64]*orderRunPanel
	// childOpen is each child whose row is open on its parent's page.
	childOpen map[int64]bool
	child     childPage // open child rows' own records
	// taskBoardDone is each task whose 做完了 lane on the board is unfolded;
	// it starts folded to one line, per task and not kept.
	taskBoardDone map[int64]bool
	// boardOpenTask is the one task whose subtask board the owner opened with the
	// header button or the fold line. It is memory only: entering any task starts
	// shut, and switching tasks or restarting Heya shuts it again (	// 「默认不要再右边展示」). 0 means no board is open.
	boardOpenTask int64
	// boardFocusChild is the child the owner opened from elsewhere, whose lane
	// the board shows once the page has its children and the owner opens it
	//.
	boardFocusChild map[int64]int64
	// planEarlier is each task whose earlier plan rounds the owner opened on its page.
	planEarlier map[int64]bool
	// backgroundFolded is each task whose 后台在跑 lines the owner folded.
	backgroundFolded map[int64]bool
	sessionList      ui.ListState
	// sessionImages is the open session's pasted images, by "ref/n";
	// emptied when another session opens.
	sessionImages map[string]*sessionImage
	// attachmentThumbs are the images messages and tasks carry, by
	// attachment ID, fetched from heya once each.
	attachmentThumbs map[string]*sessionImage
	// imageFrame counts the frames, for which thumbnails a frame shows.
	imageFrame uint64
	// sessionFiles is where files attached in sessions are copied.
	sessionFiles string
	// themeFile holds the key of the theme picked in Settings.
	themeFile string
	// appearanceFile holds Light, Dark or nothing (follow macOS), picked in
	// Settings; setSource applies it (mygo.Theme.SetSource, a fake in tests).
	appearanceFile string
	appearance     mygo.ThemeSource
	setSource      func(mygo.ThemeSource)
	sourceShown    mygo.ThemeSource // what applySource last handed setSource; empty is System
	languageFile   string           // the language picked in Settings (language.go)
	language       string
	setLocale      func(string)
	// assistantNameFile holds the name signed on the assistant's own messages
	// (assistant_name.go); "" keeps the default "Heya".
	keys               shortcutsState
	assistantNameFile  string
	assistantNameDraft string // the 通用 page's input, before Save
	assistantNameError string // why the last save did not go, shown in red
	assistantNameSaved string // the last save worked, shown in green
	// navWidthFile holds the left column's width the pointer dragged it to.
	navWidthFile string
	// boardWidthFile holds the subtask board's width the pointer dragged it to.
	boardWidthFile string
	sidePaneFile   string // the feature whose right column was open; "" the default
	taskPageFile   string // taskPage, the task page's setup (ui_task_header.go); "" the default
	taskPage       taskPagePrefs
	// taskSortFile holds the order chosen for the task groups (ui_task_sort.go);
	// taskSort is it, taskSortMenu its menu open.
	taskSortFile string
	taskSort     string
	taskSortMenu bool

	// navW is the left column's width; 0 is the default. navWidthDirty
	// says a drag changed it and it is not saved yet.
	navW          float32
	navWidthDirty bool
	// boardW is the subtask board's width; 0 is the default. boardWidthDirty
	// says a drag changed it and it is not saved yet.
	boardW          float32
	boardWidthDirty bool
	// seatFile holds the seat the last new task went with.
	seatFile string
	// markError is why the last Pin to Top, Unpin or Later did not go.
	markError string
	// drafts keeps the boxes' words across a restart; nil in tests.
	drafts *draftFile
	// copied is where the selection last copied lay (selectionSpan), in the
	// block keyed copiedFrom.
	copied, copiedFrom string
	selecting          pendingCopy
	// copiedAt is when the last selection was copied, for Copied on the box.
	copiedAt time.Time
	// composerTight is the width the bottom bar of one box (by its draft)
	// wrapped at with its quick replies: at or below it they are left out.
	// One box is kept, the last that wrapped: another box measures afresh.
	composerTight  composerTightness
	terminalHidden bool
	// taskTermOpening is the task being opened in Terminal, 0 none;
	// taskTermErr is why opening task taskTermErrID failed.
	taskTermOpening int64
	taskTermErrID   int64
	taskTermErr     string
	// taskReopening is the task being reopened, 0 none; taskReopenNote
	// says task taskReopenNoteID went on in a new conversation.
	taskReopening    int64
	taskNowBusy      map[int64]bool
	taskReopenNoteID int64
	taskReopenNote   string
	// sessionDrafts only carries drafts saved before  through to the next save.
	sessionDrafts map[string]*string
	// front is whether Heya is the app in front (setFront).
	front bool
	// hideHeya hides Heya (mygo.App.Hide), for the global shortcut's second press.
	hideHeya func()
	// Per session, keyed to the waiting moment (since) the owner acted on.
	// Each box's attachments, by its draft; the picture shown large and how
	// to read it again for Copy Image; what puts a PNG on the clipboard.
	attachments map[*string]*attachDraft
	imageShown  *ui.Bitmap
	imageOpen   bool
	imageLoad   func(context.Context) ([]byte, error)
	imageZoom   imageZoom
	imageFull   imageFull
	// imageSet is the pictures shown together with the one shown large, so
	// ← → step through them; imageAt is which one shows.
	imageSet []*sessionImage
	imageAt  int
	// gallery is set while a timeline's row draws: all its pictures, so
	// that one opened large steps through them all (App.openImage).
	gallery []galleryPic
	// imageRequest counts a picture's full-size readings; only the last answer shows.
	imageRequest uint64
	copyPNG      func([]byte) error
	copyText     func(string)
	// navFolds: the column's groups folded (true) or open, as left (nav_folds.go,  第 1 批).
	navFolds           map[string]bool
	navFoldsFile       string
	navShownSel        string          // the row showChosenGroup last looked at
	navPeek            map[string]bool // groups open only while they show the row chosen
	settingsTab        string
	taskOptions        *heyaapi.TaskOptions
	taskOptionsAt      time.Time
	taskOptionsLoading bool
	taskOptionsQuery   string
	// taskSelection is New task's table without a draft, for a task another computer runs exactly.
	taskSelection taskSelectionTable
	computers     computersView // Settings → 设备's 别的电脑
	// settingsOpen: the Settings window is open; settingsFront: of Heya's
	// two windows it was the last in front, so the dialogs show over it.
	settingsOpen    bool
	settingsFront   bool
	rejectOpen      map[string]bool
	rejectReason    map[string]string
	previewOpen     map[string]bool
	modelMenus      map[string]*bool // the seats page's model menu, by seat
	cardDraft       map[string]string
	cardFiles       map[string]*attachDraft // pictures for a card's answer in words
	multiPick       map[string]map[int]bool
	newDraft        string
	newDir          string
	newAutopilot    bool
	autopilot       autopilotViewState
	autopilotErrors map[int64]string
	newSeat         string
	newModel        taskModelPick // the new task's own model
	seatOnce        bool          // the pick is for the next task only
	browse          pickerBrowse  // the maker the Agent menu shows
	lock            newTaskLock   // the new task's lock
	dirMenu         bool
	newComputer     string // New task's 电脑: "" auto, "local", or another computer's ID
	newComputerName string // the name of the one picked, kept if it leaves the list
	computerMenu    bool
	seatMenu        bool
	// taskModelMenu is the open task's model chip menu.
	taskModelMenu bool
	taskBrowse    pickerBrowse // what its menu shows
	// modelPrefs: the model picker's 最近用过 and 收藏 ( 第 2 批).
	modelPrefs *modelPrefs
	// agentBrowse: what each Agents settings menu shows, by menu.
	agentBrowse map[string]*pickerBrowse
	// backupDrag is the backup row being dragged; backupOrder a lane's order dropped and not yet saved back.
	backupDrag *backupDrag
	// agentMenuListH is the model list's height in the division menu being built (agentMenuPanel), 0 for the usual.
	agentMenuListH float32
	backupOrder    map[string]backupOrder
	// taskDirMenu is the open task's folder chip menu.
	taskDirMenu bool
	// taskUsageOpen shows the open task's usage by seat and model.
	taskUsageOpen bool
	// taskDirWaitMenu is the open task's 「等目录」 chip menu.
	taskDirWaitMenu bool
	// newAllow is the new task's dispatch: a role not in it takes the
	// dispatch order; a nil seat is that role not dispatched.
	newAllow     map[string]*string
	dispatchMenu bool
	dispatchRole string // the role whose seats the menu lists, or ""
	recentDirs   []string
	taskDrafts   map[int64]*string
	taskWarmed   map[int64]time.Time // when the box's words last asked to wake the task
	taskFormErr  string
	taskFormFor  string // the form (lock, model, computer, folder) the error was about
	// startedTask is the task New task last started, shown in a toast over
	// the form from startedAt (its first frame); the form stays.
	startedTask int64
	startedAt   time.Time
	arrivals    []arrival // companions just online
	// queueNote is why the queue bar's last action failed; withdrawing is a
	// take-back on its way, which keeps Edit and Delete off meanwhile.
	queueNotes  map[*string]string
	withdrawing bool
	undoing     bool
	undoMenu    bool
	// chatSendErr is why the main chat's box could not send; taskSendErr is
	// why a task's box could not; taskSent is what each message on its way
	// to a task took off its box, by clientId, for Put back.
	chatSendErr string
	taskSendErr map[int64]string
	taskSent    map[string]sentMessage
	// taskAnswered is, by task, when the entry its page ended with was said
	// as the owner's words last left the box (answered).
	taskAnswered map[int64]int64
	// adviceLogged: what the log last said of each report's 「按建议做」 (ui_advice_log.go).
	adviceLogged map[string]string
	// sendSeen is when the app first drew each message on its way, by key:
	// Sending… waits quietSend from then (see quietly).
	sendSeen map[string]time.Time
	// taskReplying is the report each task's box answers; taskJump
	// is a report to scroll the timeline to, from the line over the
	// owner's words that answered it.
	taskReplying map[int64]*heyaapi.TaskReply
	// handoffs is where each report's 「交给 heya」 click stands, by its Ref.
	handoffs     map[string]handoffState
	taskJump     string
	taskCreating bool
	// The ⌘K box (ui_find.go): open, its words and scope, the result
	// chosen, its field and whether the field takes the caret next frame;
	// findSpot is the task entry or session message a result opened.
	findOpen   bool
	findText   string
	findScope  string
	findPick   int
	findField  ui.Handle
	findFocus  bool
	findSelect bool // a fresh open selects the words left from last time
	findReveal bool
	findWider  bool
	// findClosed lists closed tasks too (off by default); findHidden is how
	// many closed hits it would add.
	findClosed     bool
	findOnlyClosed bool           // only closed tasks, when findClosed
	findDirHits    map[string]int // with words: each folder's tasks listed
	findHidden     int
	// findMain lists the main chat's words too (off by default	// 「默认不搜，勾选了才搜」); findMainHidden is how many.
	findMain       bool
	findMainHidden int
	// findRecords lists the work records too, what was asked of Claude Code
	// and Codex on the Macs (: 成果's 搜索 page moved here), off by
	// default like the main chat; findRecordsHidden is how many.
	findRecords       bool
	findRecordsHidden int
	findRecordsAsked  string // the words the work records were asked for
	// findDir narrows All to the tasks in one folder, picked from the
	// folders row (empty: every folder).
	findDir string
	// findAsked is the words heya was last asked for, findTypedAt the last key.
	findAsked    string
	findTypedAt  time.Time
	findSpot     findSpot
	focusEventID int64
	focusUntil   time.Time
	focusArmed   bool
	scrollCard   int64

	// Keyboard. blur is the window itself, where the focus goes to leave a
	// field; navFocus is the row chosen in the left column; cardFocus is
	// the first answer of the card whose row Enter opened (cardFocusKey).
	// arrowed is a row chosen with the arrows: the focus stays on the row,
	// the box on the right does not take it. focusNew is ⌘N asking the new
	// task's box for the caret, though the box may be there already.
	blur           ui.Handle
	navFocus       ui.Handle
	cardFocus      ui.Handle
	cardFocusKey   string
	arrowed        bool
	focusNew       bool
	focusTaskReply bool
	focusComposer  string // selected conversation awaiting its first composer frame

	// pickFolder asks for a folder, returning an empty path on cancel.
	pickFolder func(title, button string) string
	ask        func(title, message, detail, yes string) bool
	// confirm is ask where Return answers yes, for a step that can be
	// looked back on, as closing a task.
	confirm    func(title, message, detail, yes string) bool
	reveal     func(dir string) // opens a folder in Finder; tests replace it
	asking     *kit.Question
	askingOpen bool

	// Crash reports and feedback, Heya for friends': ui_report.go.
	reportState

	// lastSplit is splitTasks' last answer, kept while the list is the same.
	lastSplit taskSplit

	// Local completion history and per-draft presentation, on the UI thread.
	completionHistory completionHistory
	taskIsland        notchIsland
	completions       map[*string]*composerCompletion
	guessCancel       context.CancelFunc // the model question in flight

	// Main chat.
	chatDraft  string
	chatList   ui.ListState
	taskList   ui.ListState
	md         markdownOptions
	historyAsk bool
}

// appVersion is mygo.json's version (TestAppVersionIsMygoJSONs).
const appVersion = "0.3.42"

// newAppWith builds the window wiring around a state's dependencies, so a
// test can hand it a fake API and a clock of its own. Only the App built for
// real touches the desktop: notifications and the menu bar.
func newAppWith(deps appstate.Deps) *App {
	a := &App{
		cardReminders:    loadCardReminders(cardRemindersFile()),
		log:              applog.Discard(),
		now:              time.Now,
		dispatch:         func(fn func()) { go fn() },
		rejectOpen:       map[string]bool{},
		rejectReason:     map[string]string{},
		previewOpen:      map[string]bool{},
		copyPNG:          mygo.Clipboard.WriteImage,
		copyText:         mygo.Clipboard.WriteText,
		modelMenus:       map[string]*bool{},
		cardDraft:        map[string]string{},
		cardFiles:        map[string]*attachDraft{},
		multiPick:        map[string]map[int]bool{},
		taskDrafts:       map[int64]*string{},
		sessionDrafts:    map[string]*string{},
		attachments:      map[*string]*attachDraft{},
		taskSendErr:      map[int64]string{},
		taskAnswered:     map[int64]int64{},
		taskSent:         map[string]sentMessage{},
		sendSeen:         map[string]time.Time{},
		handoffs:         map[string]handoffState{},
		taskReplying:     map[int64]*heyaapi.TaskReply{},
		openedHere:       map[string]int64{},
		commandsOpen:     map[string]bool{},
		planOpen:         map[int64]bool{},
		childOpen:        map[int64]bool{},
		taskBoardDone:    map[int64]bool{},
		boardFocusChild:  map[int64]int64{},
		planEarlier:      map[int64]bool{},
		backgroundFolded: map[int64]bool{},
		sessionImages:    map[string]*sessionImage{},
		attachmentThumbs: map[string]*sessionImage{},
		sessionFiles:     defaultSessionFilesDir(),
		themeFile:        defaultThemeFile(),
		alertDismissFile: filepath.Join(filepath.Dir(defaultThemeFile()), "acknowledged-alerts.json"),
		appearanceFile:   defaultAppearanceFile(),
		setSource:        mygo.Theme.SetSource,
		languageFile:     defaultLanguageFile(),
		setLocale:        mygo.App.SetLocale,
		navWidthFile:     defaultNavWidthFile(),
		boardWidthFile:   defaultBoardWidthFile(),
		taskSortFile:     defaultTaskSortFile(),
		seatFile:         defaultSeatFile(),
		navFoldsFile:     navFoldsFileFor(),
		modelPrefs:       &modelPrefs{file: modelPrefsFileFor()},
		navFolds:         loadNavFolds(navFoldsFileFor()),
		sel:              selNew,
	}
	a.assistantNameFile = defaultAssistantNameFile()
	a.keys.file = defaultShortcutsFile()
	a.ask = a.dialogAsk
	a.confirm = a.dialogConfirm
	a.pickFolder = a.dialogFolder
	a.build, a.sendReport = applog.Build(appVersion), a.postReport
	if deps.Now != nil {
		a.now = deps.Now
	}
	if deps.DeviceName == nil {
		deps.DeviceName = deviceName
	}
	deps.OnChange = a.stateChanged
	a.credStore = deps.Store
	deps.NotifyCircle = a.notifyCircle
	deps.CircleOnline = a.circleOnline
	deps.FeatureEvent = a.featureEvent
	deps.Notify = a.notify
	deps.NotifyDone = a.notifyDone
	deps.NotifyChat = a.notifyChat
	deps.NotifyAlert = a.notifyAlert
	deps.NotifyClaude = a.notifyClaude
	deps.NotifyTask = a.notifyTask
	a.state = appstate.New(deps)
	a.newPages()
	return a
}

func (a *App) context() context.Context {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.ctx == nil {
		return context.Background()
	}
	return a.ctx
}

// run starts a slow action off the main thread, so the interface keeps
// drawing. Tests replace dispatch with an inline call.
func (a *App) run(fn func()) {
	if a.dispatch != nil {
		a.dispatch(fn)
		return
	}
	go fn()
}

// uiUpdate changes the state a view owns, on the main thread.
func (a *App) uiUpdate(fn func()) {
	a.mu.Lock()
	win := a.win
	a.mu.Unlock()
	if win != nil {
		// Settings draws from the same state, and Add phone's dialog may
		// be over it: it redraws too.
		win.Update(func() {
			fn()
			a.mu.Lock()
			settings, side := a.settingsWin, a.sideWin
			a.mu.Unlock()
			if settings != nil {
				settings.Invalidate()
			}
			if side != nil {
				side.Invalidate()
			}
		})
		return
	}
	fn()
}

// stateChanged runs after every state change, from any goroutine.
func (a *App) stateChanged() {
	a.frames.change(time.Now())
	a.invalidateWindows()
	a.updateTray()
}

// setFront notes, on the main thread, whether Heya is the app in front:
// while another app is, the open session is read slower and the spinners
// stand still.
func (a *App) setFront(front bool) {
	a.state.SetFront(front)
	if a.front == front {
		return
	}
	a.front = front
	a.recheckPermissionsOnReturn(front)
	a.invalidateWindows()
}

func (a *App) setQuitting(quitting bool) {
	a.mu.Lock()
	a.quitting = quitting
	a.mu.Unlock()
}

func (a *App) quittingNow() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.quitting
}

func (a *App) createMainWindow() {
	a.mu.Lock()
	if a.win != nil {
		a.mu.Unlock()
		return
	}
	win := mygo.NewWindow(mygo.WindowOptions{
		Title:     "Heya",
		Width:     1120,
		Height:    740,
		MinWidth:  900,
		MinHeight: 600,
		StateKey:  "main",
		Content:   ui.View(a.mainView),
	})
	a.win = win
	a.mu.Unlock()
	win.OnHide(func() { a.terminalHidden = true; a.state.ShowTerminal(""); a.hideApp(); a.today.Left() })
	win.OnFocus(func() {
		a.setSettingsFront(false)
		if !a.trialExpired() {
			a.activateToday()
		}
	})
	win.OnShow(func() {
		a.terminalHidden = false
		win.Invalidate()
		if !a.trialExpired() {
			ctx := a.context()
			a.run(func() { a.state.RefreshTodos(ctx) })
		}
	})
	// A minimized window shows nothing either: the open session stops
	// being read until it is back, as when hidden.
	win.OnMinimize(func() { a.terminalHidden = true; a.state.ShowTerminal(""); a.hideApp(); a.today.Left() })
	win.OnRestore(func() { a.terminalHidden = false; win.Invalidate() })
	win.OnLeaveFullScreen(func() { a.uiUpdate(a.widenAfterFullScreen) })
	win.OnUnmaximize(func() { a.uiUpdate(a.widenAfterFullScreen) })
	win.OnClose(func(e *mygo.CloseEvent) {
		a.today.Left()
		a.hideApp() // quitting too: say would read on after Heya is gone
		if a.quittingNow() {
			return
		}
		e.PreventDefault()
		a.state.ShowTerminal("")
		a.clearTaskTerminalError()
		win.Hide()
	})
}

// openMain shows the main window, creating it again after a close.
func (a *App) openMain() {
	a.mu.Lock()
	win := a.win
	a.mu.Unlock()
	if win == nil {
		a.createMainWindow()
		a.mu.Lock()
		win = a.win
		a.mu.Unlock()
	}
	focusMainWindow(win)
}

// openNewTask shows the new task form in the main window.
func (a *App) openNewTask() {
	a.openMain()
	a.uiUpdate(a.newTask)
}

// focusCard opens the main window on the task or chat a card belongs to,
// lighting the card.
func (a *App) focusCard(eventID int64) {
	if eventID <= 0 {
		return
	}
	a.openMain()
	a.uiUpdate(func() {
		for _, card := range a.state.Snapshot().Pending {
			if card.EventID == eventID {
				a.selectCard(card)
				return
			}
		}
	})
	a.stateChanged()
}

// showSession opens a listed session in the main window, as clicking its
// row does; one no longer listed leaves the window as it is.
func (a *App) showSession(id string) {
	a.uiUpdate(func() {
		for _, session := range a.state.Snapshot().OwnerSessions {
			if session.ID == id {
				a.selectOwnerSession(session)
				return
			}
		}
	})
	a.stateChanged()
}

func (a *App) openNotificationPage(selectPage func()) {
	if a.desktop {
		mygo.ClearNotifications()
		a.openMain()
	}
	a.uiUpdate(selectPage)
}

// notificationClicked opens the card a notification was about.
func (a *App) notificationClicked(id string) {
	if a.trialExpired() {
		if a.desktop {
			a.openMain()
		}
		return
	}
	if strings.HasPrefix(id, testNotificationPrefix) || strings.HasPrefix(id, "circle:") {
		a.openNotificationPage(func() {})
		return
	}
	if strings.HasPrefix(id, returnNotificationPrefix) {
		a.openNotificationPage(func() { a.selectFirstReminderCard(a.state.Snapshot()) })
		return
	}
	if strings.HasPrefix(id, reminderNotificationPrefix) {
		id = notificationPrefix + strings.TrimPrefix(id, reminderNotificationPrefix)
	}
	if strings.HasPrefix(id, alertNotificationPrefix) {
		a.openNotificationPage(a.selectHighlights)
		return
	}
	if strings.HasPrefix(id, chatNotificationPrefix) {
		a.openNotificationPage(a.selectChat)
		return
	}
	if task, ok := notifiedTask(id); ok {
		a.openNotificationPage(func() { a.selectTask(task) })
		return
	}
	if session, ok := notifiedSession(id); ok {
		mygo.ClearNotifications()
		a.openMain()
		a.showSession(session)
		return
	}
	key, ok := strings.CutPrefix(id, notificationPrefix)
	if !ok {
		return
	}
	a.openNotificationPage(func() {
		for _, card := range a.state.Snapshot().Pending {
			if card.Key() == key {
				a.selectCard(card)
				return
			}
		}
	})
}
