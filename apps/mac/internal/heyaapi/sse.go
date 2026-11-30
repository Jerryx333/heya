package heyaapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// SSEFrame is one dispatched server-sent event block.
type SSEFrame struct {
	// ID is the block's id field; HasID says whether it had one. Persistent
	// conversation events carry one, the live snapshots do not.
	ID    string
	HasID bool
	// Event is the event field, "message" when the block had none.
	Event string
	// Data is the data lines joined with "\n".
	Data string
}

// SSEItem is a frame or a comment line. Comment is set for a ':' line; the
// server sends ": ping" every 25 seconds.
type SSEItem struct {
	Frame   *SSEFrame
	Comment string
}

// Parser reads text/event-stream bytes a chunk at a time. It follows the
// WHATWG rules the contract relies on: lines end in LF, CRLF or CR, a blank
// line dispatches, ':' starts a comment, one space after a field's colon is
// dropped, unknown fields are ignored, and a block without data is not
// dispatched.
type Parser struct {
	line    []byte
	lastCR  bool
	atStart bool
	event   string
	data    []byte
	sawData bool
	id      string
	hasID   bool
}

// NewParser returns a parser at the start of a stream.
func NewParser() *Parser { return &Parser{atStart: true} }

// Feed adds bytes and returns the items they completed.
func (p *Parser) Feed(chunk []byte) []SSEItem {
	var items []SSEItem
	for _, b := range chunk {
		switch b {
		case '\n':
			// The LF of a CRLF whose CR already ended the line.
			if p.lastCR {
				p.lastCR = false
				continue
			}
			p.endLine(&items)
		case '\r':
			p.endLine(&items)
			p.lastCR = true
		default:
			p.lastCR = false
			p.line = append(p.line, b)
		}
	}
	return items
}

func (p *Parser) endLine(items *[]SSEItem) {
	text := string(p.line)
	p.line = p.line[:0]
	if p.atStart {
		p.atStart = false
		text = strings.TrimPrefix(text, "\uFEFF")
	}
	if text == "" {
		if frame := p.dispatch(); frame != nil {
			*items = append(*items, SSEItem{Frame: frame})
		}
		return
	}
	if strings.HasPrefix(text, ":") {
		comment := strings.TrimPrefix(text, ":")
		comment = strings.TrimPrefix(comment, " ")
		*items = append(*items, SSEItem{Comment: comment})
		return
	}
	field, value, found := strings.Cut(text, ":")
	if found {
		value = strings.TrimPrefix(value, " ")
	}
	switch field {
	case "event":
		p.event = value
	case "data":
		p.data = append(p.data, value...)
		p.data = append(p.data, '\n')
		p.sawData = true
	case "id":
		if !strings.ContainsRune(value, 0) {
			p.id = value
			p.hasID = true
		}
	}
}

func (p *Parser) dispatch() *SSEFrame {
	defer p.reset()
	if !p.sawData {
		return nil
	}
	data := strings.TrimSuffix(string(p.data), "\n")
	event := p.event
	if event == "" {
		event = "message"
	}
	id, hasID := p.id, p.hasID && p.id != ""
	return &SSEFrame{ID: id, HasID: hasID, Event: event, Data: data}
}

func (p *Parser) reset() {
	p.event = ""
	p.data = p.data[:0]
	p.sawData = false
	p.id = ""
	p.hasID = false
}

// StreamEvent is one persistent conversation event, with the SSE id it came
// under.
type StreamEvent struct {
	ID    int64
	Event Event
}

// StreamFrame is one live frame, which has no id and is not stored: hello,
// progress, pending, session, tasks, or one this client does not know.
type StreamFrame struct {
	Name string
	Data json.RawMessage
}

// EventHandlers receive the stream. Event runs for persistent events, Frame
// for live snapshots, and Reset when the server says the cursor expired: the
// caller must drop its cache and fetch history again.
type EventHandlers struct {
	// Connection reports stream availability, including internal reconnects.
	Connection func(bool)
	Event      func(StreamEvent)
	Frame      func(StreamFrame)
	Reset      func()
}

// steadyAfter is how long a stream must have been open for its end to count as
// a fresh start rather than another failure in a row. A server that accepts
// and immediately drops still backs off 1, 2, 4, 8 seconds.
const steadyAfter = 5 * time.Second

// Events keeps GET /api/events open until ctx ends, reconnecting with the
// contract's 1, 2, 4, 8, 16, 30 second backoff and Last-Event-ID. A revoked or
// invalid device stops it with the server's *Error. Everything runs on the
// calling goroutine, so cancelling ctx ends it without leaving one behind.
func (c *Client) Events(ctx context.Context, handlers EventHandlers) error {
	return c.events(ctx, handlers, runtime.GOOS == "windows")
}

func (c *Client) events(ctx context.Context, handlers EventHandlers, resumeFromHello bool) error {
	var lastID int64
	var hasLast bool
	attempt := 0
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		connected, live, wait, err := c.streamOnce(ctx, handlers, &lastID, &hasLast, resumeFromHello)
		if handlers.Connection != nil {
			handlers.Connection(false)
		}
		if err != nil {
			if fatalStreamError(err) {
				return err
			}
			if ctx.Err() != nil {
				return ctx.Err()
			}
		}
		if connected && live >= steadyAfter {
			attempt = 0
		}
		if wait <= 0 {
			wait = streamBackoff(attempt)
		}
		attempt++
		if err := c.sleep(ctx, wait); err != nil {
			return err
		}
	}
}

