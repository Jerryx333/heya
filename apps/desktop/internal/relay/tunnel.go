package relay

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// Tunnel frame types (docs/protocol.md「第三层」).
const (
	FrameReqHead  byte = 0x10
	FrameReqData  byte = 0x11
	FrameReqEnd   byte = 0x12
	FrameCancel   byte = 0x13
	FrameResHead  byte = 0x20
	FrameResData  byte = 0x21
	FrameResEnd   byte = 0x22
	FrameResError byte = 0x23

	MaxChunk = 64 * 1024
)

var ErrClosed = errors.New("relay: relay connection closed")

// Config is what a paired client knows about its host on the relay.
type Config struct {
	URL     string // wss://relay.example (no trailing slash)
	Account string
	Token   string // clientToken
	Host    string // host ID
	HostKey []byte // host X25519 public key
}

type relayReply struct {
	T    string `json:"t"`
	Code string `json:"code"`
}

// RelayError is a refusal from the relay, by its code.
type RelayError struct {
	Code string
}

func (e *RelayError) Error() string { return "relay: relay refused: " + e.Code }

// Frame builds one plaintext tunnel frame.
func Frame(kind byte, stream uint32, body []byte) []byte {
	b := make([]byte, 5, 5+len(body))
	b[0] = kind
	binary.BigEndian.PutUint32(b[1:], stream)
	return append(b, body...)
}

// Conn is one encrypted session to a host; it is an http.RoundTripper.
type Conn struct {
	ws                   *websocket.Conn
	s                    *Session
	sendMu               sync.Mutex
	mu                   sync.Mutex
	streams              map[uint32]*stream
	next                 uint32
	done                 chan struct{}
	err                  error
	onActivationRequired func(time.Time)
	started              time.Time
}

type head struct {
	Method  string      `json:"method,omitempty"`
	Path    string      `json:"path,omitempty"`
	Status  int         `json:"status,omitempty"`
	Headers [][2]string `json:"headers"`
	Error   string      `json:"error,omitempty"`
}

// Dial connects to the relay, opens a session to cfg.Host and runs the handshake.
func Dial(ctx context.Context, cfg Config, client *http.Client) (*Conn, error) {
	return dial(ctx, cfg, client, nil)
}

func dial(ctx context.Context, cfg Config, client *http.Client, onActivationRequired func(time.Time)) (*Conn, error) {
	started := time.Now()
	ws, resp, err := websocket.Dial(ctx, strings.TrimSuffix(cfg.URL, "/")+"/v1/client", dialOptions(client))
	if err != nil {
		if resp != nil && resp.StatusCode == http.StatusForbidden && resp.Body != nil {
			var refusal struct {
				Error string `json:"error"`
			}
			if json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&refusal) == nil && refusal.Error == "activation-required" {
				err = &RelayError{Code: refusal.Error}
			}
			resp.Body.Close()
		}
		noteActivationRequired(err, started, onActivationRequired)
		return nil, err
	}
	ws.SetReadLimit(1<<20 + 64)
	fail := func(err error) (*Conn, error) {
		noteActivationRequired(err, started, onActivationRequired)
		ws.Close(websocket.StatusNormalClosure, "")
		return nil, err
	}
	hello, _ := json.Marshal(map[string]any{"t": "hello", "v": 1, "account": cfg.Account, "token": cfg.Token, "host": cfg.Host})
	if err := ws.Write(ctx, websocket.MessageText, hello); err != nil {
		return fail(err)
	}
	kind, data, err := ws.Read(ctx)
	if err != nil {
		return fail(err)
	}
	var reply relayReply
	if kind != websocket.MessageText || json.Unmarshal(data, &reply) != nil {
		return fail(&RelayError{Code: "invalid"})
	}
	if reply.T != "ready" {
		return fail(&RelayError{Code: reply.Code})
	}
	hs, err := StartClient(cfg.HostKey)
	if err != nil {
		return fail(err)
	}
	if err := ws.Write(ctx, websocket.MessageBinary, hs.Hello); err != nil {
		return fail(err)
	}
	if kind, data, err = ws.Read(ctx); err != nil {
		return fail(err)
	}
	if kind != websocket.MessageBinary {
		return fail(ErrHandshake)
	}
	s, err := hs.Finish(data)
	if err != nil {
		return fail(err)
	}
	c := &Conn{ws: ws, s: s, streams: map[uint32]*stream{}, done: make(chan struct{}), onActivationRequired: onActivationRequired, started: started}
	go c.readLoop()
	go c.pingLoop()
	return c, nil
}

