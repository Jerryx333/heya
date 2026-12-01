package firstrun

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"github.com/egoist/mygo/i18n"
	"io"
	"io/fs"
	"net/url"
	"os"
	"os/exec"
	"heya/apps/desktop/locales"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

// command is a program the guide runs (with exec): in the user's home, with
// the guide's environment. Output held open by something it left behind
// ends the wait after a while (exec's WaitDelay).
func (g *Guide) command(name string, args ...string) *exec.Cmd {
	cmd := exec.Command(name, args...)
	cmd.Dir, cmd.Env = g.home, g.env()
	cmd.WaitDelay = 2 * time.Second
	return cmd
}

// afterStart, for tests, runs once cmd has started, before exec watches it.
var afterStart func(*exec.Cmd)

// env is Heya's own, with heya's PATH, the user's home, and none of what an
// agent terminal leaves behind (HC_*: herdr-core ends whatever carries its
// scope when that terminal goes) or what would point heya elsewhere.
func (g *Guide) env() []string {
	var env []string
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		if key == "PATH" || key == "HOME" || key == "HEYA_HOME" || key == "HEYA_AGENT_TOKEN" || key == "HEYA_LANG" || strings.HasPrefix(key, "HC_") || strings.HasPrefix(key, "NODE_") || borrowedSignIn(key) {
			continue
		}
		env = append(env, entry)
	}
	// Codex's installer asks nothing when told not to (it would only offer to start Codex).
	// heya init and heya setup have no settings to read yet: they say what they
	// say in the language Heya shows.
	lang := "zh-Hans"
	if strings.HasPrefix(i18n.Locale(), "en") {
		lang = "en"
	}
	return append(env, "HOME="+g.home, "PATH="+g.path(), "CODEX_NON_INTERACTIVE=1", "HEYA_LANG="+lang)
}

// borrowedSignIn: a sign-in or config folder Heya's own environment brought
// along, not this user's. Heya opened from a heya task's terminal has
// its owner's Claude token, and Claude Code and Codex then say signed in;
// heya, set up on it, would run on someone else's account.
func borrowedSignIn(key string) bool {
	// XDG_CONFIG_HOME: Claude Code picks a sign-in profile under it (codex-sol
	//); OPENAI_* has Codex's workload identity too. Opened from Finder,
	// Heya has none of these: the guide runs as it would then.
	return strings.HasPrefix(key, "ANTHROPIC_") || strings.HasPrefix(key, "CLAUDE") ||
		strings.HasPrefix(key, "CODEX_") || strings.HasPrefix(key, "OPENAI_") || key == "XDG_CONFIG_HOME"
}

var escapes = regexp.MustCompile(`\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Za-z0-9]|[\x00-\x08\x0b-\x1f\x7f]`)

// run runs a command to its end, each line it prints (out or err, a
// carriage return ends one too) going to line, the last few kept for why.
func (g *Guide) run(ctx context.Context, cmd *exec.Cmd, line func(string)) error {
	g.mu.Lock()
	g.lines = nil
	g.mu.Unlock()
	reader, writer := io.Pipe()
	cmd.Stdout, cmd.Stderr = writer, writer
	read := make(chan struct{})
	go func() {
		defer close(read)
		scanner := bufio.NewScanner(reader)
		scanner.Buffer(make([]byte, 4096), 256*1024)
		scanner.Split(splitLines)
		for scanner.Scan() {
			text := strings.TrimSpace(escapes.ReplaceAllString(scanner.Text(), ""))
			if text == "" {
				continue
			}
			g.mu.Lock()
			g.lines = append(g.lines, text)
			if len(g.lines) > 12 {
				g.lines = g.lines[len(g.lines)-12:]
			}
			g.mu.Unlock()
			line(text)
		}
		_, _ = io.Copy(io.Discard, reader)
	}()
	err := g.exec(ctx, cmd)
	_ = writer.Close()
	<-read
	return err
}

func splitLines(data []byte, atEOF bool) (int, []byte, error) {
	if i := bytes.IndexAny(data, "\r\n"); i >= 0 {
		return i + 1, data[:i], nil
	}
	if atEOF && len(data) > 0 {
		return len(data), data, nil
	}
	return 0, nil, nil
}

// line shows a command's progress.
func (g *Guide) line(text string) {
	g.update(func(s *Snapshot) { s.Line = text })
}

