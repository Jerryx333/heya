// Package updatesource is where Heya for friends gets its updates (// docs/design/app.md「自动更新」): mygo's updater reads the manifest, and
// downloads the files it names, through it (mygo.Updater.SetSource), and
// still checks that they are signed with Heya's key. It adds what that
// check leaves open to a download directory someone has broken into:
//
//   - Only the directory the App was built for is read: its manifest, and
//     the archive and deltas the manifest names, which lie in it. No
//     redirect is followed (mygo's own download follows any, to plain HTTP
//     and the loopback too).
//   - An archive must hold the version its manifest names. mygo installs a
//     manifest's version only when it is newer than the running one, but
//     does not check that the signed archive is that version: an older
//     version Heya once signed could be offered as a newer one and take the
//     App back to it. So the manifest must name the archive of its own
//     version, heya-<version>-darwin-arm64.tar.gz, and the App inside that
//     archive must say the same version in its Info.plist, which is what
//     mygo reads as the running version once it is installed. A delta
//     needs no such check: mygo applies one only when the delta, signed,
//     says it goes from the running version to the manifest's.
package updatesource

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json/v2"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo/netproxy"
)

const (
	// mygo reads at most this much of a manifest (update.MaxManifestSize).
	maxManifest = 1 << 20
	// An archive is unpacked looking for the App's Info.plist at most as far
	// as an archive may be large (update.MaxArchiveSize). mygo's archives
	// list the bundle in name order, which puts it third.
	maxUnpacked = 1 << 30
	maxPlist    = 1 << 20
	// mygo names the archive of a version <slug>-<version>-<target>.tar.gz,
	// and Heya's slug is heya.
	archivePrefix = "heya-"
	archiveSuffix = "-" + runtime.GOOS + "-" + runtime.GOARCH + ".tar.gz"
)

var (
	// A file of the download directory: no subdirectory, query or "..".
	fileName  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)
	infoPlist = regexp.MustCompile(`^[^/]+\.app/Contents/Info\.plist$`)
)

// Source is the update source of a download directory (mygo.UpdateSource),
// read from it or from its mirrors (: a cn copy for friends in mainland
// China, design cloud-account.md §2.4). The manifest names the archive in
// the directory the App was built for (dir); a mirror holds the same files
// under the same names, and each is read from whichever directory answered
// for the manifest, then from the others. A mirror needs no trust beyond
// dir's: mygo checks every file's signature, and this the version.
type Source struct {
	dir string
	// order is the directories to read, first to last; dir is one of them.
	order  []string
	client *http.Client
	// Wait is how long a directory may take to start answering before the
	// next is tried.
	Wait time.Duration

	mu   sync.Mutex
	from string // the directory the manifest last came from
}

// New returns the source of the download directory dir, an https URL such
// as https://example.com/dl/heya, read in order from the directories order
// names (dir and its mirrors; none: dir alone).
func New(dir string, order ...string) (*Source, error) {
	return newMirrored(dir, order, netproxy.Transport())
}

