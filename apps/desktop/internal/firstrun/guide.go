// Package firstrun is the guide Heya shows on a Mac new to heya: it
// installs herdr-core and the agent (Claude Code or Codex) with their own
// installers, has the agent signed in with the friend's own plan, and starts
// heya from the engine inside Heya.app; then Heya pairs as always. Only an
// app that carries an engine shows it, so a build for the owner's checkout
// never does.
package firstrun

import (
	"context"
	"encoding/json"
	"net"
	"os"
	"heya/apps/desktop/locales"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"heya/apps/desktop/internal/heyacli"
)

// Agent is what does the work.
type Agent string

const (
	Claude Agent = "claude"
	Codex  Agent = "codex"
	Agy    Agent = "agy"
	// Pi only takes dispatched work, on a relay or maker's key added in
	// Settings: the guide never installs it or starts with it.
	Pi Agent = "pi"
)

// Tool is one program the guide installs, with its official installer.
type Tool struct {
	Name   string // its command
	Label  string // what the page calls it
	Script string // the installer
	Shell  string // the shell it is written for
}

// Shown is what a page calls the tool: herdr-core is「Agent 用的终端」, not its
// name (老板  细节普查); the others by their label.
func (t Tool) Shown() string {
	if t.Name == HerdrCore.Name {
		return locales.OnboardingTerminalTool()
	}
	return t.Label
}

var (
	HerdrCore  = Tool{Name: "herdr-core", Label: "herdr-core", Script: "https://releases.herdr.dev/core/install.sh", Shell: "/bin/sh"} // l10n:content 产品名和安装命令不翻译
	ClaudeCode = Tool{Name: "claude", Label: "Claude Code", Script: "https://claude.ai/install.sh", Shell: "/bin/bash"}                // l10n:content 产品名和安装命令不翻译
	AgyCLI     = Tool{Name: "agy", Label: "Antigravity", Script: "https://antigravity.google/cli/install.sh", Shell: "/bin/bash"}      // l10n:content 产品名和安装命令不翻译
	CodexCLI   = Tool{Name: "codex", Label: "Codex", Script: "https://chatgpt.com/codex/install.sh", Shell: "/bin/sh"}                 // l10n:content 产品名和安装命令不翻译
	PiCLI      = Tool{Name: "pi", Label: "pi"}                                                                                         // l10n:content 产品名不翻译
)

// Tool is the agent's program.
func (a Agent) Tool() Tool {
	switch a {
	case Agy:
		return AgyCLI
	case Codex:
		return CodexCLI
	case Pi:
		return PiCLI
	}
	return ClaudeCode
}

// Step is where the guide is.
type Step int

const (
	// Move: Heya runs from its disk image or Downloads. heya will be started
	// from inside it, so it has to sit in Applications first.
	Move Step = iota
	Choose
	Install
	Login
	Start
	Done
)

// Snapshot is what the page draws.
type Snapshot struct {
	Step  Step
	Agent Agent
	// Have is the tools found, by command; Signed the agents signed in.
	Have   map[string]bool
	Signed map[Agent]bool
	// Running is set while a step works; Installing names the tool whose
	// installer runs, and Line is the last line a command printed.
	Running    bool
	Installing string
	Line       string
	// Shadowed names the tool just installed anew whose old one the user's
	// PATH still finds first: its row says the new one is in, not that
	// it waits to be installed.
	Shadowed string
	// Error is why the guide stopped; the page offers to try again.
	Error string
	// LoginURL is the sign-in page the agent printed, to open again;
	// AsksCode, that it waits for a code from that page.
	LoginURL string
	AsksCode bool
	// Fixed is the agent heya's config names once there is one (a guide left
	// halfway, or this one past `heya init`): heya runs that one, so the guide
	// keeps to it (codex-sol: choosing the other would install and sign
	// in one agent while heya ran the first). FixedAPI: that config has a
	// relay's or a maker's API, so the guide keeps to that too.
	Fixed    Agent
	FixedAPI bool
	// API: this run gives the agent an address and key instead of a sign-in
	// (api.go); Via is what answered when they were tried.
	API bool
	Via string
	// Free: this run is on a free source (free.go), whose app the page
	// says is there (FreeApp) and signed in (FreeSigned); Trying while its
	// real task runs. FixedFree: heya's config is on one already.
	Free, FreeApp, FreeSigned, Trying, FixedFree bool
}