// why is the line that says what went wrong: heya's own failure mark, an
// error, or else the last line printed.
func (g *Guide) why() string {
	g.mu.Lock()
	defer g.mu.Unlock()
	for _, text := range g.lines {
		if strings.Contains(text, "✗") || strings.Contains(strings.ToLower(text), "error") {
			return text
		}
	}
	if len(g.lines) == 0 {
		return locales.FirstrunNoOutput()
	}
	return g.lines[len(g.lines)-1]
}

// install runs a tool's official installer, which checks its own download
// (checksums, Herdr Core's signature). pipefail: a download that fails
// fails the step instead of running nothing. A download that failed on the
// network or the server is tried again, three times in all, before the
// guide stops on it in plain words. Claude Code and
// Codex, their official address failing so, come from the npm mirror in
// China instead, each try (mirror.go); what the mirror gives that
// fails a check stops the guide at once, nothing installed.
func (g *Guide) install(ctx context.Context, tool Tool) error {
	const tries = 3
	m, hasMirror := mirrorOf(tool, runtime.GOARCH)
	for try := 1; ; try++ {
		err := g.installOnce(ctx, tool)
		if err == nil || ctx.Err() != nil {
			return err
		}
		why := g.why()
		kind := downloadTrouble(why)
		if hasMirror && g.trouble() != "" {
			err := g.fromMirror(ctx, tool, m)
			if err == nil || ctx.Err() != nil {
				return err
			}
			var failed *checkError
			if errors.As(err, &failed) {
				return errors.New(mirrorError(tool, why, err, true))
			}
			if try == tries {
				return errors.New(mirrorError(tool, why, err, false))
			}
		} else if kind == "" || try == tries {
			return errors.New(installError(tool, why, kind))
		}
		g.update(func(s *Snapshot) {
			s.Line = locales.Message("firstrunInstallRetry", tool.Shown(), int(g.o.Again/time.Second), try+1, tries)
		})
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(g.o.Again):
		}
	}
}

// installOnce fetches the installer, then runs it. A page that is not a
// script (claude.ai sends some regions to one) is not run: it says so in a
// line downloadTrouble knows.
func (g *Guide) installOnce(ctx context.Context, tool Tool) error {
	run, cancel := context.WithTimeout(ctx, 15*time.Minute)
	defer cancel()
	cmd := g.command("/bin/bash", "-c", `set -o pipefail
script=$(curl -fsSL "$1") || exit
case $script in '#!'*) ;; *) echo "heya: $1 gave a web page, not an installer" >&2; exit 65 ;; esac
printf '%s\n' "$script" | "$2"`, "install", tool.Script, tool.Shell)
	return g.run(run, cmd, g.line)
}

// trouble is the download trouble any of the installer's last lines tells
// of: its own downloads print curl's line too, not always last.
func (g *Guide) trouble() string {
	g.mu.Lock()
	defer g.mu.Unlock()
	for i := len(g.lines) - 1; i >= 0; i-- {
		if kind := downloadTrouble(g.lines[i]); kind != "" {
			return kind
		}
	}
	return ""
}

var (
	curlCode   = regexp.MustCompile(`curl: \((\d+)\)`)
	httpStatus = regexp.MustCompile(`returned error: (\d{3})`)
)

// downloadTrouble is what kind of trouble curl's line says the download
// had: "network" (the address not found or not reached, timed out, a TLS
// handshake cut), "server" (a 5xx), "refused" (403 or 451, often the
// region), or "" for anything else, an installer's own failure among them.
func downloadTrouble(why string) string {
	if strings.Contains(why, "gave a web page, not an installer") {
		return "refused"
	}
	m := curlCode.FindStringSubmatch(why)
	if m == nil {
		return ""
	}
	switch m[1] {
	case "5", "6", "7", "28", "35", "52", "55", "56":
		return "network"
	case "22":
		status := httpStatus.FindStringSubmatch(why)
		switch {
		case status == nil:
			return ""
		case status[1][0] == '5':
			return "server"
		case status[1] == "403" || status[1] == "451":
			return "refused"
		}
	}
	return ""
}

