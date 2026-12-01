package firstrun

import (
	"context"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo/i18n"
	"heya/apps/desktop/internal/heyacli"
)

// A Mac new to heya, offline: a curl that hands out stand-in installers, an
// agent whose sign-in finishes when the test says, and an engine whose heya
// writes a config and "starts" (a listener stands for the daemon).
type mac struct {
	t      *testing.T
	root   string
	home   string
	fakes  string
	app    string
	done   chan struct{}
	guide  *Guide
	signed string
	user   string // the user's login PATH (Options.LoginPath)
	// token: Claude answers with a token the login shell gives it (Options.ShellToken).
	token atomic.Bool
	asked atomic.Int32 // how many times ShellToken was asked
	// version is what the login shell's agent says (Options.Version); nil: none.
	version func(Tool) (string, string)

	mu    sync.Mutex
	lines []string // every line the page showed
}

// shown: the page showed a line containing text.
func (m *mac) shown(text string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, line := range m.lines {
		if strings.Contains(line, text) {
			return true
		}
	}
	return false
}

const fakeCurl = `#!/bin/sh
for a; do url=$a; done
case $url in *herdr*) f=herdr ;; *claude*) f=claude ;; *codex*) f=codex ;; *) exit 6 ;; esac
if [ -f "$FAKES/$f.once" ]; then rm "$FAKES/$f.once"; echo "curl: (7) Failed to connect to example.com port 443" >&2; exit 7; fi
if [ -f "$FAKES/$f.offline" ]; then echo "curl: (6) Could not resolve host: example.com" >&2; exit 6; fi
if [ -f "$FAKES/$f.fail" ]; then echo "curl: (22) The requested URL returned error: 503" >&2; exit 22; fi
if [ -f "$FAKES/$f.page" ]; then echo "<!DOCTYPE html><title>App unavailable in region</title>"; exit 0; fi
cat "$FAKES/$f.sh"
`

// The installers put a program into ~/.local/bin, as the real ones do.
const fakeInstaller = `#!/bin/sh
mkdir -p "$HOME/.local/bin"
cp "$FAKES/%s-bin" "$HOME/.local/bin/%s"
chmod 755 "$HOME/.local/bin/%s"
echo "%s installed"
`

const fakeClaude = `#!/bin/sh
case "$1 $2" in
"auth status")
  if [ -f "$HOME/.signed-in" ]; then echo '{"loggedIn": true, "authMethod": "claude.ai"}'; exit 0; fi
  echo '{"loggedIn": false, "authMethod": "none"}'; exit 1 ;;
"auth login")
  echo "Opening browser to sign in…"
  echo "If the browser didn't open, visit: https://claude.ai/oauth/authorize?code=true&state=abc"
  echo "Paste code here if prompted >"
  while [ ! -f "$HOME/.signed-in" ]; do
    if read -r code && [ "$code" = "the-code" ]; then : > "$HOME/.signed-in"; fi
    sleep 0.02
  done
  echo "Login successful."; exit 0 ;;
esac
exit 2
`

const fakeNode = `#!/bin/sh
shift
case "$1" in
init)
  [ "$2" = --agent ] || exit 1
  mkdir -p "$HOME/.heya"
  printf '%s\n' "$@" > "$HOME/.init-args"
  kind=subscription free=
  case " $* " in *" --api-key-stdin "*) cat > "$HOME/.init-key"; kind=api ;; esac
  case " $* " in *" --free xhz "*) kind=api free=',"free":"xhz"' ;; esac
  printf '{"accounts":{"main":{"kind":"%s"%s}},"agent":{"kind":"%s","runtime":"hc","account":"main"},"app":{"port":%s}}\n' "$kind" "$free" "$3" "$FAKE_PORT" > "$HOME/.heya/config.json"
  echo "$HOME/.heya/config.json" ;;
free)
  echo "probing…"
  if [ -f "$FAKES/probe.fail" ]; then echo '{"ok":false,"why":"小浣熊的登录失效了：打开小浣熊重新登录。"}'; exit 1; fi
  : > "$HOME/.probed"; mkdir -p "$HOME/.heya/free"; : > "$HOME/.heya/free/probe-ok"; echo '{"ok":true,"dir":"/x"}' ;;
setup)
  echo "→ 写入 ~/Library/LaunchAgents/ai.heya.daemon.plist"
  mkdir -p "$HOME/Library/LaunchAgents"
  : > "$HOME/Library/LaunchAgents/ai.heya.daemon.plist"
  echo "→ 启动 ai.heya.daemon"
  echo "✗ 状态库 heya.db：全新安装会在第一次启动时建"
  exit 1 ;;
*) exit 64 ;;
esac
`