// Options are what tests replace.
type Options struct {
	Where heyacli.Where
	// Path is PATH for every command; "" is heya's own for a new Mac:
	// ~/.local/bin, where the installers put things, then the system's.
	Path string
	// Poll is the wait between sign-in checks (0: 2 s); Wait how long heya
	// may take to answer once started (0: 90 s).
	Poll, Wait time.Duration
	// Again is the wait before an installer that failed on the network is
	// run once more (0: 3 s;).
	Again time.Duration
	// FreeApp stands for 小浣熊's app in tests ("": where it installs).
	FreeApp string
	// LoginPath is the user's login shell's PATH, asked once (nil: of $SHELL;
	//, loginpath.go).
	LoginPath func(context.Context) string
	// Version is the agent the user's login shell finds and its version, ""
	// when it says none (nil: asked of $SHELL).
	Version func(context.Context, Tool) (version, path string)
	// ShellToken says whether Claude Code is signed in by a token the user's
	// login shell gives it (nil: asked of $SHELL, shellToken).
	ShellToken func(context.Context) bool
	// Registry is the npm mirror Claude Code and Codex come from when their
	// official address cannot be reached ("": DefaultRegistry);
	// Codesign the program that checks their makers' signatures ("":
	// /usr/bin/codesign).
	Registry, Codesign string
	// OpenAgy opens the interactive login in Terminal with a resolved CLI and working directory.
	OpenAgy func(bin, dir string) error
	// OnChange runs after every change, from any goroutine; OnDone once
	// heya answers, for the app to pair.
	OnChange, OnDone func()
}

// Guide runs the steps; its methods are safe from any goroutine.
type Guide struct {
	o    Options
	home string

	mu      sync.Mutex
	snap    Snapshot
	cancel  context.CancelFunc
	answer  func(string) error // the sign-in's input, while it runs
	lines   []string           // the running command's last lines
	running bool
	failure error
	choice  *APIChoice // the address and key being set up, for Retry

	tokenMu   sync.Mutex // held while the login shell's token is checked
	tokenSeen bool       // Claude answered with it (signedInHere)

	loginOnce sync.Once
	userDirs  []string // the user's PATH past heya's own (loginDirs)
}

