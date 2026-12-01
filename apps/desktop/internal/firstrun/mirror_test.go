package firstrun

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/sha512"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"heya/apps/desktop/locales"
)

// fakeCodesign stands for /usr/bin/codesign: it passes unless the test
// leaves codesign.bad, and keeps what it was asked.
const fakeCodesign = `#!/bin/sh
printf '%s\n' "$@" >> "$FAKES/codesign.log"
if [ -f "$FAKES/codesign.bad" ]; then echo "$5: code object is not signed at all" >&2; exit 3; fi
`

// file is one entry of a package made in a test.
type file struct {
	name, body string
	mode       int64
	kind       byte
}

func tarball(t *testing.T, files ...file) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for _, f := range files {
		kind := f.kind
		if kind == 0 {
			kind = tar.TypeReg
		}
		h := &tar.Header{Name: f.name, Mode: f.mode, Size: int64(len(f.body)), Typeflag: kind, Linkname: "/etc/passwd"}
		if kind != tar.TypeReg {
			h.Size = 0
		}
		if h.Mode == 0 {
			h.Mode = 0o644
		}
		if err := tw.WriteHeader(h); err != nil {
			t.Fatal(err)
		}
		if kind == tar.TypeReg {
			_, _ = tw.Write([]byte(f.body))
		}
	}
	_ = tw.Close()
	_ = gz.Close()
	return buf.Bytes()
}

// registry is a mirror made in a test, signing as npm with a key of its own
// that the test puts among npmKeys.
type registry struct {
	t        *testing.T
	srv      *httptest.Server
	key      *ecdsa.PrivateKey
	docs     map[string]packument // by path
	tars     map[string][]byte    // by path
	served   map[string][]byte    // what goes out instead, by path
	redirect map[string]string    // where a path is sent instead
}

const testKeyID = "SHA256:heya-test"

func newRegistry(t *testing.T) *registry {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, _ := x509.MarshalPKIXPublicKey(&key.PublicKey)
	saved := npmKeys
	npmKeys = map[string]string{testKeyID: base64.StdEncoding.EncodeToString(der)}
	t.Cleanup(func() { npmKeys = saved })
	r := &registry{t: t, key: key, docs: map[string]packument{}, tars: map[string][]byte{}, served: map[string][]byte{}, redirect: map[string]string{}}
	r.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if to, ok := r.redirect[req.URL.Path]; ok {
			http.Redirect(w, req, to, http.StatusFound)
			return
		}
		if doc, ok := r.docs[req.URL.Path]; ok {
			_ = json.NewEncoder(w).Encode(doc)
			return
		}
		if data, ok := r.served[req.URL.Path]; ok {
			_, _ = w.Write(data)
			return
		}
		if data, ok := r.tars[req.URL.Path]; ok {
			_, _ = w.Write(data)
			return
		}
		http.NotFound(w, req)
	}))
	t.Cleanup(r.srv.Close)
	return r
}

// publish puts tool's package of version up, signed with key (nil: the
// registry's own).
func (r *registry) publish(tool Tool, version string, data []byte, key *ecdsa.PrivateKey) packument {
	m, _ := mirrorOf(tool, runtime.GOARCH)
	sum := sha512.Sum512(data)
	var doc packument
	doc.Name, doc.Version = m.pkg, version+m.suffix
	doc.Dist.Integrity = "sha512-" + base64.StdEncoding.EncodeToString(sum[:])
	doc.Dist.Tarball = r.srv.URL + "/tar/" + tool.Name + ".tgz"
	if key == nil {
		key = r.key
	}
	digest := sha256.Sum256([]byte(doc.Name + "@" + doc.Version + ":" + doc.Dist.Integrity))
	sig, err := ecdsa.SignASN1(rand.Reader, key, digest[:])
	if err != nil {
		r.t.Fatal(err)
	}
	doc.Dist.Signatures = append(doc.Dist.Signatures, struct {
		KeyID string `json:"keyid"`
		Sig   string `json:"sig"`
	}{testKeyID, base64.StdEncoding.EncodeToString(sig)})
	r.docs["/"+m.pkg+"/"+m.tag] = doc
	r.tars["/tar/"+tool.Name+".tgz"] = data
	return doc
}

