package firstrun

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"text/scanner"
	"time"

	"heya/apps/desktop/locales"
)

type agySignInState int

const (
	agyUnknown agySignInState = iota
	agySignedOut
	agySignedIn
)

const agyAuthRequired = "Authentication required"

type agyStderr struct {
	tail      string
	signedOut bool
	cancel    context.CancelFunc
}

func (s *agyStderr) Write(p []byte) (int, error) {
	if !s.signedOut {
		text := s.tail + string(p)
		if strings.Contains(text, agyAuthRequired) {
			s.signedOut = true
			s.cancel()
		}
		s.tail = text[max(0, len(text)-len(agyAuthRequired)+1):]
	}
	return len(p), nil
}

func (g *Guide) agySignIn(ctx context.Context, bin string) agySignInState {
	dir, err := os.MkdirTemp("", "heya-agy-probe-")
	if err != nil {
		return agyUnknown
	}
	defer os.RemoveAll(dir)
	// /var and /tmp are symlinks on macOS; use the real path so the fake open
	// on PATH and the probe's working directory name the same folder.
	if real, err := filepath.EvalSymlinks(dir); err == nil {
		dir = real
	}
	if err := os.WriteFile(filepath.Join(dir, "open"), []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
		return agyUnknown
	}
	probe, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := g.command(bin, "-p", "/usage", "--output-format", "json")
	cmd.Dir = dir
	cmd.Env = append(cmd.Env, "BROWSER=/usr/bin/true", "PATH="+dir+string(os.PathListSeparator)+g.path())
	var out bytes.Buffer
	stderr := agyStderr{cancel: cancel}
	cmd.Stdout, cmd.Stderr = &out, &stderr
	err = g.exec(probe, cmd)
	if stderr.signedOut {
		return agySignedOut
	}
	var response struct {
		Command struct {
			Name string `json:"name"`
		} `json:"command"`
	}
	if err == nil && json.Unmarshal(out.Bytes(), &response) == nil && response.Command.Name == "usage" {
		return agySignedIn
	}
	return agyUnknown
}

func agyOnboarded(home string) bool {
	data, err := os.ReadFile(filepath.Join(home, ".gemini", "antigravity-cli", "jetski_state.pbtxt"))
	if err != nil {
		return false
	}
	var tokens scanner.Scanner
	tokens.Init(bytes.NewReader(data))
	tokens.Mode = scanner.ScanIdents | scanner.ScanStrings | scanner.ScanRawStrings | scanner.ScanComments | scanner.SkipComments
	tokens.Error = func(*scanner.Scanner, string) {}
	depth, onboarding := 0, 0
	completed := false
	var previous string
	for token := tokens.Scan(); token != scanner.EOF; token = tokens.Scan() {
		switch token {
		case '#':
			for tokens.Peek() != '\n' && tokens.Peek() != scanner.EOF {
				tokens.Next()
			}
			continue
		case ':':
			continue
		case '{', '<':
			depth++
			if previous == "post_onboarding" {
				onboarding, completed = depth, false
			}
		case '}', '>':
			if depth == onboarding {
				if completed {
					return true
				}
				onboarding = 0
			}
			depth--
		case scanner.Ident:
			if depth == onboarding && onboarding > 0 && tokens.TokenText() == "completed_steps" {
				completed = true
			}
		}
		previous = tokens.TokenText()
	}
	return false
}

// AgyLoginDir keeps interactive login outside the user's projects.
func AgyLoginDir(home string) (string, error) {
	dir := filepath.Join(home, "Library", "Caches", "ai.heya.mac", "agy-login")
	return dir, os.MkdirAll(dir, 0700)
}

// OpenAgyLogin resolves the installed CLI with the same PATH as the guide.
func (g *Guide) OpenAgyLogin(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	bin := g.find(AgyCLI)
	if bin == "" || g.o.OpenAgy == nil {
		return locales.NewError("aiConnectTerminalFailed")
	}
	dir, err := AgyLoginDir(g.home)
	if err != nil || g.o.OpenAgy(bin, dir) != nil {
		return locales.NewError("aiConnectTerminalFailed")
	}
	return nil
}

func (g *Guide) loginAgy(ctx context.Context) error {
	if err := g.OpenAgyLogin(ctx); err != nil {
		return err
	}
	login, cancel := context.WithTimeout(ctx, 15*time.Minute)
	defer cancel()
	tick := time.NewTicker(g.o.Poll)
	defer tick.Stop()
	for {
		select {
		case <-login.Done():
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return locales.NewError("firstrunLoginTimeout")
		case <-tick.C:
			if g.signedInHere(login, Agy) {
				return nil
			}
		}
	}
}