// New makes a guide; Begin starts it.
func New(o Options) *Guide {
	if o.Poll == 0 {
		o.Poll = 2 * time.Second
	}
	if o.Wait == 0 {
		o.Wait = 90 * time.Second
	}
	if o.Again == 0 {
		o.Again = 3 * time.Second
	}
	if o.Registry == "" {
		o.Registry = DefaultRegistry
	}
	if o.Codesign == "" {
		o.Codesign = "/usr/bin/codesign"
	}
	home := o.Where.HomeDir()
	if o.Path == "" {
		o.Path = strings.Join([]string{filepath.Join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"}, ":")
	}
	return &Guide{o: o, home: home, snap: Snapshot{Have: map[string]bool{}, Signed: map[Agent]bool{}}}
}

// Needed: Heya carries an engine and heya is not set up here (no config, or
// no LaunchAgent to start it), or it is on a free source whose real task has
// not passed yet (: heya free probe leaves ~/.heya/free/probe-ok).
func Needed(w heyacli.Where) bool {
	if _, ok := w.Bundled(); !ok {
		return false
	}
	home := w.HomeDir()
	return !exists(configPath(home)) || !exists(heyacli.DaemonPlist(home)) ||
		configFree(home) && !exists(filepath.Join(home, ".heya", "free", "probe-ok"))
}

// Snapshot is the guide now.
func (g *Guide) Snapshot() Snapshot {
	g.mu.Lock()
	defer g.mu.Unlock()
	s := g.snap
	if g.failure != nil {
		s.Error = g.failure.Error()
	}
	s.Line = locales.Text(s.Line)
	s.Have, s.Signed = map[string]bool{}, map[Agent]bool{}
	for k, v := range g.snap.Have {
		s.Have[k] = v
	}
	for k, v := range g.snap.Signed {
		s.Signed[k] = v
	}
	return s
}

// Begin looks at the Mac: where Heya runs from, what is installed and
// signed in, and an agent heya's config already names (a guide left halfway).
func (g *Guide) Begin(ctx context.Context) {
	if !placed(g.o.Where.Program(), g.home) {
		g.update(func(s *Snapshot) { s.Step = Move })
		return
	}
	// heya's own folders now; the user's PATH (a login shell, slower) below.
	g.update(func(s *Snapshot) {
		s.Step = Choose
		for _, tool := range []Tool{HerdrCore, ClaudeCode, CodexCLI, AgyCLI} {
			s.Have[tool.Name] = g.findIn(tool, filepath.SplitList(g.o.Path)) != ""
		}
	})
	if agent := configAgent(g.home); agent != "" {
		api, free := configAPI(g.home), configFree(g.home)
		g.update(func(s *Snapshot) { s.Fixed, s.FixedAPI, s.FixedFree = agent, agent != Agy && api, agent != Agy && free })
		g.choose(ctx, agent, nil, agent != Agy && free)
		return
	}
	go func() {
		for _, tool := range []Tool{ClaudeCode, CodexCLI, AgyCLI} {
			if g.find(tool) != "" {
				g.update(func(s *Snapshot) { s.Have[tool.Name] = true })
			}
		}
		// Each card on its own: Claude's may wait on its servers (signedInHere).
		for _, agent := range []Agent{Claude, Codex, Agy} {
			go func() {
				if g.signedInHere(ctx, agent) {
					g.update(func(s *Snapshot) { s.Signed[agent] = true })
				}
			}()
		}
	}()
}

// Choose sets the agent and runs the rest: install, sign in, start heya.
// Not another than the one heya is set up for (Fixed); set up with an API
// (FixedAPI), it starts heya without a sign-in.
func (g *Guide) Choose(ctx context.Context, agent Agent) { g.choose(ctx, agent, nil, false) }

// ChooseAPI sets the agent to use a relay or a maker's API instead of a
// sign-in, and runs the rest: try them, install, start heya with them.
func (g *Guide) ChooseAPI(ctx context.Context, c APIChoice) { g.choose(ctx, c.Agent, &c, false) }

func (g *Guide) choose(ctx context.Context, agent Agent, c *APIChoice, free bool) {
	g.mu.Lock()
	if agent == Agy && (c != nil || free) || g.running || g.snap.Fixed != "" && (agent != g.snap.Fixed || c != nil && !g.snap.FixedAPI || free != g.snap.FixedFree && g.snap.FixedFree) {
		g.mu.Unlock()
		return
	}
	free = free || g.snap.FixedFree
	api := c != nil || g.snap.FixedAPI && !free
	if g.snap.FixedAPI {
		c = nil // heya has its address and key already
	}
	run, cancel := context.WithCancel(ctx)
	g.running, g.cancel, g.choice = true, cancel, c
	g.failure = nil
	g.snap.Agent, g.snap.API, g.snap.Free, g.snap.Error, g.snap.Running = agent, api, free, "", true
	g.mu.Unlock()
	g.changed()
	go g.flow(run, agent, c, api, free)
}

// Retry runs the guide again from where it stopped: what is done is skipped.
func (g *Guide) Retry(ctx context.Context) {
	s := g.Snapshot()
	if s.Fixed != "" {
		s.Agent = s.Fixed
	}
	g.mu.Lock()
	c := g.choice
	g.mu.Unlock()
	if s.API && c != nil {
		g.ChooseAPI(ctx, *c)
		return
	}
	g.choose(ctx, s.Agent, nil, s.Free)
}

// Back stops what runs and returns to the choice.
func (g *Guide) Back() {
	g.mu.Lock()
	if g.cancel != nil {
		g.cancel()
	}
	g.mu.Unlock()
	g.update(func(s *Snapshot) {
		g.failure = nil
		s.Step, s.Error, s.Line, s.LoginURL, s.AsksCode, s.Installing, s.API, s.Via = Choose, "", "", "", false, "", false, ""
		s.Shadowed = ""
		s.Free, s.Trying = false, false
	})
}

// Answer gives the sign-in the code its page showed.
func (g *Guide) Answer(code string) error {
	g.mu.Lock()
	answer := g.answer
	g.mu.Unlock()
	code = strings.TrimSpace(code)
	if answer == nil || code == "" {
		return locales.NewError("firstrunCodeNotNeeded")
	}
	return answer(code)
}

func (g *Guide) flow(ctx context.Context, agent Agent, c *APIChoice, api, free bool) {
	err := g.steps(ctx, agent, c, api, free)
	g.mu.Lock()
	g.running, g.cancel, g.answer = false, nil, nil
	if err == nil {
		g.choice = nil // the key is heya's now
	}
	g.mu.Unlock()
	g.update(func(s *Snapshot) {
		s.Running, s.Installing, s.AsksCode = false, "", false
		switch {
		case err == nil:
			s.Step = Done
		case ctx.Err() == nil:
			g.failure = err
			s.Error = ""
		}
	})
	if err == nil && g.o.OnDone != nil {
		g.o.OnDone()
	}
}

func (g *Guide) steps(ctx context.Context, agent Agent, c *APIChoice, api, free bool) error {
	var set *apiSetup
	if c != nil {
		var err error
		if set, err = g.connect(ctx, *c); err != nil {
			return err
		}
		if set.accountModel() == "" {
			return locales.NewError("accountsModelHint")
		}
		g.update(func(s *Snapshot) { s.Via, s.Line = set.via, "" })
	}
	for _, tool := range []Tool{HerdrCore, agent.Tool()} {
		// One the user installed long ago is installed anew.
		old := false
		if g.find(tool) != "" {
			if _, _, old = g.tooOld(ctx, tool); !old {
				g.update(func(s *Snapshot) { s.Have[tool.Name] = true })
				continue
			}
		}
		// Not there while it is installed anew: the page shows it at work, not done.
		g.update(func(s *Snapshot) {
			s.Step, s.Installing, s.Line, s.Have[tool.Name], s.Shadowed = Install, tool.Name, "", false, ""
		})
		if err := g.install(ctx, tool); err != nil {
			return err
		}
		if g.find(tool) == "" {
			return locales.NewError("firstrunInstalledMissing", tool.Shown())
		}
		// The new one is in ~/.local/bin; the user's PATH may still find the old one first.
		if old {
			if version, path, still := g.tooOld(ctx, tool); still {
				g.update(func(s *Snapshot) { s.Shadowed = tool.Name })
				return locales.NewError("firstrunToolStillOld", tool.Shown(), version, floorOf(tool), path)
			}
		}
		g.update(func(s *Snapshot) { s.Have[tool.Name], s.Installing = true, "" })
	}
	if free {
		// Signed in to 小浣熊, not to Claude Code; then a real task, not a word, says it works.
		g.update(func(s *Snapshot) { s.Step, s.Line = Login, "" })
		if err := g.waitFree(ctx); err != nil {
			return err
		}
		if err := claudeOnboarded(g.home); err != nil {
			return err
		}
		g.update(func(s *Snapshot) { s.Step, s.Line = Start, "" })
		if err := g.start(ctx, agent, nil, true, true); err != nil {
			return err
		}
		return g.tryFree(ctx)
	}
	if api {
		// No sign-in; Claude Code's own first screens are marked seen all the same.
		if agent == Claude {
			if err := claudeOnboarded(g.home); err != nil {
				return err
			}
		}
		g.update(func(s *Snapshot) { s.Step, s.Line = Start, "" })
		return g.start(ctx, agent, set, true, false)
	}
	g.update(func(s *Snapshot) { s.Step, s.Line = Login, "" })
	if err := g.signIn(ctx, agent); err != nil {
		return err
	}
	g.update(func(s *Snapshot) { s.Step, s.Line, s.LoginURL, s.Signed[agent] = Start, "", "", true })
	return g.start(ctx, agent, nil, false, false)
}

// floorOf is the oldest version of an agent the guide goes on with: the one
// it would take from the mirror. "" for a tool with none.
func floorOf(tool Tool) string {
	m, _ := mirrorOf(tool, runtime.GOARCH)
	return m.floor
}

// tooOld: the agent the login shell finds says a version under its floor.
// One that says none (or a shell that cannot be asked) is gone on with.
func (g *Guide) tooOld(ctx context.Context, tool Tool) (version, path string, old bool) {
	// Codex only: 0.149.1 is known refused, 0.160.0 known answered. Claude Code
	// under its mirror floor is not known to fail (2.1.295 ran well, docs/design/agent.md).
	floor := floorOf(tool)
	if floor == "" || tool.Name != CodexCLI.Name {
		return "", "", false
	}
	ask := g.o.Version
	if ask == nil {
		ask = g.shellVersion
	}
	version, path = ask(ctx, tool)
	return version, path, version != "" && !atLeast(version, floor)
}

// find is where a tool is: herdr-core exactly where heya's config names it,
// the agent on heya's PATH or, installed by the user, on theirs (loginpath.go).
func (g *Guide) find(tool Tool) string {
	if tool.Name == HerdrCore.Name {
		return g.findIn(tool, []string{filepath.Join(g.home, ".local", "bin")})
	}
	if path := g.findIn(tool, filepath.SplitList(g.o.Path)); path != "" {
		return path
	}
	return g.findIn(tool, g.loginDirs())
}

func (g *Guide) findIn(tool Tool, dirs []string) string {
	for _, dir := range dirs {
		path := filepath.Join(dir, tool.Name)
		if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() && info.Mode().Perm()&0o111 != 0 {
			return path
		}
	}
	return ""
}

// start writes heya's config (unless one is there) and starts heya from the
// engine in this app, so the LaunchAgent points into it. A config already
// there is never changed, and must name the agent chosen, and the API (set,
// whose key goes on standard input) or the sign-in.
func (g *Guide) start(ctx context.Context, agent Agent, set *apiSetup, api, free bool) error {
	engine, ok := g.o.Where.Bundled()
	if !ok {
		return locales.NewError("firstrunPackageIncomplete")
	}
	if !exists(configPath(g.home)) {
		args := []string{engine.CLI(), "init", "--agent", string(agent)}
		cmd := g.command(engine.Node)
		if free {
			args = append(args, "--free", Xhz.ID)
		}
		if set != nil {
			args = append(args, "--api-base", set.baseURL)
			if set.model != "" {
				args = append(args, "--model", set.model)
			}
			args = append(args, "--small-model", set.accountModel())
			args = append(args, "--api-key-stdin")
			cmd.Stdin = strings.NewReader(set.key + "\n")
		}
		cmd.Args = append(cmd.Args, args...)
		if err := g.run(ctx, cmd, g.line); err != nil {
			return locales.NewError("firstrunConfigWriteFailed", g.why())
		}
	}
	named, hasAPI, hasFree := configAgent(g.home), configAPI(g.home), configFree(g.home)
	g.update(func(s *Snapshot) { s.Fixed, s.FixedAPI, s.FixedFree = named, hasAPI, hasFree })
	switch {
	case hasFree != free && hasFree:
		return locales.NewError("firstrunConfigIsFree", Xhz.Label)
	case hasFree != free:
		return locales.NewError("firstrunConfigNotFree")
	case named == "":
		return locales.NewError("firstrunAgentMissing")
	case named != agent:
		return locales.NewError("firstrunAgentMismatch", named.Tool().Label)
	case hasAPI != api && hasAPI:
		return locales.NewError("firstrunExistingAPI")
	case hasAPI != api:
		return locales.NewError("firstrunExistingSubscription")
	}
	// Its closing check counts heya.db, which only the started daemon makes:
	// its exit says little here, heya answering does.
	setupErr := g.run(ctx, g.command(engine.Node, engine.CLI(), "setup", "--start"), g.line)
	port := configPort(g.home)
	for deadline := time.Now().Add(g.o.Wait); !listening(port); {
		if time.Now().After(deadline) {
			if setupErr != nil {
				return locales.NewError("firstrunStartFailed", g.why())
			}
			return locales.NewError("firstrunStartTimeout")
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(500 * time.Millisecond):
		}
	}
	return nil
}

func (g *Guide) update(change func(*Snapshot)) {
	g.mu.Lock()
	change(&g.snap)
	g.mu.Unlock()
	g.changed()
}

func (g *Guide) changed() {
	if g.o.OnChange != nil {
		g.o.OnChange()
	}
}

// placed: Heya runs from Applications (the system's or the user's), not
// from its disk image or a copy macOS moved aside.
func placed(program, home string) bool {
	return strings.HasPrefix(program, "/Applications/") || strings.HasPrefix(program, filepath.Join(home, "Applications")+"/")
}

func configPath(home string) string { return filepath.Join(home, ".heya", "config.json") }

type heyaConfig struct {
	Agent *struct {
		Kind    string `json:"kind"`
		Account string `json:"account"`
	} `json:"agent"`
	Accounts map[string]struct {
		Kind string `json:"kind"`
		Free string `json:"free"`
	} `json:"accounts"`
	App *struct {
		Port int `json:"port"`
	} `json:"app"`
}

func readConfig(home string) heyaConfig {
	var config heyaConfig
	if data, err := os.ReadFile(configPath(home)); err == nil {
		_ = json.Unmarshal(data, &config)
	}
	return config
}

// configAgent is the agent heya's config names, "" without one.
func configAgent(home string) Agent {
	if config := readConfig(home); config.Agent != nil && (config.Agent.Kind == string(Claude) || config.Agent.Kind == string(Codex) || config.Agent.Kind == string(Agy)) {
		return Agent(config.Agent.Kind)
	}
	return ""
}

// configAPI: heya's config gives the agent a relay's or a maker's API: its
// account (agent.account) is an api one.
func configAPI(home string) bool {
	config := readConfig(home)
	return config.Agent != nil && config.Agent.Account != "" && config.Accounts[config.Agent.Account].Kind == "api"
}

// configPort is where heya answers Heya: the config's app.port, else 8790.
func configPort(home string) int {
	if config := readConfig(home); config.App != nil && config.App.Port > 0 && config.App.Port < 65536 {
		return config.App.Port
	}
	return 8790
}

func listening(port int) bool {
	conn, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)), time.Second)
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}