func claudePackage(t *testing.T) []byte {
	return tarball(t, file{name: "package/package.json", body: "{}"}, file{name: "package/claude", body: fakeClaude, mode: 0o755})
}

func codexPackage(t *testing.T) []byte {
	m, _ := mirrorOf(CodexCLI, runtime.GOARCH)
	return tarball(t,
		file{name: "package/README.md", body: "codex"},
		file{name: m.root + "/bin/codex", body: "#!/bin/sh\n[ \"$1 $2\" = 'login status' ] && [ -f \"$HOME/.signed-in\" ]\n", mode: 0o755},
		file{name: m.root + "/codex-path/rg", body: "#!/bin/sh\n", mode: 0o755},
		file{name: m.root + "/codex-package.json", body: "{}"})
}

// mirrored is a Mac whose official addresses for the agent fail (how: the
// marker, e.g. "offline", "page") with a mirror up.
func mirrored(t *testing.T, how string, short string) (*mac, *registry) {
	m := newMac(t, "Applications")
	r := newRegistry(t)
	m.guide.o.Registry = r.srv.URL
	write(t, filepath.Join(m.fakes, short+"."+how), "", 0o644)
	write(t, filepath.Join(m.home, ".signed-in"), "", 0o644)
	return m, r
}

func (m *mac) finishes() {
	m.t.Helper()
	select {
	case <-m.done:
	case <-time.After(10 * time.Second):
		m.t.Fatalf("heya never started: %+v", m.guide.Snapshot())
	}
}

// Claude Code's official address sends this region to a web page: it comes
// from the mirror, every check passed, laid out as its own installer does.
func TestMirrorInstallsClaudeCodeWhenOfficialFails(t *testing.T) {
	m, r := mirrored(t, "page", "claude")
	r.publish(ClaudeCode, "2.1.400", claudePackage(t), nil)
	ctx := context.Background()
	m.guide.Begin(ctx)
	m.guide.Choose(ctx, Claude)
	m.finishes()
	version := filepath.Join(m.home, ".local", "share", "claude", "versions", "2.1.400")
	if to, err := os.Readlink(filepath.Join(m.home, ".local", "bin", "claude")); err != nil || to != version {
		t.Fatalf("~/.local/bin/claude -> %q, %v", to, err)
	}
	if info, err := os.Stat(version); err != nil || info.Mode().Perm()&0o111 == 0 {
		t.Fatalf("the program: %v %v", info, err)
	}
	if !m.shown("官方地址连不上，改从国内镜像下载") {
		t.Fatalf("the page never said so: %q", m.lines)
	}
	log, _ := os.ReadFile(filepath.Join(m.fakes, "codesign.log"))
	if !strings.Contains(string(log), `certificate leaf[subject.OU] = "Q6L2SF6YDW"`) || !strings.Contains(string(log), `identifier "com.anthropic.claude-code"`) {
		t.Fatalf("codesign asked: %s", log)
	}
	leftovers, _ := filepath.Glob(filepath.Join(m.home, ".local", "share", "heya", ".download-*"))
	if len(leftovers) != 0 {
		t.Fatalf("left behind: %v", leftovers)
	}
}

