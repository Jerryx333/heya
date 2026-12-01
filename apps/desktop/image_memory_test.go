package main

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/png"
	"math/rand/v2"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
)

// TestImageRetainedHeap uses the real loaders and views, with the existing
// in-process API fake (no HTTP listener, network, keychain or real HEYA_HOME).
// HeapAlloc is live Go heap after GC, not process footprint or GPU texture
// memory; -v logs it. Before the images let their pixels go it was some
// 210 MiB for eight.
func TestImageRetainedHeap(t *testing.T) {
	t.Setenv("HEYA_HOME", t.TempDir())
	const count = 8
	data := noisyImagePNG(t)
	for _, source := range []string{"Paste", "Attachment", "DraftBytes", "DraftPath", "ConversationFile"} {
		t.Run(source, func(t *testing.T) {
			api := &testAPI{images: map[string][]byte{}, downloads: map[string][]byte{}}
			h := newTestApp(t, api, true)
			h.waitReady(t)
			a := h.a
			var paths []string
			var attachments []heyaapi.Attachment
			var drafts []*attachDraft
			for i := 0; i < count; i++ {
				id := fmt.Sprintf("image-%d", i)
				api.images[id+"/0"], api.downloads[id] = data, data
				attachments = append(attachments, heyaapi.Attachment{ID: id, Mime: "image/png"})
				path := filepath.Join(t.TempDir(), id+".png")
				if err := os.WriteFile(path, data, 0o600); err != nil {
					t.Fatal(err)
				}
				paths = append(paths, path)
				drafts = append(drafts, &attachDraft{})
			}
			view := func(c *ui.Context) {
				ui.Column(c).Children(func() {
					switch source {
					case "Paste":
						for i := 0; i < count; i++ {
							a.pastedImages(c, "session", heyaapi.SessionMessage{Ref: fmt.Sprintf("image-%d", i), Images: 1})
						}
					case "Attachment":
						a.attachmentImages(c, attachments)
					case "ConversationFile":
						a.attachedFiles(c, paths)
					default:
						for _, d := range drafts {
							a.attachStrip(c, d)
						}
					}
				})
			}
			runtime.GC()
			var before, after runtime.MemStats
			runtime.ReadMemStats(&before)
			for i, d := range drafts {
				switch source {
				case "DraftBytes":
					a.addBytes(d, "noise.png", data)
				case "DraftPath":
					a.addPath(d, paths[i])
				}
			}
			// All eight images fit. The fake loaders run inline; the next frame
			// sees their results. Image also rasterizes the view, beyond layout.
			tt := ui.NewTester(view, 2000, 1600)
			tt.Frame()
			_ = tt.Image()
			switch source {
			case "Paste", "ConversationFile":
				if len(a.sessionImages) != count {
					t.Fatalf("loaded %d images, want %d", len(a.sessionImages), count)
				}
				for key, img := range a.sessionImages {
					if img.bitmap == nil {
						t.Fatalf("%s did not decode", key)
					}
				}
			case "Attachment":
				for _, attachment := range attachments {
					img := a.attachmentThumbs[thumbKey(attachment.ID, messageThumbBox(len(attachments)))]
					if img == nil || img.bitmap == nil {
						t.Fatalf("%s did not decode", attachment.ID)
					}
				}
			default:
				for _, d := range drafts {
					if len(d.items) != 1 || d.items[0].thumb == nil {
						t.Fatal("draft did not decode")
					}
				}
			}
			runtime.GC()
			runtime.ReadMemStats(&after)
			t.Logf("N=%d PNG=%d bytes HeapAlloc before=%d after=%d delta=%d (%.2f MiB)",
				count, len(data), before.HeapAlloc, after.HeapAlloc,
				int64(after.HeapAlloc)-int64(before.HeapAlloc),
				float64(int64(after.HeapAlloc)-int64(before.HeapAlloc))/(1<<20))
			// Full-size pixels were some 26 MiB an image, and then the file
			// kept to decode them again, some 5 MiB each read from disk; a
			// thumbnail keeps its 440×275 pixels, under half a MiB.
			limit := int64(8 << 20)
			if delta := int64(after.HeapAlloc) - int64(before.HeapAlloc); delta > limit {
				t.Errorf("%d images keep %.0f MiB, want at most %d MiB", count, float64(delta)/(1<<20), limit>>20)
			}
			runtime.KeepAlive(tt)
			runtime.KeepAlive(a)
			runtime.KeepAlive(drafts)
		})
	}
}

func noisyImagePNG(t *testing.T) []byte {
	t.Helper()
	// Gray noise keeps the encoded file under the existing 8 MiB thumbnail
	// limit, but each decoded Bitmap still needs full-size RGBA pixels.
	picture := image.NewGray(image.Rect(0, 0, 2880, 1800))
	rng := rand.New(rand.NewPCG(1, 2))
	for i := range picture.Pix {
		picture.Pix[i] = byte(rng.Uint32())
	}
	var out bytes.Buffer
	if err := png.Encode(&out, picture); err != nil {
		t.Fatal(err)
	}
	if out.Len() > thumbLimit {
		t.Fatal("fixture exceeds thumbnail limit")
	}
	return out.Bytes()
}

func TestImagePreviewDropsClosedBitmap(t *testing.T) {
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewRGBA(image.Rect(0, 0, 80, 50))); err != nil {
		t.Fatal(err)
	}
	for _, click := range []bool{false, true} {
		t.Run(fmt.Sprintf("click=%t", click), func(t *testing.T) {
			bitmap, err := ui.DecodeBitmap(data.Bytes())
			if err != nil {
				t.Fatal(err)
			}
			a := &App{imageShown: bitmap, imageOpen: true, imageLoad: func(context.Context) ([]byte, error) { return nil, nil }}
			tt := ui.NewTester(a.previewModal, 1120, 740)
			if click {
				mustClick(t, tt, "关闭图片")
			} else {
				// A dialog dismissal can also change the open flag externally.
				a.imageOpen = false
			}
			tt.Frame()
			if a.imageOpen || a.imageShown != nil || a.imageLoad != nil {
				t.Fatal("closed preview still retains its bitmap")
			}
		})
	}
}
