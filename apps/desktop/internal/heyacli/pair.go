// Package heyacli runs the local pairing command without exposing its output.
package heyacli

import (
	"bufio"
	"bytes"
	"context"
	"io"
	"os"
	"os/exec"
	"heya/apps/desktop/locales"
	"runtime"
	"strings"
	"sync"
	"time"
)

type PairProcess interface {
	PairingString() string
	Wait() error
}

type process struct {
	raw   string
	done  chan struct{}
	err   error
	input io.WriteCloser
}

func (p *process) String() string        { return "PairProcess(<redacted>)" }
func (p *process) GoString() string      { return p.String() }
func (p *process) PairingString() string { return p.raw }
func (p *process) Wait() error           { <-p.done; return p.err }

// RunPairCLI returns after the first pairing string, while the command keeps
// running until heya confirms the device. Only Wait reports command failure.
func RunPairCLI(ctx context.Context, fingerprint string) (PairProcess, error) {
	return runPair(ctx, fingerprint, 15*time.Second, runtime.GOOS == "windows")
}

// lastLine retains bounded stderr, never stdout. A line containing a pairing
// string is discarded in its entirety, even when it exceeds the buffer limit.
type lastLine struct {
	mu      sync.Mutex
	current []byte
	last    string
	secret  bool
}

func (w *lastLine) Write(b []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for _, c := range b {
		if c == '\n' {
			w.last = ""
			if !w.secret {
				w.last = strings.ToValidUTF8(strings.TrimSpace(string(w.current)), "")
			}
			w.current, w.secret = w.current[:0], false
		} else {
			w.current = append(w.current, c)
			if bytes.Contains(w.current, []byte("heyaapp:")) {
				w.secret = true
			}
			if len(w.current) > 2048 {
				w.current = append(w.current[:0], w.current[len(w.current)-2048:]...)
			}
		}
	}
	return len(b), nil
}
func (w *lastLine) summary() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.secret {
		return ""
	}
	if len(w.current) > 0 {
		return strings.ToValidUTF8(strings.TrimSpace(string(w.current)), "")
	}
	return w.last
}

func run(ctx context.Context, fingerprint string, timeout time.Duration) (PairProcess, error) {
	return runPair(ctx, fingerprint, timeout, false)
}

// ConfirmPairing ends the Windows pairing handshake after the desktop has saved
// its credentials. An EOF without approval removes the pending local record.
func (p *process) ConfirmPairing(saved bool) error {
	if p.input == nil {
		return nil
	}
	var err error
	if saved {
		_, err = io.WriteString(p.input, "y\n")
	}
	closeErr := p.input.Close()
	if err != nil {
		return err
	}
	return closeErr
}

func runPair(ctx context.Context, fingerprint string, timeout time.Duration, afterSave bool) (PairProcess, error) {
	engine, err := (Where{}).locate()
	if err != nil {
		return nil, locales.NewError("cloudCLILaunchFailed")
	}
	child, cancel := context.WithCancel(ctx)
	args := []string{engine.CLI(), "app", "pair", "--local", "--confirm-fingerprint", fingerprint}
	if afterSave {
		args = append(args, "--confirm-after-save")
	}
	cmd := exec.CommandContext(child, engine.Node, args...)
	var input io.WriteCloser
	if afterSave {
		input, err = cmd.StdinPipe()
		if err != nil {
			cancel()
			return nil, err
		}
		cmd.Cancel = func() error {
			if err := input.Close(); err != nil {
				return os.ErrProcessDone
			}
			return nil
		}
	}
	configureCommand(cmd, engine)
	cmd.WaitDelay = 3 * time.Second
	stderr := &lastLine{}
	cmd.Stderr = stderr
	stdout, output := io.Pipe()
	cmd.Stdout = output
	if err := cmd.Start(); err != nil {
		cancel()
		if input != nil {
			_ = input.Close()
		}
		_ = stdout.Close()
		_ = output.Close()
		return nil, locales.NewError("cloudCLILaunchFailed")
	}
	p := &process{done: make(chan struct{}), input: input}
	found := make(chan string, 1)
	readDone := make(chan struct{})
	go func() {
		defer close(readDone)
		defer stdout.Close()
		scanner := bufio.NewScanner(stdout)
		scanner.Buffer(make([]byte, 4096), 1024*1024)
		for scanner.Scan() {
			if strings.HasPrefix(scanner.Text(), "heyaapp:1:") {
				found <- scanner.Text()
				break
			}
		}
		// Drain even after a too-long informational line. No output is logged.
		_, _ = io.Copy(io.Discard, stdout)
	}()
	go func() {
		err := cmd.Wait()
		_ = output.Close()
		<-readDone
		if err != nil {
			p.err = locales.NewError("pairCLIExited", cmd.ProcessState.String())
			if line := stderr.summary(); line != "" {
				p.err = locales.NewError("pairCLIExitDetail", p.err, line)
			}
		}
		cancel()
		close(p.done)
	}()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case raw := <-found:
		p.raw = raw
		return p, nil
	case <-p.done:
		select {
		case raw := <-found:
			p.raw = raw
			return p, nil
		default:
		}
		if p.err != nil {
			return nil, p.err
		}
		return nil, locales.NewError("pairCLIConnectionMissing")
	case <-timer.C:
		cancel()
		<-p.done
		return nil, locales.NewError("pairCLITimeout")
	case <-ctx.Done():
		cancel()
		<-p.done
		return nil, locales.NewError("stateConnectionCanceled")
	}
}