func noteActivationRequired(err error, started time.Time, notify func(time.Time)) {
	var refused *RelayError
	if notify != nil && (websocket.CloseStatus(err) == 4007 || errors.As(err, &refused) && refused.Code == "activation-required") {
		notify(started)
	}
}

// Done is closed when the session is over.
func (c *Conn) Done() <-chan struct{} { return c.done }

// Close ends the session.
func (c *Conn) Close() error {
	c.shutdown(ErrClosed)
	return c.ws.Close(websocket.StatusNormalClosure, "")
}

func (c *Conn) shutdown(err error) {
	c.mu.Lock()
	if c.err != nil {
		c.mu.Unlock()
		return
	}
	c.err = err
	streams := c.streams
	c.streams = map[uint32]*stream{}
	close(c.done)
	c.mu.Unlock()
	noteActivationRequired(err, c.started, c.onActivationRequired)
	for _, st := range streams {
		st.fail(err)
	}
}

func (c *Conn) send(plain []byte) error {
	c.sendMu.Lock()
	defer c.sendMu.Unlock()
	select {
	case <-c.done:
		return ErrClosed
	default:
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := c.ws.Write(ctx, websocket.MessageBinary, c.s.Seal(plain)); err != nil {
		c.shutdown(err)
		return err
	}
	return nil
}

func (c *Conn) pingLoop() {
	t := time.NewTicker(25 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-c.done:
			return
		case <-t.C:
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			err := c.ws.Ping(ctx)
			cancel()
			if err != nil {
				c.shutdown(err)
				c.ws.CloseNow()
				return
			}
		}
	}
}

func (c *Conn) readLoop() {
	for {
		kind, data, err := c.ws.Read(context.Background())
		if err != nil {
			c.shutdown(err)
			return
		}
		if kind != websocket.MessageBinary {
			continue
		}
		plain, err := c.s.Open(data)
		if err != nil || len(plain) < 5 {
			c.shutdown(ErrDecrypt)
			c.ws.Close(websocket.StatusPolicyViolation, "decrypt")
			return
		}
		id := binary.BigEndian.Uint32(plain[1:5])
		c.mu.Lock()
		st := c.streams[id]
		c.mu.Unlock()
		if st == nil {
			continue
		}
		body := plain[5:]
		switch plain[0] {
		case FrameResHead:
			var h head
			if json.Unmarshal(body, &h) != nil {
				st.fail(errors.New("relay: bad response head"))
				continue
			}
			st.heads <- h
		case FrameResData:
			st.body.write(body)
		case FrameResEnd:
			st.body.finish(nil)
			c.forget(id)
		case FrameResError:
			var h head
			json.Unmarshal(body, &h)
			st.fail(fmt.Errorf("relay: host error %q", h.Error))
			c.forget(id)
		}
	}
}

func (c *Conn) forget(id uint32) {
	c.mu.Lock()
	delete(c.streams, id)
	c.mu.Unlock()
}

type stream struct {
	heads chan head
	body  *queue
	once  sync.Once
	err   chan error
}

func (st *stream) fail(err error) {
	st.once.Do(func() { st.err <- err })
	st.body.finish(err)
}

