package firstrun

// The user's own PATH: Claude Code or Codex they installed
// themselves (nvm, npm's global folder, volta, bun…) is where their terminal
// finds it, not in the folders the official installers use. heya starts the
// agent from a login shell (src/agent/hc.ts), so what that shell finds heya runs;
// the guide looks there too before installing another, and gives commands that
// PATH after its own (an npm-installed agent is a node script: its node is there).

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// loginTimeout: a shell whose startup takes longer (nvm can be slow) is not waited for.
const loginTimeout = 10 * time.Second

// pathMark starts the line shellSay reads.
const pathMark = "HEYA_PATH="

// shellPath asks the user's login shell for its PATH, "" when it cannot say.
func (g *Guide) shellPath(ctx context.Context) string {
	return g.shellSay(ctx, `printf '\n`+pathMark+`%s\n' "$PATH" >&3`)
}

// shellVersion asks the login shell, which is what starts the agent
// (src/agent/hc.ts), for the tool it finds and that tool's version (x.y.z);
// "" for a version it cannot say. An agent the user installed long ago is
// found there too, and may be too old for the models asked of it: Codex
// 0.149.1 signed in to ChatGPT was refused gpt-6.1-sol, 0.160.0 (the floor) and 0.166.0 were not.
func (g *Guide) shellVersion(ctx context.Context, tool Tool) (version, path string) {
	// As heya starts it: the program on PATH, not a function or alias of its name
	// (codex 评审). The name is quoted into the -c line instead of passed as a
	// positional parameter, which a zsh startup file's `set --` would clear.
	// whence is zsh's, type -P bash's.
	name := shellQuote(tool.Name)
	said := g.shellSay(ctx, `printf '\n`+pathMark+`%s\t%s\n' "$(whence -p `+name+` 2>/dev/null || type -P `+name+` 2>/dev/null || command -v `+name+`)" "$(command `+name+` --version 2>/dev/null </dev/null | head -n 1)" >&3`)
	path, words, _ := strings.Cut(said, "\t")
	return versionIn.FindString(words), path
}

// shellQuote is one word for the login shell's -c line: single-quoted, a quote
// inside written as '\”. The tool names here are a fixed list, but the line is
// still quoted so a name can never be read as shell syntax.
func shellQuote(word string) string {
	return "'" + strings.ReplaceAll(word, "'", `'\''`) + "'"
}

var versionIn = regexp.MustCompile(`\d+\.\d+\.\d+`)

// shellSay runs a script in the user's login shell and gives what it printed
// after pathMark, "" when it cannot say. It prints on fd 3 between marks: what
// the startup files print (on stdout, or a terminal's escapes that reach fd 3
// as well) is not read as it.
func (g *Guide) shellSay(ctx context.Context, script string) string {
	return g.shellAsk(ctx, script, append(os.Environ(), "HOME="+g.home), loginTimeout)
}

// Shell discovery is optional. An unavailable probe contributes no result.
func (g *Guide) shellAsk(ctx context.Context, script string, env []string, timeout time.Duration) string {
	result, _ := runLoginShell(ctx, script, env, timeout)
	return result
}

// loginDirs are the folders of the user's PATH that heya's own leaves out, asked once.
func (g *Guide) loginDirs() []string {
	g.loginOnce.Do(func() {
		ask := g.o.LoginPath
		if ask == nil {
			ask = g.shellPath
		}
		own := map[string]bool{}
		for _, dir := range filepath.SplitList(g.o.Path) {
			own[dir] = true
		}
		for _, dir := range filepath.SplitList(ask(context.Background())) {
			if filepath.IsAbs(dir) && !own[dir] {
				own[dir] = true
				g.userDirs = append(g.userDirs, dir)
			}
		}
	})
	return g.userDirs
}

// path is PATH for every command: heya's own, then the user's.
func (g *Guide) path() string {
	return strings.Join(append(filepath.SplitList(g.o.Path), g.loginDirs()...), string(filepath.ListSeparator))
}
