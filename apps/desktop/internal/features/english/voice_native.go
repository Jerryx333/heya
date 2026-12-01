//go:build !js

package english

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

func newVoice(get func(ctx context.Context, path string) ([]byte, error)) *voice {
	return &voice{get: get, files: map[string]string{}, play: func(ctx context.Context, file string) error {
		return exec.CommandContext(ctx, "/usr/bin/afplay", file).Run()
	}}
}

func (v *voice) file(ctx context.Context, text, rate string) (string, error) {
	path := audioPath(text, rate)
	v.mu.Lock()
	key := v.selected + "\n" + path
	if f, ok := v.files[key]; ok {
		v.mu.Unlock()
		return f, nil
	}
	if v.dir == "" {
		dir, err := os.MkdirTemp("", "heya-english-")
		if err != nil {
			v.mu.Unlock()
			return "", err
		}
		v.dir = dir
	}
	name := filepath.Join(v.dir, time.Now().Format("150405.000000000")+".m4a")
	v.mu.Unlock()
	data, err := v.get(ctx, path)
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(name, data, 0o600); err != nil {
		return "", err
	}
	v.mu.Lock()
	if key == v.selected+"\n"+path {
		v.files[key] = name
	}
	v.mu.Unlock()
	return name, nil
}
