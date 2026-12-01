package firstrun

// A free source (docs/proposals/free-sources.md): for a friend with no AI
// of their own. They install 商汤小浣熊 and sign in there with their own
// account; heya's bridge then gives Claude Code its free model (src/free). The
// guide only looks whether the app is there and signed in, never sends the
// sign-in anywhere; `heya free probe` then has Claude Code really change a file,
// which is when the guide is done.

import (
	"context"
	"encoding/json"
	"os"
	"heya/apps/desktop/locales"
	"path/filepath"
	"strings"
	"time"
)

// FreeSource is what the page names and opens. Its ID is heya's (src/free/sources.ts).
type FreeSource struct {
	ID, Label, App, Download, auth string
}

var Xhz = FreeSource{ID: "xhz", Label: "小浣熊", // l10n:content 品牌名和安装位置不翻译
	App: "/Applications/商汤小浣熊.app", Download: "https://xiaohuanxiong.com", // l10n:content 安装位置
	auth: filepath.Join("Library", "Application Support", "office-raccoon", "agent", "config", "auth.json")}

// freeApp: the app is installed (Options.FreeApp stands for it in tests).
func (g *Guide) freeApp() bool {
	if g.o.FreeApp != "" {
		return exists(g.o.FreeApp)
	}
	return exists(Xhz.App)
}

// freeSigned: the app keeps a sign-in (a token, which is not read further: the
// probe says whether it works). Signed out, it empties or drops it.
func freeSigned(home string) bool {
	info, err := os.Lstat(filepath.Join(home, Xhz.auth))
	if err != nil || !info.Mode().IsRegular() || info.Size() > 64*1024 {
		return false
	}
	data, err := os.ReadFile(filepath.Join(home, Xhz.auth))
	if err != nil {
		return false
	}
	var auth struct {
		Token string `json:"access_token"`
	}
	return json.Unmarshal(data, &auth) == nil && strings.TrimSpace(auth.Token) != ""
}

// ChooseFree sets Claude Code up on the free source and runs the rest: install,
// wait for the sign-in in 小浣熊, start heya, try a real task.
func (g *Guide) ChooseFree(ctx context.Context) { g.choose(ctx, Claude, nil, true) }

// waitFree waits until 小浣熊 is installed and signed in, the page showing which
// is missing; Back (ctx) stops it.
func (g *Guide) waitFree(ctx context.Context) error {
	for {
		app, signed := g.freeApp(), freeSigned(g.home)
		g.update(func(s *Snapshot) { s.FreeApp, s.FreeSigned = app, signed })
		if app && signed {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(g.o.Poll):
		}
	}
}

// tryFree runs `heya free probe` and reads its one line of JSON: the bridge's
// own words when the source said no (signed out, limited), never a paid model.
func (g *Guide) tryFree(ctx context.Context) error {
	engine, ok := g.o.Where.Bundled()
	if !ok {
		return locales.NewError("firstrunPackageIncomplete")
	}
	g.update(func(s *Snapshot) { s.Trying, s.Line = true, "" })
	defer g.update(func(s *Snapshot) { s.Trying = false })
	last := ""
	cmd := g.command(engine.Node, engine.CLI(), "free", "probe")
	_ = g.run(ctx, cmd, func(line string) {
		if strings.HasPrefix(line, "{") {
			last = line
		}
	})
	if ctx.Err() != nil {
		return ctx.Err()
	}
	var result struct {
		OK  bool   `json:"ok"`
		Why string `json:"why"`
	}
	if json.Unmarshal([]byte(last), &result) != nil {
		return locales.NewError("firstrunFreeTryNotRun", orNone(g.why()))
	}
	if !result.OK {
		return locales.NewError("firstrunFreeTryFailed", result.Why)
	}
	return nil
}

// configFree: heya's config runs its agent on a free source (its account's free).
func configFree(home string) bool {
	config := readConfig(home)
	return config.Agent != nil && config.Agent.Account != "" && config.Accounts[config.Agent.Account].Free != ""
}