// fatalStreamError is an answer that retrying cannot fix: the endpoint is not
// there, the request is invalid, or the owner revoked the device / did not
// confirm it. A 403 without heya's error body (an entry proxy) is retried.
func fatalStreamError(err error) bool {
	var failure *Error
	if !errors.As(err, &failure) {
		return false
	}
	switch failure.Status {
	case http.StatusBadRequest, http.StatusNotFound, http.StatusGone, http.StatusUpgradeRequired:
		return true
	case http.StatusForbidden:
		// account-removed / account-offline: heya stopped without its Heya account.
		return failure.Code == "revoked" || failure.Code == "pending" || strings.HasPrefix(failure.Code, "account-")
	}
	return false
}

// streamBackoff is 1, 2, 4, 8, 16 and then 30 seconds.
func streamBackoff(attempt int) time.Duration {
	if attempt > 5 {
		attempt = 5
	}
	wait := time.Second << attempt
	if wait > 30*time.Second {
		wait = 30 * time.Second
	}
	return wait
}

func (c *Client) streamOnce(ctx context.Context, handlers EventHandlers, lastID *int64, hasLast *bool, resumeFromHello bool) (bool, time.Duration, time.Duration, error) {
	if err := c.CheckAPIVersion(ctx); err != nil {
		return false, 0, 0, err
	}
	request, err := c.newRequest(ctx, c.Signer, http.MethodGet, "/api/events", nil, "text/event-stream")
	if err != nil {
		return false, 0, 0, err
	}
	// Marks this stream as the desktop's, so heya still sends phone notifications.
	request.Header.Set("X-Heya-Client", "mac")
	request.Header.Set("X-Heya-Circle-Version", "2")
	if *hasLast {
		request.Header.Set("Last-Event-ID", strconv.FormatInt(*lastID, 10))
	}
	started := time.Now()
	response, err := c.StreamHTTP.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			return false, 0, 0, ctx.Err()
		}
		c.logAttempt(http.MethodGet, "/api/events", 0, started, &TransportError{Err: err})
		return false, 0, 0, &TransportError{Err: err}
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		c.logAttempt(http.MethodGet, "/api/events", response.StatusCode, started, nil)
		data, _ := io.ReadAll(io.LimitReader(response.Body, 4096))
		failure := responseError(response.StatusCode, data, response.Header)
		var wait time.Duration
		if failure.Code == "starting" {
			wait = failure.RetryAfter
			if wait <= 0 {
				wait = time.Second
			}
			if limit := c.maxRetryWait(); wait > limit {
				wait = limit
			}
		}
		return false, 0, wait, failure
	}
	if handlers.Connection != nil {
		handlers.Connection(true)
	}
	parser := NewParser()
	buffer := make([]byte, 32*1024)
	var hello struct{ Watermark *int64 }
	for {
		n, readErr := response.Body.Read(buffer)
		if n > 0 {
			for _, item := range parser.Feed(buffer[:n]) {
				if item.Frame == nil {
					continue
				}
				frame := item.Frame
				if resumeFromHello && !frame.HasID && frame.Event == "hello" {
					if json.Unmarshal([]byte(frame.Data), &hello) != nil {
						hello.Watermark = nil
					}
				}
				handleFrame(frame, handlers, lastID, hasLast)
				// An idle stream may drop before its first persistent event.
				// After a reset, the server's cursor starts at this watermark too.
				if !*hasLast && hello.Watermark != nil && *hello.Watermark >= 0 {
					*lastID, *hasLast = *hello.Watermark, true
				}
			}
		}
		if readErr != nil {
			if ctx.Err() != nil {
				return true, time.Since(started), 0, ctx.Err()
			}
			if errors.Is(readErr, io.EOF) {
				return true, time.Since(started), 0, nil
			}
			return true, time.Since(started), 0, &TransportError{Err: readErr}
		}
	}
}

func handleFrame(frame *SSEFrame, handlers EventHandlers, lastID *int64, hasLast *bool) {
	if frame.HasID {
		if id, err := strconv.ParseInt(frame.ID, 10, 64); err == nil && id >= 0 {
			*lastID, *hasLast = id, true
		}
		if frame.Event == "event" && frame.Data != "" && handlers.Event != nil {
			var event Event
			if json.Unmarshal([]byte(frame.Data), &event) == nil {
				handlers.Event(StreamEvent{ID: event.ID, Event: event})
			}
		}
		return
	}
	if frame.Event == "reset" {
		// The next connection starts from now; history is fetched again.
		*lastID, *hasLast = 0, false
		if handlers.Reset != nil {
			handlers.Reset()
		}
		return
	}
	if handlers.Frame != nil {
		handlers.Frame(StreamFrame{Name: frame.Event, Data: json.RawMessage(append([]byte(nil), frame.Data...))})
	}
}
