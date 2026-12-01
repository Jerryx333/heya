//go:build js

package english

import (
	"context"
	"syscall/js"
)

// In the website demo  the audio comes from the page (web-demo,
// made with the same voice) and plays in an <audio>; file is a blob URL.
func newVoice(get func(ctx context.Context, path string) ([]byte, error)) *voice {
	return &voice{get: get, files: map[string]string{}, play: playURL}
}

func (v *voice) file(ctx context.Context, text, rate string) (string, error) {
	path := audioPath(text, rate)
	v.mu.Lock()
	if f, ok := v.files[path]; ok {
		v.mu.Unlock()
		return f, nil
	}
	v.mu.Unlock()
	data, err := v.get(ctx, path)
	if err != nil {
		return "", err
	}
	bytes := js.Global().Get("Uint8Array").New(len(data))
	js.CopyBytesToJS(bytes, data)
	blob := js.Global().Get("Blob").New([]any{bytes}, map[string]any{"type": "audio/mp4"})
	url := js.Global().Get("URL").Call("createObjectURL", blob).String()
	v.mu.Lock()
	v.files[path] = url
	v.mu.Unlock()
	return url, nil
}

// playURL plays it once and returns when it ends, fails or ctx is done.
func playURL(ctx context.Context, url string) error {
	audio := js.Global().Get("Audio").New(url)
	done := make(chan error, 1)
	ended := js.FuncOf(func(js.Value, []js.Value) any { done <- nil; return nil })
	failed := js.FuncOf(func(js.Value, []js.Value) any { done <- context.Canceled; return nil })
	defer ended.Release()
	defer failed.Release()
	audio.Call("addEventListener", "ended", ended)
	audio.Call("addEventListener", "error", failed)
	audio.Call("play").Call("catch", failed)
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		audio.Call("pause")
		return ctx.Err()
	}
}
