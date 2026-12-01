package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	stdimage "image"
	"os"
	"heya/apps/desktop/locales"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// The attachments of one input box (docs/design.md「 实现方案」): files of
// any type and size, at most four. Each uploads as soon as it is added, so
// Send carries only IDs, and a retry reuses them.
const maxAttachments = heyaapi.MaxAttachments

// thumbLimit is the largest image the box decodes for a thumbnail; larger
// ones are files to the server as well.
const thumbLimit = heyaapi.MaxAttachmentBytes

var iconClip = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`))

type attachItem struct {
	key   int
	name  string
	size  int64
	thumb *ui.Bitmap // nil for a file, or while an image is fetched back
	// load reads an image again to show it large.
	load  func(context.Context) ([]byte, error)
	image bool
	id    string // set once uploaded
	err   string
	// send uploads it again after a failure; cancel stops an upload under
	// way when the attachment is removed, so it never takes up the quota.
	send   func(context.Context) (heyaapi.Attachment, error)
	cancel context.CancelFunc
}

type attachDraft struct {
	items []attachItem
	note  string // why the last addition was refused
	next  int
	// local is a session's box: each file is copied into the App's cache
	// (session_files.go) instead of uploaded, and its id is that copy's path.
	local string
}

// images is the strip's pictures to show large, and where among them the
// one keyed key is.
func (d *attachDraft) images(key int) ([]*sessionImage, int) {
	var set []*sessionImage
	at := 0
	for _, item := range d.items {
		if item.thumb == nil {
			continue
		}
		if item.key == key {
			at = len(set)
		}
		set = append(set, &sessionImage{bitmap: item.thumb, load: item.load})
	}
	return set, at
}

// attachFor is the strip that belongs to a box, found by its draft.
func (a *App) attachFor(draft *string) *attachDraft {
	d := a.attachments[draft]
	if d == nil {
		d = &attachDraft{}
		a.attachments[draft] = d
	}
	return d
}

// ready is the IDs to send, and whether every attachment has its ID and
// they fit in one message.
func (d *attachDraft) ready() ([]string, bool) {
	if len(d.items) > maxAttachments {
		return nil, false
	}
	var ids []string
	for _, item := range d.items {
		if item.id == "" {
			return nil, false
		}
		ids = append(ids, item.id)
	}
	return ids, true
}

func (d *attachDraft) room() bool {
	if len(d.items) >= maxAttachments {
		d.note = keepM1Text("attachLimit", map[string]any{"count": maxAttachments})
		return false
	}
	d.note = ""
	return true
}

func (d *attachDraft) add(item attachItem) int {
	d.next++
	item.key = d.next
	d.items = append(d.items, item)
	return item.key
}

func (d *attachDraft) update(key int, change func(*attachItem)) {
	for i := range d.items {
		if d.items[i].key == key {
			change(&d.items[i])
		}
	}
}

func (d *attachDraft) remove(key int) {
	kept := d.items[:0:0]
	for _, item := range d.items {
		if item.key != key {
			kept = append(kept, item)
		} else if item.id == "" && item.cancel != nil {
			item.cancel()
		} else if d.local != "" && item.id != "" {
			removeSessionFile(d.local, item.id)
		}
	}
	d.items, d.note = kept, ""
}

// sent takes off the attachments that went out; ones added meanwhile stay.
func (d *attachDraft) sent(ids []string) {
	gone := map[string]bool{}
	for _, id := range ids {
		gone[id] = true
	}
	kept := d.items[:0:0]
	for _, item := range d.items {
		if item.id == "" || !gone[item.id] {
			kept = append(kept, item)
		}
	}
	d.items, d.note = kept, ""
}

// take removes the attachments with these ids and returns them, for
// putBack should the send fail.
func (d *attachDraft) take(ids []string) []attachItem {
	gone := map[string]bool{}
	for _, id := range ids {
		gone[id] = true
	}
	var taken []attachItem
	for _, item := range d.items {
		if item.id != "" && gone[item.id] {
			taken = append(taken, item)
		}
	}
	d.sent(ids)
	return taken
}

// putBack returns attachments taken for a send that failed, ahead of any
// added since.
func (d *attachDraft) putBack(items []attachItem) {
	d.items = append(append([]attachItem(nil), items...), d.items...)
}

func imageName(name string) bool {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp":
		return true
	}
	return false
}

// addPath attaches a local file and starts its upload.
func (a *App) addPath(d *attachDraft, path string) {
	if !d.room() {
		return
	}
	name := filepath.Base(path)
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		d.note = keepM1Text("attachReadFailed", map[string]any{"name": name})
		return
	}
	// An empty file would only fail its upload and hold Send off. UU远程's
	// clipboard pastes an empty.uuremote_… placeholder and writes the real
	// file only where Finder pastes it (UURemoteServer watches FSEvents).
	if info.Size() == 0 {
		d.note = keepM1Text("attachEmptyFile", map[string]any{"name": name})
		if strings.HasPrefix(name, ".uuremote_") {
			d.note = keepM1Text("attachUUPlaceholder", nil)
		}
		return
	}
	item := attachItem{name: name, size: info.Size()}
	if imageName(name) && info.Size() <= thumbLimit {
		if data, err := os.ReadFile(path); err == nil {
			if bitmap, err := thumbnail(data); err == nil {
				item.thumb, item.image = bitmap, true
				item.load = func(context.Context) ([]byte, error) { return os.ReadFile(path) }
			}
		}
	}
	if d.local != "" {
		root := d.local
		a.upload(d, d.add(item), func(context.Context) (heyaapi.Attachment, error) {
			file, err := os.Open(path)
			if err != nil {
				return heyaapi.Attachment{}, err
			}
			defer file.Close()
			saved, err := saveSessionFile(root, name, file, time.Now())
			return heyaapi.Attachment{ID: saved}, err
		})
		return
	}
	a.upload(d, d.add(item), func(ctx context.Context) (heyaapi.Attachment, error) {
		return a.state.UploadFile(ctx, path, name)
	})
}

// addBytes attaches data held in memory, such as a pasted screenshot.
func (a *App) addBytes(d *attachDraft, name string, data []byte) {
	if !d.room() {
		return
	}
	item := attachItem{name: name, size: int64(len(data))}
	if bitmap, err := thumbnail(data); err == nil {
		item.thumb, item.image = bitmap, true
		item.load = func(context.Context) ([]byte, error) { return data, nil }
	}
	if d.local != "" {
		root := d.local
		a.upload(d, d.add(item), func(context.Context) (heyaapi.Attachment, error) {
			saved, err := saveSessionFile(root, name, bytes.NewReader(data), time.Now())
			return heyaapi.Attachment{ID: saved}, err
		})
		return
	}
	a.upload(d, d.add(item), func(ctx context.Context) (heyaapi.Attachment, error) {
		return a.state.UploadBytes(ctx, name, data)
	})
}

// uploadWaits are the pauses before trying again by itself when heya could not
// be reached: a restart of heya takes about ten seconds, and a screenshot
// pasted then failed with Retry the owner did not find.
var uploadWaits = []time.Duration{2 * time.Second, 4 * time.Second, 8 * time.Second}

// upload starts (or, after a failure, restarts) one attachment's upload.
func (a *App) upload(d *attachDraft, key int, send func(context.Context) (heyaapi.Attachment, error)) {
	ctx, cancel := context.WithCancel(a.context())
	d.update(key, func(item *attachItem) { item.send, item.cancel, item.err = send, cancel, "" })
	a.run(func() {
		uploaded, err := send(ctx)
		for _, wait := range uploadWaits {
			if err == nil || !appstate.Unreachable(err) {
				break
			}
			select {
			case <-ctx.Done():
				err = ctx.Err()
			case <-time.After(wait):
				uploaded, err = send(ctx)
			}
		}
		cancel()
		if errors.Is(err, context.Canceled) {
			return // removed, or the app is closing
		}
		a.uiUpdate(func() {
			d.update(key, func(item *attachItem) {
				if err != nil {
					if errors.Is(err, errSessionFileTooLarge) {
						item.err = keepM1Text("sessionFilesTooLarge", nil)
					} else {
						item.err = err.Error()
					}
					return
				}
				item.id = uploaded.ID
			})
		})
	})
}

// restore puts a withdrawn message's attachments back, already uploaded.
func (a *App) restore(d *attachDraft, withdrawn heyaapi.Withdrawn) {
	for _, id := range withdrawn.Attachments {
		load := func(ctx context.Context) ([]byte, error) { return a.state.DownloadAttachment(ctx, id) }
		key := d.add(attachItem{name: "", image: true, id: id, load: load})
		ctx := a.context()
		a.run(func() {
			data, err := load(ctx)
			if err != nil {
				return
			}
			bitmap, err := queuedThumbnail(data)
			if err != nil {
				return
			}
			a.uiUpdate(func() { d.update(key, func(item *attachItem) { item.thumb = bitmap }) })
		})
	}
	for _, file := range withdrawn.Files {
		d.add(attachItem{name: file.Name, size: file.Size, id: file.ID})
	}
}

// pasted takes a paste that has no text: files copied in Finder, or an image.
func (a *App) pasted(d *attachDraft) bool {
	if paths, err := mygo.Clipboard.ReadFiles(); err == nil && len(paths) > 0 {
		for _, path := range paths {
			a.addPath(d, path)
		}
		return true
	}
	if data := mygo.Clipboard.ReadImage(); len(data) > 0 {
		a.addBytes(d, "Pasted image.png", data)
		return true
	}
	return false
}

func (a *App) chooseFiles(d *attachDraft) {
	win := a.mainWindow()
	a.run(func() {
		paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: win, Title: locales.AttachChoose(), ButtonLabel: locales.AttachAttach(), Multiple: true})
		if err != nil || len(paths) == 0 {
			return
		}
		a.uiUpdate(func() {
			for _, path := range paths {
				a.addPath(d, path)
			}
		})
	})
}

func humanSize(n int64) string {
	switch {
	case n >= 1<<30:
		return fmt.Sprintf("%.1f GB", float64(n)/(1<<30))
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%d KB", n/(1<<10))
	}
	return fmt.Sprintf("%d B", n)
}

// attachStrip shows the attachments over the text: thumbnails, or a file's
// name and size; failures say why on the spot. × shows on the corner while
// the pointer or the focus is on one (「鼠标移动上来有个关闭按钮，
// 移开就不用有」).
func (a *App) attachStrip(c *ui.Context, d *attachDraft) {
	if len(d.items) == 0 && d.note == "" {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).FillWidth().Gap(6).Padding(10, 12, 0, 12).Children(func() {
		ui.Row(c).Gap(10).Wrap().Children(func() {
			for _, item := range d.items {
				if item.name == "" {
					item.name = locales.AttachImage()
				}
				line := p.Line
				if item.err != "" {
					line = p.Danger
				}
				tile := ui.Row(c).Key(item.key).Gap(6).AlignItems(ui.Center)
				near := tile.Hovered() || tile.FocusWithin()
				tile.Children(func() {
					// box is what × sits on the corner of.
					box := ui.Column(c)
					if item.thumb != nil {
						box.Radius(kit.RadiusBox)
						if item.err != "" {
							box.Border(1.5, p.Danger)
						}
					} else {
						box.Gap(1).MaxWidth(180).Padding(6, 10).Radius(kit.RadiusControl).Border(1, line)
					}
					box.Children(func() {
						if item.thumb != nil {
							thumb := ui.ButtonBase(c).Label(locales.AttachView(item.name)).Radius(kit.RadiusBox)
							thumb.Children(func() { ui.Image(c, item.thumb).Size(56, 56).Fit(ui.Cover).Radius(kit.RadiusBox).Border(1, p.Line) })
							if thumb.Clicked() {
								a.showImages(d.images(item.key))
							}
						} else {
							ui.Text(c, item.name).FontSize(kit.FontBody).TextColor(p.Ink).SingleLine()
							if item.size > 0 {
								ui.Text(c, humanSize(item.size)).FontSize(kit.FontCaption).TextColor(p.Ink3)
							}
						}
						if near && kit.RemoveBadge(c).Label(locales.AttachRemove(item.name)).Tooltip(locales.CommonRemove()).Clicked() {
							d.remove(item.key)
						}
					})
					if item.id == "" && item.err == "" {
						a.spinner(c)
					}
					if item.err != "" && item.send != nil && kit.RetryButton(c).Label(locales.AttachRetry(item.name)).Clicked() {
						a.upload(d, item.key, item.send)
					}
				})
			}
		})
		for _, item := range d.items {
			if item.err != "" {
				ui.Text(c, item.name+": "+sayM1Text(item.err)).FontSize(kit.FontCaption).TextColor(p.Danger)
			}
		}
		if d.note != "" {
			ui.Text(c, sayM1Text(d.note)).FontSize(kit.FontCaption).TextColor(p.Danger)
		}
		// A queued message taken back can bring more than fit.
		if over := len(d.items) - maxAttachments; over > 0 {
			ui.Text(c, locales.AttachOverLimit(maxAttachments, over)).FontSize(kit.FontCaption).TextColor(p.Danger)
		}
	})
}

// imageMenu gives a picture a context menu whose Copy Image puts the picture
// itself on the clipboard.
func (a *App) imageMenu(c *ui.Context, e ui.Element, load func(context.Context) ([]byte, error)) {
	if load == nil {
		return
	}
	kit.MenuOn(c, e, func(m *kit.Menu) {
		if m.Item(locales.AttachCopyImage()).Chosen() {
			a.copyImage(load)
		}
	})
}

// copyImage reads the picture again at full size, off the main thread, and
// puts it on the clipboard as PNG; Copied shows by the box as for words.
func (a *App) copyImage(load func(context.Context) ([]byte, error)) {
	ctx := a.context()
	a.run(func() {
		data, err := load(ctx)
		if err == nil {
			data, err = pngData(data)
		}
		if err == nil {
			err = a.copyPNG(data)
		}
		if err != nil {
			a.log.Warn("copy image", "err", err)
			return
		}
		a.uiUpdate(func() { a.copiedAt = a.now() })
	})
}

// attachmentImages shows a message's images as thumbnails (// 「我发的图……我希望是预览」), fetched from heya once each; a click shows one
// large. Other files stay a line under the words.
func (a *App) attachmentImages(c *ui.Context, attachments []heyaapi.Attachment) {
	images := imageAttachments(attachments)
	if len(images) == 0 {
		return
	}
	// Tiles of one size, as on the phone:
	// one picture in its own shape, several cut to squares two to a row. The
	// grid is only as wide as its tiles, so they sit side by side at the left.
	ui.Grid(c).Columns(min(len(images), 2)).Gap(thumbGap).MaxWidth(thumbWidth).Children(func() {
		box := messageThumbBox(len(images))
		set := a.attachmentSet(images, box)
		for n, image := range set {
			w, h := thumbSize(image.bitmap, len(images))
			a.thumbTile(c, set, n, w, h, ui.Cover)
		}
	})
}

// reportImages is the pictures a task's report shows:
// screenshots to read, so each keeps its whole shape at one height, side by
// side from the left and wrapping when the row is full.
func (a *App) reportImages(c *ui.Context, attachments []heyaapi.Attachment) {
	images := imageAttachments(attachments)
	if len(images) == 0 {
		return
	}
	ui.Row(c).Gap(8).Wrap().Padding(4, 0, 0, 0).Children(func() {
		set := a.attachmentSet(images, reportImageBox)
		for n, image := range set {
			w, h := reportImageSize(image.bitmap)
			a.thumbTile(c, set, n, w, h, ui.Contain)
		}
	})
}

// reportImageSize is a report picture's tile: reportImageHeight high in its
// own shape (4:3 until loaded), at most twice as wide.
func reportImageSize(bitmap *ui.Bitmap) (float32, float32) {
	aspect := float32(4) / 3
	if bitmap != nil {
		if w, h := bitmap.Size(); w > 0 && h > 0 {
			aspect = float32(w) / float32(h)
		}
	}
	aspect = min(max(aspect, 0.4), 2)
	return float32(int(reportImageHeight*aspect + 0.5)), reportImageHeight
}

// attachmentThumb is the picture of one attachment in box (zero: a
// message's), loading it the first time.
func (a *App) attachmentThumb(attachment heyaapi.Attachment, box stdimage.Point) *sessionImage {
	key := thumbKey(attachment.ID, box)
	image := a.attachmentThumbs[key]
	if image == nil {
		id := attachment.ID
		image = &sessionImage{load: func(ctx context.Context) ([]byte, error) { return a.state.DownloadAttachment(ctx, id) }, box: box}
		a.attachmentThumbs[key] = image
		a.loadThumb(image)
	}
	return a.touch(image)
}

// attachmentSet is the pictures of attachments in box, shown together and
// stepped through large.
func (a *App) attachmentSet(attachments []heyaapi.Attachment, box stdimage.Point) []*sessionImage {
	set := make([]*sessionImage, len(attachments))
	for n, attachment := range attachments {
		set[n] = a.attachmentThumb(attachment, box)
	}
	return set
}

// thumbKey is where attachmentThumbs keeps an attachment's picture in box.
func thumbKey(id string, box stdimage.Point) string { return fmt.Sprintf("%s@%v", id, box) }

// thumbTile is one picture at w×h that opens big when clicked; a frame
// saying so while it loads or when it failed.
func (a *App) thumbTile(c *ui.Context, set []*sessionImage, n int, w, h float32, fit ui.Fit) {
	p := kit.Colors(c.Theme().Dark)
	image := set[n]
	if image.bitmap == nil {
		text, color := locales.AttachLoading(), p.Ink3
		if image.failed { // says it did not load, not just 「图片」
			text, color = locales.PreviewFailed(), p.Danger
		}
		ui.Column(c).Size(w, h).Justify(ui.Center).AlignItems(ui.Center).Padding(8).Radius(kit.RadiusBox).Border(1, p.Line).Children(func() {
			ui.Text(c, text).FontSize(kit.FontCaption).TextColor(color).TextAlign(ui.Center)
		})
		return
	}
	thumb := ui.ButtonBase(c).Label(locales.AttachViewImage(fmt.Sprint(n + 1))).Radius(kit.RadiusBox)
	bitmap := image.bitmap
	thumb.Children(func() { ui.Image(c, bitmap).Size(w, h).Fit(fit).Radius(kit.RadiusBox).Border(1, p.Line) })
	a.imageMenu(c, thumb, image.load)
	if thumb.Clicked() {
		a.openImage(set, n)
	}
}

// galleryPic is one picture of a timeline, and the box its tile keeps
// there (attachmentImages, reportImages).
type galleryPic struct {
	attachment heyaapi.Attachment
	box        stdimage.Point
}

// openImage shows set[n] large. Drawn in a timeline (App.gallery), ← →
// then step through every picture of it, not only those of its message
// (: one picture
// each in the owner's message and the report).
func (a *App) openImage(set []*sessionImage, n int) {
	if a.gallery != nil {
		all := a.galleryImages(a.gallery)
		for at, image := range all {
			if image == set[n] {
				a.showImages(all, at)
				return
			}
		}
	}
	a.showImages(set, n)
}

// galleryImages is the pictures of pics, those whose tiles were drawn as
// they are, the others to be read when stepped to; none is fetched here.
func (a *App) galleryImages(pics []galleryPic) []*sessionImage {
	set := make([]*sessionImage, len(pics))
	for n, pic := range pics {
		if image := a.attachmentThumbs[thumbKey(pic.attachment.ID, pic.box)]; image != nil {
			set[n] = image
			continue
		}
		id := pic.attachment.ID
		set[n] = &sessionImage{load: func(ctx context.Context) ([]byte, error) { return a.state.DownloadAttachment(ctx, id) }, box: pic.box}
	}
	return set
}

// messagePics is a message's pictures in the gallery, as attachmentImages
// draws them.
func messagePics(pics []galleryPic, attachments []heyaapi.Attachment) []galleryPic {
	images := imageAttachments(attachments)
	for _, attachment := range images {
		pics = append(pics, galleryPic{attachment, messageThumbBox(len(images))})
	}
	return pics
}

// reportPics is a report's pictures in the gallery, as reportImages draws
// them.
func reportPics(pics []galleryPic, attachments []heyaapi.Attachment) []galleryPic {
	for _, attachment := range imageAttachments(attachments) {
		pics = append(pics, galleryPic{attachment, reportImageBox})
	}
	return pics
}

// imageAttachments is those of attachments shown as pictures.
func imageAttachments(attachments []heyaapi.Attachment) []heyaapi.Attachment {
	var images []heyaapi.Attachment
	for _, attachment := range attachments {
		if attachment.Kind != "file" && attachment.ID != "" {
			images = append(images, attachment)
		}
	}
	return images
}

// ownerBubble is the owner's words in a sand bubble; pictures that came with
// them go at its top, so the two read as one message (「图和
// 文字最好是一个整体」). Pictures alone have no bubble.
func (a *App) ownerBubble(c *ui.Context, key, text string, p kit.Palette, attachments []heyaapi.Attachment) {
	images := imageAttachments(attachments)
	switch {
	case len(images) == 0 && text != "":
		a.textBlock(c, key, ui.Column(c).Padding(8, 12).Radius(kit.RadiusBox).Background(p.Sand).Border(1, p.Line), text, func() {
			ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.4).Pretty()
		})
	case text == "":
		a.attachmentImages(c, images)
	default:
		ui.Column(c).Padding(4).Radius(kit.RadiusBox).Background(p.Sand).Border(1, p.Line).Children(func() {
			a.attachmentImages(c, images)
			a.textBlock(c, key, ui.Column(c).Padding(6, 8, 4, 8).MaxWidth(thumbWidth), text, func() {
				ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.4).Pretty()
			})
		})
	}
}

const (
	thumbWidth        float32 = 240
	thumbGap          float32 = 4
	reportImageHeight float32 = 240
)

// messageThumbBox is the box (X 0: its shorter side, Y) a message's
// picture keeps among count: twice its tile's shorter side, for a Retina
// screen, as its tile crops it (thumbSize); at most messageThumbPixels.
func messageThumbBox(count int) stdimage.Point {
	if count > 1 {
		return stdimage.Pt(0, int(thumbWidth-thumbGap)) // squares half as wide
	}
	return stdimage.Pt(0, int(thumbWidth)*2)
}

// messageThumbPixels bounds a message picture's thumbnail, some 3 MiB: a
// long screenshot keeps the rows of its tile, not all of it.
const messageThumbPixels = 480 * 1600

// reportImageBox is the pixels a report picture keeps: twice its tile at
// the widest, 2:1.
var reportImageBox = stdimage.Pt(int(reportImageHeight)*4, int(reportImageHeight)*2)

// thumbSize is a picture's tile: in a message's several, a square half as
// wide; alone, its own shape between 9:16 and 2:1 (4:3 until loaded), at
// most thumbWidth wide and 320 high.
func thumbSize(bitmap *ui.Bitmap, count int) (float32, float32) {
	if count > 1 {
		side := (thumbWidth - thumbGap) / 2
		return side, side
	}
	aspect := float32(4) / 3
	if bitmap != nil {
		if w, h := bitmap.Size(); w > 0 && h > 0 {
			aspect = float32(w) / float32(h)
		}
	}
	aspect = min(max(aspect, 9.0/16), 2)
	h := min(320, thumbWidth/aspect)
	return float32(int(h*aspect + 0.5)), float32(int(h + 0.5))
}

// withAttachments adds what went with a message under its words: each file's
// name and size, and how many images (or, while sending, attachments).
func withAttachments(text string, images int, files []heyaapi.FileInfo, pending ...int) string {
	lines := []string{}
	if strings.TrimSpace(text) != "" {
		lines = append(lines, text)
	}
	for _, file := range files {
		lines = append(lines, "📎 "+file.Name+" · "+humanSize(file.Size))
	}
	if images > 0 {
		lines = append(lines, "🖼 "+locales.AttachImages(images))
	}
	for _, n := range pending {
		if n > 0 {
			lines = append(lines, "📎 "+locales.AttachAttachments(n))
		}
	}
	return strings.Join(lines, "\n")
}

// sentFrom takes what went out off a box: the words if they are still the
// ones sent, and the attachments sent. Anything typed or added while the
// message was on its way stays.
func (a *App) sentFrom(draft *string, text string, ids []string) {
	if draft == nil {
		return
	}
	if strings.TrimSpace(*draft) == strings.TrimSpace(text) {
		*draft = ""
	}
	a.attachFor(draft).sent(ids)
}
