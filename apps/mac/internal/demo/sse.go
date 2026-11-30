//go:build js && wasm

package demo

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
)

type frame struct {
	name string
	id   int64 // persistent events only
	data []byte
}

// events is GET /api/events: hello, then the frames every change makes,
// until the request's context ends.
func (s *Server) events(r *http.Request) *http.Response {
	pr, pw := io.Pipe()
	ch := make(chan frame, 64)
	s.mu.Lock()
	s.streams[ch] = struct{}{}
	first := append([]frame{{name: "hello", data: mustJSON(map[string]any{"watermark": s.w.lastEvent()})}}, s.w.frames()...)
	s.mu.Unlock()
	go func() {
		defer func() {
			s.mu.Lock()
			delete(s.streams, ch)
			s.mu.Unlock()
			_ = pw.Close()
		}()
		for _, f := range first {
			if writeFrame(pw, f) != nil {
				return
			}
		}
		for {
			select {
			case <-r.Context().Done():
				return
			case f, ok := <-ch:
				if !ok || writeFrame(pw, f) != nil {
					return
				}
			}
		}
	}()
	return &http.Response{StatusCode: 200, Status: "200 OK", Proto: "HTTP/1.1", ProtoMajor: 1, ProtoMinor: 1,
		Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: pr, Request: r, ContentLength: -1}
}

func writeFrame(w io.Writer, f frame) error {
	var err error
	if f.id > 0 {
		_, err = fmt.Fprintf(w, "id: %d\nevent: event\ndata: %s\n\n", f.id, f.data)
	} else {
		_, err = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", f.name, f.data)
	}
	return err
}

// changedLocked pushes the world's live frames, and the events it made, to
// every stream; a stream too slow to keep up is dropped, and the App opens a
// new one and reads everything afresh.
func (s *Server) changedLocked() {
	s.w.version++
	out := append(s.w.takeEvents(), s.w.frames()...)
	for ch := range s.streams {
	send:
		for _, f := range out {
			select {
			case ch <- f:
			default:
				delete(s.streams, ch)
				close(ch)
				break send // closed: the next stream
			}
		}
	}
}

func mustJSON(v any) []byte {
	data, _ := json.Marshal(v)
	return data
}