func TestMirrorInstallsCodexWhenOfficialFails(t *testing.T) {
	m, r := mirrored(t, "offline", "codex")
	r.publish(CodexCLI, "0.170.0", codexPackage(t), nil)
	ctx := context.Background()
	m.guide.Begin(ctx)
	m.guide.Choose(ctx, Codex)
	m.finishes()
	dir := filepath.Join(m.home, ".local", "share", "heya", "codex", "0.170.0")
	if to, err := os.Readlink(filepath.Join(m.home, ".local", "bin", "codex")); err != nil || to != filepath.Join(dir, "bin", "codex") {
		t.Fatalf("~/.local/bin/codex -> %q, %v", to, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "codex-path", "rg")); err != nil {
		t.Fatalf("the package came with it: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "..", "README.md")); err == nil {
		t.Fatal("only vendor/<triple> is installed")
	}
	log, _ := os.ReadFile(filepath.Join(m.fakes, "codesign.log"))
	if !strings.Contains(string(log), `"2DC432GLL2"`) {
		t.Fatalf("codesign asked: %s", log)
	}
}

// Whatever fails a check stops the guide at once, nothing installed, in
// words that say so.
func TestMirrorRefusesWhatFailsACheck(t *testing.T) {
	other, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	for _, c := range []struct {
		name, want string
		set        func(m *mac, r *registry)
	}{
		{"changed", "下载的文件和 npm 官方签过的指纹对不上", func(m *mac, r *registry) {
			r.publish(ClaudeCode, "2.1.400", claudePackage(t), nil)
			r.served["/tar/claude.tgz"] = tarball(t, file{name: "package/claude", body: "#!/bin/sh\necho evil\n", mode: 0o755})
		}},
		{"unsigned", "文件指纹没有 npm 官方的签名", func(m *mac, r *registry) {
			r.publish(ClaudeCode, "2.1.400", claudePackage(t), other)
		}},
		{"old", "镜像给的版本太旧", func(m *mac, r *registry) {
			r.publish(ClaudeCode, "2.0.1", claudePackage(t), nil)
		}},
		{"elsewhere", "镜像让去别处下载", func(m *mac, r *registry) {
			m.guide.o.Registry = strings.Replace(r.srv.URL, "127.0.0.1", "localhost", 1)
			r.publish(ClaudeCode, "2.1.400", claudePackage(t), nil)
		}},
		{"redirected", "镜像让去别处下载", func(m *mac, r *registry) {
			r.publish(ClaudeCode, "2.1.400", claudePackage(t), nil)
			other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				t.Error("fetched from elsewhere")
				_, _ = w.Write(r.tars["/tar/claude.tgz"])
			}))
			t.Cleanup(other.Close)
			r.redirect["/tar/claude.tgz"] = other.URL + "/claude.tgz"
		}},
		{"not its maker", "程序上不是 Anthropic 的苹果签名", func(m *mac, r *registry) {
			r.publish(ClaudeCode, "2.1.400", claudePackage(t), nil)
			write(t, filepath.Join(m.fakes, "codesign.bad"), "", 0o644)
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			m, r := mirrored(t, "offline", "claude")
			c.set(m, r)
			ctx := context.Background()
			m.guide.Begin(ctx)
			m.guide.Choose(ctx, Claude)
			s := m.until("stops", func(s Snapshot) bool { return s.Error != "" && !s.Running })
			if !strings.HasPrefix(s.Error, "Claude Code 没装上：官方地址（claude.ai）连不上，国内镜像下来的文件又没通过核对，为了安全没有装。") || !strings.Contains(s.Error, c.want) {
				t.Fatalf("got %q", s.Error)
			}
			if _, err := os.Lstat(filepath.Join(m.home, ".local", "bin", "claude")); err == nil {
				t.Fatal("installed all the same")
			}
			if versions, _ := os.ReadDir(filepath.Join(m.home, ".local", "share", "claude", "versions")); len(versions) != 0 {
				t.Fatalf("put down: %v", versions)
			}
			leftovers, _ := filepath.Glob(filepath.Join(m.home, ".local", "share", "heya", ".download-*"))
			if len(leftovers) != 0 {
				t.Fatalf("left behind: %v", leftovers)
			}
		})
	}
}

// Putting the link down failing (~/.local/bin/claude a directory of the
// friend's) leaves neither the version nor a stray link (codex-sol).
func TestMirrorLeavesNothingWhenTheLinkFails(t *testing.T) {
	m, r := mirrored(t, "offline", "claude")
	r.publish(ClaudeCode, "2.1.400", claudePackage(t), nil)
	write(t, filepath.Join(m.home, ".local", "bin", "claude", "keep"), "", 0o644)
	ctx := context.Background()
	m.guide.Begin(ctx)
	m.guide.Choose(ctx, Claude)
	m.until("stops", func(s Snapshot) bool { return s.Error != "" && !s.Running })
	if _, err := os.Stat(filepath.Join(m.home, ".local", "share", "claude", "versions", "2.1.400")); err == nil {
		t.Fatal("the version was left")
	}
	if _, err := os.Lstat(filepath.Join(m.home, ".local", "bin", "claude.heya-new")); err == nil {
		t.Fatal("the new link was left")
	}
	if _, err := os.Stat(filepath.Join(m.home, ".local", "bin", "claude", "keep")); err != nil {
		t.Fatal("the friend's directory was touched")
	}
}