func write(t *testing.T, path, text string, mode os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), mode); err != nil {
		t.Fatal(err)
	}
}

func newMac(t *testing.T, place string) *mac {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("requires the Mac guide and POSIX executable fixtures")
	}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	m := &mac{t: t, root: root, home: filepath.Join(root, "home"), fakes: filepath.Join(root, "fakes"), done: make(chan struct{}, 1)}
	// Under the test's home: ~/Applications counts as Applications.
	m.app = filepath.Join(m.home, place, "Heya.app")
	write(t, filepath.Join(m.app, "Contents", "MacOS", "Heya"), "#!/bin/sh\n", 0o755)
	engine := filepath.Join(m.app, "Contents", "Resources", "engine")
	write(t, filepath.Join(engine, "node"), fakeNode, 0o755)
	write(t, filepath.Join(engine, "heya", "src", "cli.ts"), "", 0o644)
	write(t, filepath.Join(m.fakes, "bin", "curl"), fakeCurl, 0o755)
	write(t, filepath.Join(m.fakes, "bin", "codesign"), fakeCodesign, 0o755)
	for _, tool := range []string{"herdr-core", "claude", "codex"} {
		short := strings.TrimSuffix(tool, "-core")
		// The curl above hands out <short>.sh, which copies <tool>-bin.
		write(t, filepath.Join(m.fakes, short+".sh"), strings.ReplaceAll(fakeInstaller, "%s", tool), 0o644)
	}
	write(t, filepath.Join(m.fakes, "herdr-core-bin"), "#!/bin/sh\necho hc 0.1.18\n", 0o755)
	write(t, filepath.Join(m.fakes, "claude-bin"), fakeClaude, 0o755)
	write(t, filepath.Join(m.fakes, "codex-bin"), "#!/bin/sh\n[ \"$1 $2\" = 'login status' ] && [ -f \"$HOME/.signed-in\" ]\n", 0o755)
	if err := os.MkdirAll(m.home, 0o700); err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	t.Setenv("FAKES", m.fakes)
	t.Setenv("FAKE_PORT", strconv.Itoa(listener.Addr().(*net.TCPAddr).Port))
	where := heyacli.Where{Home: m.home, Executable: filepath.Join(m.app, "Contents", "MacOS", "Heya"), Getenv: func(string) string { return "" }}
	path := strings.Join([]string{filepath.Join(m.home, ".local", "bin"), filepath.Join(m.fakes, "bin"), "/usr/bin", "/bin"}, ":")
	// No mirror unless a test starts one: the address refuses.
	m.guide = New(Options{Where: where, Path: path, Poll: 20 * time.Millisecond, Again: 10 * time.Millisecond, Wait: 3 * time.Second,
		Registry: "http://127.0.0.1:1", Codesign: filepath.Join(m.fakes, "bin", "codesign"),
		OnDone: func() { m.done <- struct{}{} }, LoginPath: func(context.Context) string { return m.user },
		ShellToken: func(context.Context) bool { m.asked.Add(1); return m.token.Load() },
		Version: func(_ context.Context, tool Tool) (string, string) {
			if m.version == nil {
				return "", ""
			}
			return m.version(tool)
		}})
	m.guide.o.OnChange = func() {
		line := m.guide.Snapshot().Line
		m.mu.Lock()
		m.lines = append(m.lines, line)
		m.mu.Unlock()
	}
	return m
}