// installError says why a tool did not install in words a friend reads,
// curl's own line after them for whoever helps.
func installError(tool Tool, why, kind string) string {
	host := tool.host()
	var plain string
	switch kind {
	case "network":
		plain = locales.FirstrunDownloadNetwork(host)
	case "server":
		plain = locales.FirstrunDownloadServer(host)
	case "refused":
		plain = locales.FirstrunDownloadRegion(host)
	default:
		return locales.FirstrunInstallFailed(tool.Shown(), why)
	}
	return locales.FirstrunInstallDetail(tool.Shown(), plain, why)
}

// mirrorError says why a tool came from neither its official address nor
// the mirror: failed, a check failed (nothing installed); else the mirror
// was not reached either.
func mirrorError(tool Tool, why string, err error, failed bool) string {
	if failed {
		return locales.FirstrunMirrorVerificationFailed(tool.Shown(), tool.host(), err.Error())
	}
	return locales.FirstrunDownloadsFailed(tool.Shown(), tool.host(), why, err.Error())
}

// host is the official installer's host.
func (t Tool) host() string {
	if u, err := url.Parse(t.Script); err == nil && u.Host != "" {
		return u.Host
	}
	return t.Script
}

var (
	pageURL  = regexp.MustCompile(`https://[^\s"'<>]+`)
	asksCode = regexp.MustCompile(`(?i)paste.*code|code.*paste|enter.*code`)
)

// signIn has the agent signed in with its own login: it opens the browser
// (and prints the page, kept to open again); a page that hands out a code
// to paste back is answered through Answer. Done when the agent says so.
func (g *Guide) signIn(ctx context.Context, agent Agent) error {
	if !g.signedInHere(ctx, agent) {
		if err := g.login(ctx, agent); err != nil {
			return err
		}
	}
	if agent == Claude {
		if err := claudeOnboarded(g.home); err != nil {
			return err
		}
	}
	return nil
}

func (g *Guide) login(ctx context.Context, agent Agent) error {
	if agent == Agy {
		return g.loginAgy(ctx)
	}
	bin := g.find(agent.Tool())
	args := []string{"auth", "login"}
	if agent == Codex {
		args = []string{"login"}
	}
	login, cancel := context.WithTimeout(ctx, 15*time.Minute)
	defer cancel()
	cmd := g.command(bin, args...)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	g.mu.Lock()
	g.answer = func(code string) error { _, err := io.WriteString(stdin, code+"\n"); return err }
	g.mu.Unlock()
	defer func() {
		g.mu.Lock()
		g.answer = nil
		g.mu.Unlock()
	}()
	exited := make(chan error, 1)
	go func() {
		exited <- g.run(login, cmd, func(text string) {
			g.update(func(s *Snapshot) {
				s.Line = text
				if url := pageURL.FindString(text); url != "" {
					s.LoginURL = url
				}
				if asksCode.MatchString(text) {
					s.AsksCode = true
				}
			})
		})
	}()
	tick := time.NewTicker(g.o.Poll)
	defer tick.Stop()
	for {
		select {
		case <-tick.C:
			if g.signedIn(ctx, agent) {
				cancel()
				<-exited
				return nil
			}
		case err := <-exited:
			if g.signedIn(ctx, agent) {
				return nil
			}
			switch {
			case ctx.Err() != nil:
				return ctx.Err()
			case errors.Is(login.Err(), context.DeadlineExceeded):
				return locales.NewError("firstrunLoginTimeout")
			case err != nil:
				return locales.NewError("firstrunLoginFailed", g.why())
			}
			return locales.NewError("firstrunLoginClosed")
		}
	}
}

// signedIn asks the agent itself: `claude auth status --json` says
// loggedIn, `codex login status` exits 0.
func (g *Guide) signedIn(ctx context.Context, agent Agent) bool {
	bin := g.find(agent.Tool())
	if bin == "" {
		return false
	}
	check, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	if agent == Agy {
		return g.agySignIn(check, bin) == agySignedIn
	}
	if agent == Codex {
		return g.exec(check, g.command(bin, "login", "status")) == nil
	}
	cmd := g.command(bin, "auth", "status", "--json")
	var out bytes.Buffer
	cmd.Stdout = &out
	_ = g.exec(check, cmd)
	var status struct {
		LoggedIn bool `json:"loggedIn"`
	}
	return json.Unmarshal(out.Bytes(), &status) == nil && status.LoggedIn
}