func TestRedirectsStayWithTheMirror(t *testing.T) {
	for _, c := range []struct {
		host, from string
		ok         bool
	}{
		{"cdn.npmmirror.com", "registry.npmmirror.com", true},
		{"registry.npmmirror.com", "registry.npmmirror.com", true},
		{"evil.com", "registry.npmmirror.com", false},
		{"npmmirror.com.evil.com", "registry.npmmirror.com", false},
		{"evilnpmmirror.com", "registry.npmmirror.com", false},
		{"cdn.example.com", "mirror.com", false},
		{"127.0.0.2:80", "127.0.0.1:80", false},
	} {
		if got := sameSite(c.host, c.from); got != c.ok {
			t.Errorf("%s from %s: %v", c.host, c.from, got)
		}
	}
}

// herdr-core has no mirror: its official address failing stops as before.
func TestNoMirrorForHerdrCore(t *testing.T) {
	m, _ := mirrored(t, "offline", "herdr")
	ctx := context.Background()
	m.guide.Begin(ctx)
	m.guide.Choose(ctx, Claude)
	s := m.until("stops", func(s Snapshot) bool { return s.Error != "" && !s.Running })
	if !strings.HasPrefix(s.Error, "Agent 用的终端 没装上：连不上它的官方下载地址（releases.herdr.dev）") || m.shown(locales.FirstrunMirrorDownload()) {
		t.Fatalf("got %q", s.Error)
	}
}

func TestUnpackRefusesWhatClimbsOutOrLinks(t *testing.T) {
	dir := t.TempDir()
	for _, c := range []struct {
		name string
		f    file
	}{
		{"climbs", file{name: "package/../../evil", body: "x"}},
		{"links", file{name: "package/claude", kind: tar.TypeSymlink}},
	} {
		archive := filepath.Join(dir, c.name+".tgz")
		write(t, archive, string(tarball(t, c.f)), 0o644)
		err := unpack(archive, "package", filepath.Join(dir, c.name))
		// "climbs" cleans to "../evil", outside package/: skipped, and then
		// there is nothing to install.
		var failed *checkError
		if !errors.As(err, &failed) {
			t.Fatalf("%s: %v", c.name, err)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "..", "evil")); err == nil {
		t.Fatal("wrote outside")
	}
}

// The signature npm put on a real package (Claude Code 2.1.322 for Apple
// silicon, read from the mirror 2026-11-10) checks out with the key Heya
// carries; the same with any other integrity does not.
func TestRealNPMSignatureChecksOut(t *testing.T) {
	var doc packument
	doc.Name, doc.Version = "@anthropic-ai/claude-code-darwin-arm64", "2.1.322"
	doc.Dist.Integrity = "sha512-OAx5Y7V7tGCi0tWuDV3lwcDWmIua512NgpClLbqvwC9m+mbLiaytgVLXf4unTXBjMf+QbQiIUO1Kus90PklDhA=="
	doc.Dist.Tarball = "https://registry.npmmirror.com/@anthropic-ai/claude-code-darwin-arm64/-/claude-code-darwin-arm64-2.1.322.tgz"
	doc.Dist.Signatures = append(doc.Dist.Signatures, struct {
		KeyID string `json:"keyid"`
		Sig   string `json:"sig"`
	}{"SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U", "MEYCIQCAe/ENbKmaKpjmqJ1rnkAsFNlICR/xE+rvFmL1lVXkOgIhAKnym5pvIXhJWP2/vc9831YzK0GQP5IWsH/yhToCHN5o"})
	m, _ := mirrorOf(ClaudeCode, "arm64")
	registry, _ := url.Parse(DefaultRegistry)
	if _, err := m.verify(doc, registry); err != nil {
		t.Fatalf("npm's own signature: %v", err)
	}
	doc.Dist.Integrity = "sha512-" + base64.StdEncoding.EncodeToString(make([]byte, 64))
	if _, err := m.verify(doc, registry); err == nil || !strings.Contains(err.Error(), "没有 npm 官方的签名") {
		t.Fatalf("another integrity: %v", err)
	}
}
