package credfile

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os/exec"
	"path/filepath"
	"time"

	"heya/apps/desktop/internal/heyacli"
)

func runPrivate(verb, path string, data []byte) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	cmd, err := heyacli.WindowsCommand(ctx, "desktop-credentials", verb, filepath.Base(path))
	if err != nil {
		return nil, err
	}
	if data != nil {
		cmd.Stdin = bytes.NewReader(data)
	}
	out, err := cmd.Output()
	var status *exec.ExitError
	if errors.As(err, &status) && status.ExitCode() == 3 {
		return nil, fs.ErrNotExist
	}
	if err != nil {
		if status != nil {
			return nil, fmt.Errorf("credfile: Windows private storage %s failed (exit %d)", verb, status.ExitCode())
		}
		return nil, fmt.Errorf("credfile: Windows private storage %s failed (%T)", verb, err)
	}
	return out, nil
}

func readPrivate(path, _ string) ([]byte, error) { return runPrivate("read", path, nil) }

func writePrivate(path string, data []byte, _ string) error {
	_, err := runPrivate("write", path, data)
	return err
}

func deletePrivate(path, _ string) error {
	_, err := runPrivate("delete", path, nil)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return err
}