func newMirrored(dir string, order []string, transport http.RoundTripper) (*Source, error) {
	clean := func(d string) (string, error) {
		u, err := url.Parse(d)
		if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.Opaque != "" || u.RawQuery != "" || u.Fragment != "" {
			return "", fmt.Errorf("updates: %q is not an https directory", d)
		}
		return strings.TrimSuffix(d, "/"), nil
	}
	canonical, err := clean(dir)
	if err != nil {
		return nil, err
	}
	s := &Source{dir: canonical, Wait: 15 * time.Second, client: &http.Client{
		Transport: transport,
		// A redirect comes back as the answer, which is not 200.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
	for _, d := range order {
		c, err := clean(d)
		if err != nil {
			return nil, err
		}
		if !slices.Contains(s.order, c) {
			s.order = append(s.order, c)
		}
	}
	if !slices.Contains(s.order, canonical) {
		s.order = append(s.order, canonical)
	}
	return s, nil
}

// Dirs are the directories read, in order.
func (s *Source) Dirs() []string { return slices.Clone(s.order) }

// tries is the directories in the order to read a file: the one the
// manifest came from first.
func (s *Source) tries() []string {
	s.mu.Lock()
	from := s.from
	s.mu.Unlock()
	out := make([]string, 0, len(s.order))
	if from != "" {
		out = append(out, from)
	}
	for _, d := range s.order {
		if d != from {
			out = append(out, d)
		}
	}
	return out
}

// Manifest returns the manifest of the running platform, when it names the
// archive of its own version in the download directory: from the first
// directory that has a good one.
func (s *Source) Manifest(ctx context.Context, _ bool) (io.ReadCloser, error) {
	var errs []error
	for _, d := range s.order {
		data, err := s.manifest(ctx, d)
		if err == nil {
			s.mu.Lock()
			s.from = d
			s.mu.Unlock()
			return io.NopCloser(bytes.NewReader(data)), nil
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		errs = append(errs, err)
	}
	return nil, errors.Join(errs...)
}

func (s *Source) manifest(ctx context.Context, d string) ([]byte, error) {
	body, err := s.get(ctx, d+"/update-"+runtime.GOOS+"-"+runtime.GOARCH+".json")
	if err != nil {
		return nil, err
	}
	defer body.Close()
	data, err := io.ReadAll(io.LimitReader(body, maxManifest+1))
	if err != nil {
		return nil, fmt.Errorf("updates: reading the manifest: %w", err)
	}
	if len(data) > maxManifest {
		return nil, errors.New("updates: the manifest is too large")
	}
	// Read as mygo reads it (encoding/json/v2 with its defaults: names as
	// written, none twice), so that these are the version and archive it
	// installs.
	var m struct {
		Version string `json:"version"`
		URL     string `json:"url"`
	}
	if err := json.Unmarshal(data, &m); err != nil {
		return nil, fmt.Errorf("updates: reading the manifest: %w", err)
	}
	if want := s.dir + "/" + archivePrefix + m.Version + archiveSuffix; m.Version == "" || m.URL != want {
		return nil, fmt.Errorf("updates: the manifest of version %q names %q, not %q", m.Version, m.URL, want)
	}
	return data, nil
}

// Open returns a file the manifest names: a delta as it is, or an archive
// whose read fails, before the end, unless the App in it is the version
// its name says.
func (s *Source) Open(ctx context.Context, rawURL string) (io.ReadCloser, error) {
	name, ok := strings.CutPrefix(rawURL, s.dir+"/")
	if !ok || !fileName.MatchString(name) {
		return nil, fmt.Errorf("updates: %s is not in %s", rawURL, s.dir)
	}
	version, archive := strings.CutPrefix(name, archivePrefix)
	version, suffixed := strings.CutSuffix(version, archiveSuffix)
	archive = archive && suffixed && version != ""
	if !archive && !strings.HasSuffix(name, ".delta") {
		return nil, fmt.Errorf("updates: %s is neither an archive nor a delta", rawURL)
	}
	var errs []error
	for _, d := range s.tries() {
		body, err := s.get(ctx, d+"/"+name)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			errs = append(errs, err)
			continue
		}
		if !archive {
			return body, nil
		}
		return checkVersion(body, version), nil
	}
	return nil, errors.Join(errs...)
}

// get starts reading rawURL; a directory that does not start answering
// within Wait is given up on, and the read goes on under ctx once it has.
func (s *Source) get(ctx context.Context, rawURL string) (io.ReadCloser, error) {
	child, cancel := context.WithCancel(ctx)
	req, err := http.NewRequestWithContext(child, http.MethodGet, rawURL, nil)
	if err != nil {
		cancel()
		return nil, err
	}
	req.Header.Set("User-Agent", "mygo-updater")
	timer := time.AfterFunc(s.Wait, cancel)
	resp, err := s.client.Do(req)
	if !timer.Stop() && err == nil {
		resp.Body.Close()
		err = fmt.Errorf("updates: GET %s: no answer in %s", rawURL, s.Wait)
	}
	if err != nil {
		cancel()
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		cancel()
		return nil, fmt.Errorf("updates: GET %s: %s", rawURL, resp.Status)
	}
	return &cancelOnClose{ReadCloser: resp.Body, cancel: cancel}, nil
}

type cancelOnClose struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (c *cancelOnClose) Close() error {
	err := c.ReadCloser.Close()
	c.cancel()
	return err
}

var errChecked = errors.New("updates: version checked")

// checked passes an archive through as it is read, unpacking it on the side
// as far as the App's Info.plist, and fails the read that would end it, or
// any read after the App turns out to be another version, unless the App
// is version want. Reads go on while it unpacks: mygo's update window shows
// the download as it goes.
type checked struct {
	body io.ReadCloser
	// feed is what the unpacking reads, until it is done.
	feed   *io.PipeWriter
	result chan error
	done   bool
	err    error
}

func checkVersion(body io.ReadCloser, want string) io.ReadCloser {
	r, w := io.Pipe()
	c := &checked{body: body, feed: w, result: make(chan error, 1)}
	go func() {
		got, err := bundleVersion(r)
		if err == nil && got != want {
			err = fmt.Errorf("updates: the archive of version %s holds version %s", want, got)
		}
		r.CloseWithError(errChecked)
		c.result <- err
	}()
	return c
}

func (c *checked) Read(p []byte) (int, error) {
	if c.done && c.err != nil {
		return 0, c.err
	}
	n, err := c.body.Read(p)
	if n > 0 && !c.done {
		if _, werr := c.feed.Write(p[:n]); werr != nil {
			c.wait()
		}
	}
	if err == io.EOF && !c.done {
		c.feed.Close()
		c.wait()
	}
	if c.done && c.err != nil {
		return 0, c.err
	}
	return n, err
}

func (c *checked) wait() {
	c.err = <-c.result
	c.done = true
}

func (c *checked) Close() error {
	c.feed.CloseWithError(errors.New("updates: closed"))
	return c.body.Close()
}

// bundleVersion reads the version of the App in an archive, from its
// Info.plist.
func bundleVersion(r io.Reader) (string, error) {
	gz, err := gzip.NewReader(r)
	if err != nil {
		return "", fmt.Errorf("updates: unpacking the archive: %w", err)
	}
	tr := tar.NewReader(io.LimitReader(gz, maxUnpacked))
	for {
		hdr, err := tr.Next()
		if err != nil {
			return "", fmt.Errorf("updates: no Info.plist in the archive: %w", err)
		}
		if hdr.Typeflag != tar.TypeReg || !infoPlist.MatchString(path.Clean(hdr.Name)) {
			continue
		}
		data, err := io.ReadAll(io.LimitReader(tr, maxPlist+1))
		if err != nil {
			return "", fmt.Errorf("updates: reading Info.plist: %w", err)
		}
		if len(data) > maxPlist {
			return "", errors.New("updates: Info.plist is too large")
		}
		return plistString(data, "CFBundleShortVersionString")
	}
}

// plistString returns the string of key in the top dictionary of an XML
// property list, as mygo writes Info.plist.
func plistString(data []byte, key string) (string, error) {
	dec := xml.NewDecoder(bytes.NewReader(data))
	depth := 0
	found := false
	for {
		tok, err := dec.Token()
		if err != nil {
			return "", fmt.Errorf("updates: no %s in Info.plist: %w", key, err)
		}
		switch t := tok.(type) {
		case xml.StartElement:
			depth++
			// <plist><dict><key>…</key><string>…</string>
			if depth != 3 {
				continue
			}
			var text string
			if err := dec.DecodeElement(&text, &t); err != nil {
				return "", fmt.Errorf("updates: reading Info.plist: %w", err)
			}
			depth--
			switch {
			case found && t.Name.Local == "string":
				return text, nil
			case found:
				return "", fmt.Errorf("updates: %s in Info.plist is not a string", key)
			}
			found = t.Name.Local == "key" && text == key
		case xml.EndElement:
			depth--
		}
	}
}
