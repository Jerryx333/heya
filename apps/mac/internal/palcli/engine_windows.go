package palcli

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"

	"pal/apps/mac/internal/wininstall"
)

func (w Where) locate() (Engine, error) {
	getenv := w.Getenv
	if getenv == nil {
		getenv = os.Getenv
	}
	local := getenv("LOCALAPPDATA")
	if !filepath.IsAbs(local) {
		return Engine{}, wininstall.ErrLocalAppData()
	}
	found, err := wininstall.Locate(filepath.Join(local, "Heya"), wininstall.CheckPath)
	if err != nil {
		return Engine{}, err
	}
	return Engine{Node: found.Node, Repo: filepath.Dir(filepath.Dir(found.Bootstrap)), Entry: found.Bootstrap, PalHome: found.PalHome, Bundled: true}, nil
}

func configureCommand(cmd *exec.Cmd, engine Engine) {
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x08000000}
	cmd.Env = make([]string, 0, len(os.Environ())+1)
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		key = strings.ToUpper(key)
		if strings.HasPrefix(key, "NODE_") || key == "PAL_HOME" || key == "PAL_AGENT_TOKEN" {
			continue
		}
		cmd.Env = append(cmd.Env, entry)
	}
	cmd.Env = append(cmd.Env, "PAL_HOME="+engine.PalHome)
}

// WindowsCommand runs the installed bootstrap using the same state directory as Host.
func WindowsCommand(ctx context.Context, args ...string) (*exec.Cmd, error) {
	engine, err := (Where{}).locate()
	if err != nil {
		return nil, err
	}
	cmd := exec.CommandContext(ctx, engine.Node, append([]string{engine.CLI()}, args...)...)
	configureCommand(cmd, engine)
	cmd.Dir = filepath.Dir(engine.PalHome)
	return cmd, nil
}

func WindowsInstallService(ctx context.Context) error {
	engine, err := (Where{}).locate()
	if err != nil {
		return err
	}
	host := filepath.Join(filepath.Dir(engine.PalHome), "HeyaHost.exe")
	if err := wininstall.CheckPath(host, false); err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, host, "install-service")
	configureCommand(cmd, engine)
	return cmd.Run()
}
