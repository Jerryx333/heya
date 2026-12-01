package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// The Outputs page on another Mac than heya's:
// a Heya reaching heya through a tunnel gets heya's paths, which are not on
// this disk. Such a file is fetched from heya into Heya's cache first, a
// folder as a zip unpacked there, and previewed, opened or shown from it.

// outputHere is whether the output is on this disk as heya listed it: a
// folder as a folder, a file as a file of its size.
func outputHere(output heyaapi.Output) bool {
	info, err := os.Stat(output.Path)
	if err != nil {
		return false
	}
	if output.Folder {
		return info.IsDir()
	}
	return info.Mode().IsRegular() && (output.Size == nil || info.Size() == *output.Size)
}

func (o *outputsView) isHere(output heyaapi.Output) bool {
	if o.here != nil {
		return o.here(output)
	}
	return outputHere(output)
}

func (o *outputsView) cacheRoot() (string, error) {
	if o.cache != "" {
		return o.cache, nil
	}
	dir, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "Heya", "outputs"), nil
}

// outputCopyName is the name the copy takes: the output's, unless that
// could step out of its folder.
func outputCopyName(output heyaapi.Output) string {
	name := filepath.Base(output.Name)
	if name == "" || name == "." || name == ".." || name == "/" {
		return "output"
	}
	return name
}

// withOutput runs do on the output: on heya's own path when it is here,
// else on a copy fetched from heya, saying so while it comes.
func (a *App) withOutput(output heyaapi.Output, do func(path string) error) {
	if a.outputs.isHere(output) {
		a.outputAction(func() error { return do(output.Path) })
		return
	}
	if a.outputs.fetching != "" {
		return
	}
	a.outputs.fetching, a.outputsErr = output.Name, ""
	ctx := a.context()
	a.run(func() {
		path, err := a.fetchOutput(ctx, output)
		a.uiUpdate(func() {
			a.outputs.fetching = ""
			if err != nil {
				a.outputsErr = deferredText("outputsGetFailed", map[string]any{"detail": err.Error()})
				return
			}
			a.outputAction(func() error { return do(path) })
		})
	})
}

// fetchOutput is the cached copy of the output, fetched again unless a file
// already there has its size and time; a folder comes afresh each time.
func (a *App) fetchOutput(ctx context.Context, output heyaapi.Output) (string, error) {
	root, err := a.outputs.cacheRoot()
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(output.Path))
	dir := filepath.Join(root, hex.EncodeToString(sum[:8]))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	dst := filepath.Join(dir, outputCopyName(output))
	if !output.Folder && output.Size != nil && output.ModifiedAt != nil {
		if info, err := os.Stat(dst); err == nil && info.Mode().IsRegular() && info.Size() == *output.Size && info.ModTime().UnixMilli() == *output.ModifiedAt {
			return dst, nil
		}
	}
	tmp, err := os.CreateTemp(dir, ".fetch-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp.Name())
	fetch := a.outputs.fetch
	if fetch == nil {
		fetch = a.state.FetchOutput
	}
	err = fetch(ctx, output.Path, tmp)
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return "", err
	}
	if output.Folder {
		// The zip holds the folder under heya's name for it.
		out := filepath.Join(dir, ".unzip")
		_ = os.RemoveAll(out)
		if msg, err := exec.CommandContext(ctx, "/usr/bin/ditto", "-x", "-k", tmp.Name(), out).CombinedOutput(); err != nil {
			_ = os.RemoveAll(out)
			return "", fmt.Errorf("unzip: %v %s", err, msg)
		}
		defer os.RemoveAll(out)
		entries, err := os.ReadDir(out)
		if err != nil || len(entries) != 1 || !entries[0].IsDir() {
			return "", fmt.Errorf("unzip: not one folder")
		}
		_ = os.RemoveAll(dst)
		return dst, os.Rename(filepath.Join(out, entries[0].Name()), dst)
	}
	if err := os.Rename(tmp.Name(), dst); err != nil {
		return "", err
	}
	if output.ModifiedAt != nil {
		at := time.UnixMilli(*output.ModifiedAt)
		_ = os.Chtimes(dst, at, at)
	}
	return dst, nil
}

// outputFetch is what the tests put in place of heya.
type outputFetch func(ctx context.Context, path string, w io.Writer) error