// until waits for the guide to reach a state, failing with the last one.
func (m *mac) until(what string, ok func(Snapshot) bool) Snapshot {
	m.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		s := m.guide.Snapshot()
		if ok(s) {
			return s
		}
		if time.Now().After(deadline) {
			m.t.Fatalf("never %s; last %+v", what, s)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestGuideInstallsSignsInAndStartsHeya(t *testing.T) {
	m := newMac(t, "Applications")
	// A ~/.claude.json from an earlier Claude Code keeps everything but the mark.
	write(t, filepath.Join(m.home, ".claude.json"), `{"numStartups": 3, "theme": "light"}`, 0o644)
	if !Needed(m.guide.o.Where) {
		t.Fatal("a Mac without heya needs the guide")
	}
	ctx := context.Background()
	m.guide.Begin(ctx)
	s := m.until("waits for a choice", func(s Snapshot) bool { return s.Step == Choose })
	if s.Have["claude"] || s.Have["herdr-core"] {
		t.Fatalf("nothing installed yet: %+v", s.Have)
	}
	m.guide.Choose(ctx, Claude)
	s = m.until("asks to sign in", func(s Snapshot) bool { return s.Step == Login && s.LoginURL != "" && s.AsksCode })
	if !s.Have["herdr-core"] || !s.Have["claude"] || !strings.HasPrefix(s.LoginURL, "https://claude.ai/oauth/authorize") {
		t.Fatalf("installed and shown the page: %+v", s)
	}
	if err := m.guide.Answer("the-code"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-m.done:
	case <-time.After(10 * time.Second):
		t.Fatalf("heya never started: %+v", m.guide.Snapshot())
	}
	s = m.guide.Snapshot()
	if s.Step != Done || s.Error != "" || !s.Signed[Claude] {
		t.Fatalf("done: %+v", s)
	}
	if configAgent(m.home) != Claude {
		t.Fatal("heya's config names Claude")
	}
	var claude map[string]any
	data, _ := os.ReadFile(filepath.Join(m.home, ".claude.json"))
	if err := json.Unmarshal(data, &claude); err != nil || claude["hasCompletedOnboarding"] != true || claude["theme"] != "light" || claude["numStartups"] != float64(3) {
		t.Fatalf("~/.claude.json: %s", data)
	}
	if info, _ := os.Stat(filepath.Join(m.home, ".claude.json")); info.Mode().Perm() != 0o644 {
		t.Fatalf("mode kept: %v", info.Mode())
	}
	if Needed(m.guide.o.Where) {
		t.Fatal("set up: no guide next time")
	}
}

func TestGuideStopsOnAFailedInstallAndResumes(t *testing.T) {
	m := newMac(t, "Applications")
	write(t, filepath.Join(m.fakes, "claude.fail"), "", 0o644)
	ctx := context.Background()
	m.guide.Begin(ctx)
	m.guide.Choose(ctx, Claude)
	s := m.until("stops", func(s Snapshot) bool { return s.Error != "" && !s.Running })
	if s.Step != Install || !strings.Contains(s.Error, "Claude Code 没装上") || !strings.Contains(s.Error, "503") || !s.Have["herdr-core"] {
		t.Fatalf("stopped at the install: %+v", s)
	}
	// Signed in already elsewhere: the retry skips herdr-core and the sign-in.
	_ = os.Remove(filepath.Join(m.fakes, "claude.fail"))
	write(t, filepath.Join(m.home, ".signed-in"), "", 0o644)
	m.guide.Retry(ctx)
	select {
	case <-m.done:
	case <-time.After(10 * time.Second):
		t.Fatalf("heya never started: %+v", m.guide.Snapshot())
	}
}

// A download that fails on the network once is tried again by itself
//; one that keeps failing stops in plain words.
func TestGuideTriesAFailedDownloadAgain(t *testing.T) {
	m := newMac(t, "Applications")
	write(t, filepath.Join(m.fakes, "claude.once"), "", 0o644)
	write(t, filepath.Join(m.fakes, "codex.offline"), "", 0o644)
	write(t, filepath.Join(m.home, ".signed-in"), "", 0o644)
	ctx := context.Background()
	m.guide.Begin(ctx)
	m.guide.Choose(ctx, Codex)
	s := m.until("stops", func(s Snapshot) bool { return s.Error != "" && !s.Running })
	want := "Codex 没装上：官方地址（chatgpt.com）和国内镜像都没下下来，多半是网络的问题。开着代理或换个网络，再点「重试」。原话：官方 curl: (6) Could not resolve host: example.com；国内镜像 Get \"http://127.0.0.1:1/@openai/codex/darwin-"
	if !strings.HasPrefix(s.Error, want) {
		t.Fatalf("got %q", s.Error)
	}
	m.guide.Back()
	m.guide.Choose(ctx, Claude)
	select {
	case <-m.done:
	case <-time.After(10 * time.Second):
		t.Fatalf("the second try never ran: %+v", m.guide.Snapshot())
	}
}

func TestInstallErrorsInPlainWords(t *testing.T) {
	for _, c := range []struct{ why, want string }{
		{"curl: (22) The requested URL returned error: 503", "Claude Code 没装上：它的官方下载地址（claude.ai）暂时出错了，是对方的问题，过几分钟再点「重试」。原话：curl: (22) The requested URL returned error: 503"},
		{"curl: (22) The requested URL returned error: 403", "Claude Code 没装上：它的官方下载地址（claude.ai）不让这个网络下载，常见于所在地区不支持。开着代理再点「重试」。原话：curl: (22) The requested URL returned error: 403"},
		{"curl: (28) Operation timed out after 30001 milliseconds", "Claude Code 没装上：连不上它的官方下载地址（claude.ai），多半是网络的问题。开着代理或换个网络，再点「重试」。原话：curl: (28) Operation timed out after 30001 milliseconds"},
		{"Error: unsupported architecture", "Claude Code 没装上：Error: unsupported architecture"},
	} {
		if got := installError(ClaudeCode, c.why, downloadTrouble(c.why)); got != c.want {
			t.Errorf("%s:\n got %s\nwant %s", c.why, got, c.want)
		}
	}
}

func TestGuideFromDiskImageAsksToMove(t *testing.T) {
	m := newMac(t, "Downloads")
	m.guide.Begin(context.Background())
	if s := m.guide.Snapshot(); s.Step != Move {
		t.Fatalf("outside Applications: %+v", s)
	}
	if !placed(filepath.Join(m.home, "Applications", "Heya.app", "Contents", "MacOS", "Heya"), m.home) {
		t.Fatal("the user's Applications will do")
	}
}

// A guide left halfway (config written, no LaunchAgent) picks up with the
// agent the config names.
func TestGuideResumesWithTheConfiguredAgent(t *testing.T) {
	m := newMac(t, "Applications")
	write(t, filepath.Join(m.home, ".heya", "config.json"), `{"agent":{"kind":"codex"},"app":{"port":`+os.Getenv("FAKE_PORT")+`}}`, 0o600)
	write(t, filepath.Join(m.home, ".signed-in"), "", 0o644)
	if !Needed(m.guide.o.Where) {
		t.Fatal("no LaunchAgent yet: still needed")
	}
	m.guide.Begin(context.Background())
	select {
	case <-m.done:
	case <-time.After(10 * time.Second):
		t.Fatalf("heya never started: %+v", m.guide.Snapshot())
	}
	if s := m.guide.Snapshot(); s.Agent != Codex || !s.Have["codex"] {
		t.Fatalf("codex: %+v", s)
	}
}

func TestNeededOnlyWithAnEngine(t *testing.T) {
	root := t.TempDir()
	exe := filepath.Join(root, "Applications", "Heya.app", "Contents", "MacOS", "Heya")
	write(t, exe, "", 0o755)
	if Needed(heyacli.Where{Home: filepath.Join(root, "home"), Executable: exe}) {
		t.Fatal("a build without an engine never shows the guide")
	}
}

func TestClaudeOnboardedLeavesAMarkedFileAlone(t *testing.T) {
	home := t.TempDir()
	if err := claudeOnboarded(home); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(filepath.Join(home, ".claude.json"))
	if strings.TrimSpace(string(data)) != "{\n  \"hasCompletedOnboarding\": true\n}" {
		t.Fatalf("new file: %q", data)
	}
	marked := `{"hasCompletedOnboarding":true,"x":1}`
	write(t, filepath.Join(home, ".claude.json"), marked, 0o600)
	if err := claudeOnboarded(home); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(filepath.Join(home, ".claude.json")); string(data) != marked {
		t.Fatalf("rewritten: %s", data)
	}
	for _, text := range []string{"{not json", "null"} {
		write(t, filepath.Join(home, ".claude.json"), text, 0o600)
		if err := claudeOnboarded(home); err == nil {
			t.Fatalf("%s: an unreadable file is left as it is", text)
		}
		if data, _ := os.ReadFile(filepath.Join(home, ".claude.json")); string(data) != text {
			t.Fatalf("%s: rewritten: %s", text, data)
		}
	}
}

// left is a child the test's shell leaves behind, writing a count to a file
// every 20 ms, paying no heed to SIGTERM, its output closed.
const left = `(trap "" TERM; exec >/dev/null 2>&1; i=0; while :; do i=$((i+1)); echo $i > "$2"; sleep 0.02; done) & echo $! > "$1"`

// stoppedForGood checks that what the shell left wrote nothing once run had
// returned, and is gone soon after (only the reaping was left).
// Once heya's config names an agent, the guide keeps to it: heya runs that one
// whatever is chosen (codex-sol). A config that names another by the
// time heya starts is left alone and said so.
func TestGuideKeepsToTheAgentHeyaIsSetUpFor(t *testing.T) {
	m := newMac(t, "Applications")
	closed, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := strconv.Itoa(closed.Addr().(*net.TCPAddr).Port)
	_ = closed.Close()
	config := filepath.Join(m.home, ".heya", "config.json")
	write(t, config, `{"agent":{"kind":"claude"},"app":{"port":`+port+`}}`, 0o600)
	write(t, filepath.Join(m.home, ".signed-in"), "", 0o644)
	ctx := context.Background()
	m.guide.Begin(ctx)
	s := m.until("stops", func(s Snapshot) bool { return s.Error != "" && !s.Running })
	if s.Fixed != Claude || s.Agent != Claude || s.Step != Start || !strings.Contains(s.Error, "Heya 没有启动起来") {
		t.Fatalf("started Claude and failed: %+v", s)
	}
	m.guide.Back()
	m.guide.Choose(ctx, Codex)
	if s := m.guide.Snapshot(); s.Running || s.Agent != Claude || s.Step != Choose || s.Have["codex"] {
		t.Fatalf("Codex chosen though heya is set up for Claude: %+v", s)
	}
	// The config changed meanwhile: left as it is, and the guide keeps to it.
	write(t, config, `{"agent":{"kind":"codex"},"app":{"port":`+port+`}}`, 0o600)
	m.guide.Retry(ctx)
	s = m.until("stops again", func(s Snapshot) bool { return s.Error != "" && !s.Running })
	if s.Fixed != Codex || s.Error != "这台 Mac 上 Heya 已有的配置用的是 Codex，没有改它" {
		t.Fatalf("said the config names Codex: %+v", s)
	}
	if data, _ := os.ReadFile(config); !strings.Contains(string(data), `"codex"`) {
		t.Fatalf("config changed: %s", data)
	}
}

// What the guide runs is told the language Heya shows: heya init and
// heya setup have no settings to read it from yet.
func TestCommandsAreToldTheLanguage(t *testing.T) {
	t.Setenv("HEYA_LANG", "fr")
	t.Cleanup(func() { i18n.SetLocaleFunc(func() string { return "" }) })
	g := &Guide{home: t.TempDir()}
	for tag, want := range map[string]string{"": "zh-Hans", "zh-Hans": "zh-Hans", "en": "en", "en-US": "en"} {
		i18n.SetLocaleFunc(func() string { return tag })
		var got []string
		for _, entry := range g.env() {
			if strings.HasPrefix(entry, "HEYA_LANG=") {
				got = append(got, entry)
			}
		}
		if len(got) != 1 || got[0] != "HEYA_LANG="+want {
			t.Fatalf("%q: %q, want HEYA_LANG=%s", tag, got, want)
		}
	}
}

// Heya opened from somewhere that carries someone's Claude or Codex sign-in
// (a heya task's terminal has its owner's token) does not show the friend's
// own Claude Code or Codex as signed in: the check asks about what
// this Mac's user signed in, not what came in with Heya's environment.
func TestSignedInIsNotTakenFromHeyasEnvironment(t *testing.T) {
	m := newMac(t, "Applications")
	// Signed in by token or another config folder, as the real ones say.
	write(t, filepath.Join(m.home, ".local", "bin", "claude"), `#!/bin/sh
if [ -n "$CLAUDE_CODE_OAUTH_TOKEN$ANTHROPIC_API_KEY$ANTHROPIC_AUTH_TOKEN$CLAUDE_CONFIG_DIR$XDG_CONFIG_HOME" ]; then echo '{"loggedIn": true, "authMethod": "oauth_token"}'; exit 0; fi
echo '{"loggedIn": false, "authMethod": "none"}'; exit 1
`, 0o755)
	write(t, filepath.Join(m.home, ".local", "bin", "codex"), `#!/bin/sh
[ -n "$CODEX_HOME$OPENAI_API_KEY$OPENAI_IDENTITY_TOKEN_FILE" ]
`, 0o755)
	borrowed := map[string]string{"CLAUDE_CODE_OAUTH_TOKEN": "sk-ant-oat-x", "ANTHROPIC_API_KEY": "sk-ant-x",
		"ANTHROPIC_AUTH_TOKEN": "x", "CLAUDE_CONFIG_DIR": "/elsewhere/.claude", "XDG_CONFIG_HOME": "/elsewhere/.config",
		"CODEX_HOME": "/elsewhere/.codex", "OPENAI_API_KEY": "sk-x", "OPENAI_BASE_URL": "https://example.com",
		"OPENAI_IDENTITY_TOKEN_FILE": "/elsewhere/token"}
	for key, value := range borrowed {
		t.Setenv(key, value)
	}
	ctx := context.Background()
	for _, agent := range []Agent{Claude, Codex} {
		if m.guide.signedIn(ctx, agent) {
			t.Fatalf("%s signed in by Heya's environment, not the user", agent)
		}
	}
	// Signed in for real, it still says so.
	write(t, filepath.Join(m.home, ".local", "bin", "codex"), "#!/bin/sh\n[ \"$1 $2\" = 'login status' ]\n", 0o755)
	if !m.guide.signedIn(ctx, Codex) {
		t.Fatal("a real sign-in reads as none")
	}
	interactive := false
	for _, entry := range m.guide.env() {
		key, value, _ := strings.Cut(entry, "=")
		if _, ok := borrowed[key]; ok {
			t.Fatalf("passed on %s", key)
		}
		interactive = interactive || key == "CODEX_NON_INTERACTIVE" && value == "1"
	}
	if !interactive {
		t.Fatal("CODEX_NON_INTERACTIVE=1 dropped with the rest")
	}
}

//: a friend signed in Claude Code with `claude setup-token`, its token
// exported in ~/.zshrc. heya's sessions start Claude from that login shell and
// have it; the guide shows the card signed in and starts heya without the
// browser's sign-in, asking the shell once.
func TestGuideGoesOnWithTheLoginShellsClaudeToken(t *testing.T) {
	m := newMac(t, "Applications")
	write(t, filepath.Join(m.home, ".local", "bin", "claude"), fakeClaude, 0o755)
	m.token.Store(true)
	ctx := context.Background()
	m.guide.Begin(ctx)
	m.until("shows Claude signed in", func(s Snapshot) bool { return s.Step == Choose && s.Signed[Claude] })
	m.guide.Choose(ctx, Claude)
	select {
	case <-m.done:
	case <-time.After(10 * time.Second):
		t.Fatalf("heya never started: %+v", m.guide.Snapshot())
	}
	s := m.guide.Snapshot()
	if s.Step != Done || s.Error != "" || s.LoginURL != "" || s.AsksCode {
		t.Fatalf("done without the sign-in page: %+v", s)
	}
	if _, err := os.Stat(filepath.Join(m.home, ".signed-in")); err == nil {
		t.Fatal("claude auth login ran")
	}
	if n := m.asked.Load(); n != 1 {
		t.Fatalf("the shell asked %d times, not once", n)
	}
}

// A Claude Code signed in its own way never asks the shell; Codex never does.
func TestSignedInDirectlyDoesNotAskTheShell(t *testing.T) {
	m := newMac(t, "Applications")
	write(t, filepath.Join(m.home, ".local", "bin", "claude"), fakeClaude, 0o755)
	write(t, filepath.Join(m.home, ".signed-in"), "", 0o644)
	ctx := context.Background()
	if !m.guide.signedInHere(ctx, Claude) {
		t.Fatal("signed in reads as none")
	}
	_ = os.Remove(filepath.Join(m.home, ".signed-in"))
	write(t, filepath.Join(m.home, ".local", "bin", "codex"), "#!/bin/sh\nexit 1\n", 0o755)
	m.token.Store(true)
	if m.guide.signedInHere(ctx, Codex) {
		t.Fatal("Codex signed in by Claude's token")
	}
	if n := m.asked.Load(); n != 0 {
		t.Fatalf("the shell asked %d times", n)
	}
}

// The script itself, in a login shell whose startup file sets the token:
// Claude says oauth_token for any token, and only one its servers answer
// counts. A token in Heya's own environment is not the user's.
func TestShellTokenAsksTheLoginShell(t *testing.T) {
	m := newMac(t, "Applications")
	m.guide.o.ShellToken = nil
	bin := filepath.Join(m.root, "bin")
	write(t, filepath.Join(bin, "claude"), `#!/bin/sh
case "$1 $2" in
"auth status")
  if [ -n "$CLAUDE_CODE_OAUTH_TOKEN" ]; then echo '{'; echo '  "loggedIn": true,'; echo '  "authMethod": "oauth_token",'; echo '}'; exit 0; fi
  echo '{"loggedIn": false, "authMethod": "none"}'; exit 1 ;;
esac
if [ "$1" = -p ]; then
  echo "$CLAUDE_CODE_OAUTH_TOKEN"
  [ "$CLAUDE_CODE_OAUTH_TOKEN" = sk-ant-oat01-good ] && { echo ok; exit 0; }
  echo 'Failed to authenticate. API Error: 401 OAuth access token is invalid.'; exit 1
fi
exit 2
`, 0o755)
	rc := filepath.Join(m.root, "rc")
	shell := filepath.Join(m.root, "shell")
	// As a login shell: prints a greeting, reads the startup file, runs -c.
	write(t, shell, "#!/bin/sh\necho 'Welcome back!'\nPATH=\""+bin+":$PATH\"\n[ -f \""+rc+"\" ] && . \""+rc+"\"\nscript=$4\nshift 5\neval \"$script\"\n", 0o755)
	t.Setenv("SHELL", shell)
	ctx := context.Background()
	for _, c := range []struct {
		rc   string
		want bool
	}{
		{"export CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-good\n", true},
		{"export CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-expired\n", false},
		{"", false},
		// Not in the home folder: no prompt from wherever Heya was started.
		{"cd() { return 1; }\nexport CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-good\n", false},
	} {
		write(t, rc, c.rc, 0o644)
		if got := m.guide.shellToken(ctx); got != c.want {
			t.Fatalf("startup file %q: %v", c.rc, got)
		}
	}
	// Heya opened from a terminal that holds someone's token: not passed on.
	write(t, rc, "", 0o644)
	t.Setenv("CLAUDE_CODE_OAUTH_TOKEN", "sk-ant-oat01-good")
	if m.guide.shellToken(ctx) {
		t.Fatal("signed in by Heya's own environment")
	}
	// Nothing the token check runs shows on the page.
	if m.shown("sk-ant") {
		t.Fatal("the token reached the page")
	}
}

// Review: what the token check's shell starts from carries no ZDOTDIR
// of Heya's own (a heya task's terminal's startup files are not the user's).
func TestShellTokenEnvLeavesOutHeyasZdotdir(t *testing.T) {
	m := newMac(t, "Applications")
	t.Setenv("ZDOTDIR", "/other-task/startup")
	for _, entry := range m.guide.tokenEnv() {
		if strings.HasPrefix(entry, "ZDOTDIR=") {
			t.Fatalf("passed on %s", entry)
		}
	}
}

// Review: the card's check and a click while it runs ask once.
func TestShellTokenAskedOnceWhenChecksOverlap(t *testing.T) {
	m := newMac(t, "Applications")
	write(t, filepath.Join(m.home, ".local", "bin", "claude"), fakeClaude, 0o755)
	release := make(chan struct{})
	m.guide.o.ShellToken = func(context.Context) bool { m.asked.Add(1); <-release; return true }
	ctx := context.Background()
	got := make(chan bool, 2)
	for range 2 {
		go func() { got <- m.guide.signedInHere(ctx, Claude) }()
	}
	for m.asked.Load() == 0 {
		time.Sleep(10 * time.Millisecond)
	}
	// Time for the other to finish its own check and reach the shell too.
	time.Sleep(1500 * time.Millisecond)
	close(release)
	if !<-got || !<-got {
		t.Fatal("not signed in")
	}
	if n := m.asked.Load(); n != 1 {
		t.Fatalf("asked %d times", n)
	}
}

// Review: a slow Claude check does not hold up Codex's card.
func TestCodexCardNotHeldByClaudesCheck(t *testing.T) {
	m := newMac(t, "Applications")
	write(t, filepath.Join(m.home, ".local", "bin", "claude"), fakeClaude, 0o755)
	write(t, filepath.Join(m.home, ".local", "bin", "codex"), "#!/bin/sh\n[ \"$1 $2\" = 'login status' ]\n", 0o755)
	release := make(chan struct{})
	defer close(release)
	m.guide.o.ShellToken = func(context.Context) bool { <-release; return false }
	m.guide.Begin(context.Background())
	m.until("shows Codex signed in", func(s Snapshot) bool { return s.Signed[Codex] })
}