// signedInHere: signedIn, or for Claude signed in by a token the user's own
// startup files give it (shellToken). Once the token answered, it is not
// tried again while Heya runs: the card's check and the click share it.
func (g *Guide) signedInHere(ctx context.Context, agent Agent) bool {
	if agent == Agy && !agyOnboarded(g.home) {
		return false
	}
	if g.signedIn(ctx, agent) {
		return true
	}
	if agent != Claude {
		return false
	}
	// One check at a time: the card's and a click while it runs share it.
	g.tokenMu.Lock()
	defer g.tokenMu.Unlock()
	if !g.tokenSeen {
		g.tokenSeen = g.shellToken(ctx)
	}
	return g.tokenSeen
}

// tokenTimeout: the login shell's startup, Claude's status and one short
// prompt to Claude's servers.
const tokenTimeout = 60 * time.Second

// shellTokenScript: Claude Code as the login shell finds it says it holds a
// token (authMethod oauth_token, CLAUDE_CODE_OAUTH_TOKEN from `claude
// setup-token`), and a one-line prompt with it is answered: `auth status`
// says signed in for any token, a wrong or expired one only fails there
// (401, exit 1). Asked from the home folder or not at all: never from where
// Heya was started, whose project settings would be read. Only yes or no
// reaches fd 3; what Claude prints goes nowhere.
const shellTokenScript = `if cd 2>/dev/null && command claude auth status --json </dev/null 2>/dev/null | grep -q '"authMethod": *"oauth_token"' && command claude -p 'Reply with: ok' --max-turns 1 </dev/null >/dev/null 2>&1; then printf '\n` + pathMark + `yes\n' >&3; else printf '\n` + pathMark + `no\n' >&3; fi`

// shellToken: Claude Code signed in by a token the user's startup files set
// (export CLAUDE_CODE_OAUTH_TOKEN=… in ~/.zshrc). heya's sessions have it too,
// as they start Claude from the same login shell (src/agent/hc.ts); the
// guide's own check runs outside that shell and never sees it. The
// shell starts from the guide's environment, without what Heya's own brought
// along (env): only the user's startup files can give the token.
func (g *Guide) shellToken(ctx context.Context) bool {
	if g.o.ShellToken != nil {
		return g.o.ShellToken(ctx)
	}
	return g.shellAsk(ctx, shellTokenScript, g.tokenEnv(), tokenTimeout) == "yes"
}

// tokenEnv is env without a ZDOTDIR Heya's own environment brought along: zsh
// would read that folder's startup files (a heya task terminal's, with its
// owner's token), not the user's (codex 评审). One the user's own
// ~/.zshenv sets is still set there.
func (g *Guide) tokenEnv() []string {
	var env []string
	for _, entry := range g.env() {
		if !strings.HasPrefix(entry, "ZDOTDIR=") {
			env = append(env, entry)
		}
	}
	return env
}

// claudeOnboarded marks Claude Code's own first-run screens (text style,
// notes) as seen in ~/.claude.json, as a headless install does: heya starts
// Claude in a terminal nobody watches, where they would wait for good.
// Nothing else in the file changes.
func claudeOnboarded(home string) error {
	path := filepath.Join(home, ".claude.json")
	if real, err := filepath.EvalSymlinks(path); err == nil {
		path = real
	}
	fields := map[string]json.RawMessage{}
	mode := os.FileMode(0o600)
	data, err := os.ReadFile(path)
	switch {
	case err == nil:
		// A file of just null reads as no fields at all (codex-sol).
		if json.Unmarshal(data, &fields) != nil || fields == nil {
			return locales.NewError("firstrunClaudeConfigUnreadable")
		}
		if string(fields["hasCompletedOnboarding"]) == "true" {
			return nil
		}
		if info, err := os.Stat(path); err == nil {
			mode = info.Mode().Perm()
		}
	case !errors.Is(err, fs.ErrNotExist):
		return err
	}
	fields["hasCompletedOnboarding"] = json.RawMessage("true")
	out, err := json.MarshalIndent(fields, "", "  ")
	if err != nil {
		return err
	}
	temp, err := os.CreateTemp(filepath.Dir(path), ".claude.json.heya-*")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	if _, err := temp.Write(append(out, '\n')); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Chmod(mode); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(temp.Name(), path)
}