// RoundTrip sends req through the session; the URL's scheme and host are ignored.
func (c *Conn) RoundTrip(req *http.Request) (*http.Response, error) {
	var body []byte
	if req.Body != nil {
		b, err := io.ReadAll(req.Body)
		req.Body.Close()
		if err != nil {
			return nil, err
		}
		body = b
	}
	c.mu.Lock()
	if c.err != nil {
		c.mu.Unlock()
		return nil, ErrClosed
	}
	c.next++
	id := c.next
	st := &stream{heads: make(chan head, 1), body: newQueue(), err: make(chan error, 1)}
	c.streams[id] = st
	c.mu.Unlock()

	h := head{Method: req.Method, Path: req.URL.RequestURI()}
	for k, vs := range req.Header {
		for _, v := range vs {
			h.Headers = append(h.Headers, [2]string{k, v})
		}
	}
	hj, _ := json.Marshal(h)
	err := c.send(Frame(FrameReqHead, id, hj))
	for off := 0; err == nil && off < len(body); off += MaxChunk {
		err = c.send(Frame(FrameReqData, id, body[off:min(off+MaxChunk, len(body))]))
	}
	if err == nil {
		err = c.send(Frame(FrameReqEnd, id, nil))
	}
	if err != nil {
		c.forget(id)
		return nil, err
	}
	cancel := func() {
		c.forget(id)
		c.send(Frame(FrameCancel, id, nil))
	}
	select {
	case got := <-st.heads:
		resp := &http.Response{StatusCode: got.Status, Status: strconv.Itoa(got.Status) + " " + http.StatusText(got.Status),
			Proto: "HTTP/1.1", ProtoMajor: 1, ProtoMinor: 1, Header: http.Header{}, Request: req, ContentLength: -1}
		for _, kv := range got.Headers {
			resp.Header.Add(kv[0], kv[1])
		}
		if n, err := strconv.ParseInt(resp.Header.Get("Content-Length"), 10, 64); err == nil {
			resp.ContentLength = n
		}
		resp.Body = &respBody{q: st.body, cancel: cancel, ctx: req.Context()}
		go func() {
			select {
			case <-req.Context().Done():
				if !st.body.isDone() {
					st.body.finish(req.Context().Err())
					cancel()
				}
			case <-st.body.doneCh:
			}
		}()
		return resp, nil
	case err := <-st.err:
		return nil, err
	case <-req.Context().Done():
		cancel()
		return nil, req.Context().Err()
	}
}

type respBody struct {
	q      *queue
	cancel func()
	ctx    context.Context
	closed bool
}

func (b *respBody) Read(p []byte) (int, error) { return b.q.read(p) }

func (b *respBody) Close() error {
	if !b.closed {
		b.closed = true
		if !b.q.isDone() {
			b.q.finish(io.ErrClosedPipe)
			b.cancel()
		}
	}
	return nil
}

// queue is an unbounded byte buffer, so one slow reader never stalls the
// session's read loop and the other streams.
type queue struct {
	mu     sync.Mutex
	cond   *sync.Cond
	buf    bytes.Buffer
	done   bool
	err    error
	doneCh chan struct{}
}

func newQueue() *queue {
	q := &queue{doneCh: make(chan struct{})}
	q.cond = sync.NewCond(&q.mu)
	return q
}

func (q *queue) write(b []byte) {
	q.mu.Lock()
	if !q.done {
		q.buf.Write(b)
	}
	q.mu.Unlock()
	q.cond.Broadcast()
}

func (q *queue) finish(err error) {
	q.mu.Lock()
	if !q.done {
		q.done, q.err = true, err
		close(q.doneCh)
	}
	q.mu.Unlock()
	q.cond.Broadcast()
}

func (q *queue) isDone() bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.done
}

func (q *queue) read(p []byte) (int, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	for q.buf.Len() == 0 && !q.done {
		q.cond.Wait()
	}
	if q.buf.Len() > 0 {
		return q.buf.Read(p)
	}
	if q.err != nil {
		return 0, q.err
	}
	return 0, io.EOF
}

// Transport dials lazily and dials again after the session drops (the host
// went away, the phone changed networks, a standby Mac took over).
type Transport struct {
	Config               Config
	OnActivationRequired func(time.Time)
	HTTP                 *http.Client // for the WebSocket dial; nil is http.DefaultClient
	mu                   sync.Mutex
	conn                 *Conn
}

func (t *Transport) get(ctx context.Context) (*Conn, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.conn != nil {
		select {
		case <-t.conn.Done():
			t.conn = nil
		default:
			return t.conn, nil
		}
	}
	dctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	c, err := dial(dctx, t.Config, t.HTTP, t.OnActivationRequired)
	if err != nil {
		return nil, err
	}
	t.conn = c
	return c, nil
}

// RoundTrip implements http.RoundTripper.
func (t *Transport) RoundTrip(req *http.Request) (*http.Response, error) {
	var body []byte
	if req.Body != nil {
		b, err := io.ReadAll(req.Body)
		req.Body.Close()
		if err != nil {
			return nil, err
		}
		body = b
	}
	for attempt := 0; ; attempt++ {
		c, err := t.get(req.Context())
		if err != nil {
			return nil, err
		}
		r := req.Clone(req.Context())
		r.Body = io.NopCloser(bytes.NewReader(body))
		resp, err := c.RoundTrip(r)
		if errors.Is(err, ErrClosed) && attempt == 0 {
			continue
		}
		return resp, err
	}
}
