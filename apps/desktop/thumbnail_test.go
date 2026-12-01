package main

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"testing"
	"time"
)

// TestThumbnailSize: a screenshot keeps the thumbnail's pixels, its shape
// kept; a picture smaller than that keeps its own size.
func TestThumbnailSize(t *testing.T) {
	for _, tc := range []struct{ w, h, wantW, wantH int }{
		{2880, 1800, 440, 275},
		{1200, 2400, 160, 320},
		{300, 200, 300, 200},
	} {
		var data bytes.Buffer
		if err := png.Encode(&data, image.NewNRGBA(image.Rect(0, 0, tc.w, tc.h))); err != nil {
			t.Fatal(err)
		}
		start := time.Now()
		bitmap, err := thumbnail(data.Bytes())
		if err != nil {
			t.Fatal(err)
		}
		if w, h := bitmap.Size(); w != tc.wantW || h != tc.wantH {
			t.Errorf("%d×%d: thumbnail %d×%d, want %d×%d", tc.w, tc.h, w, h, tc.wantW, tc.wantH)
		}
		t.Logf("%d×%d in %v", tc.w, tc.h, time.Since(start))
	}
	if _, err := thumbnail([]byte("not a picture")); err == nil {
		t.Error("decoded garbage")
	}
}

// TestThumbnailUpright: a photo shows as its camera held it, as
// DecodeBitmap shows it: EXIF 6 is a quarter turn clockwise.
func TestThumbnailUpright(t *testing.T) {
	red, blue := color.RGBA{255, 0, 0, 255}, color.RGBA{0, 0, 255, 255}
	stored := image.NewRGBA(image.Rect(0, 0, 40, 20))
	for y := range 20 {
		for x := range 40 {
			stored.Set(x, y, map[bool]color.RGBA{true: red, false: blue}[x < 20])
		}
	}
	var data bytes.Buffer
	if err := jpeg.Encode(&data, stored, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	photo := withOrientation(data.Bytes(), 6)
	if o := jpegOrientation(photo); o != 6 {
		t.Fatalf("orientation %d, want 6", o)
	}
	if o := jpegOrientation(data.Bytes()); o != 1 {
		t.Fatalf("no EXIF read as %d", o)
	}
	bitmap, err := thumbnail(photo)
	if err != nil {
		t.Fatal(err)
	}
	if w, h := bitmap.Size(); w != 20 || h != 40 {
		t.Fatalf("turned %d×%d, want 20×40", w, h)
	}
	// The left half, red, is on top once turned.
	turned := upright(stored, 6)
	if top, bottom := turned.RGBAAt(10, 5), turned.RGBAAt(10, 35); top != red || bottom != blue {
		t.Fatalf("top %v bottom %v", top, bottom)
	}
	for o := 1; o <= 8; o++ {
		w, h := upright(stored, o).Rect.Dx(), upright(stored, o).Rect.Dy()
		if (o >= 5) != (w == 20 && h == 40) {
			t.Errorf("orientation %d: %d×%d", o, w, h)
		}
	}
}

// withOrientation puts an EXIF segment saying orientation o after a JPEG's
// start.
func withOrientation(jpg []byte, o byte) []byte {
	tiff := []byte{'M', 'M', 0, 42, 0, 0, 0, 8, // big-endian, the IFD at 8
		0, 1, // one entry: Orientation, a SHORT, one of it
		0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0,
		0, 0, 0, 0} // no next IFD
	payload := append([]byte("Exif\x00\x00"), tiff...)
	segment := append([]byte{0xff, 0xe1, 0, byte(len(payload) + 2)}, payload...)
	out := append([]byte{}, jpg[:2]...)
	out = append(out, segment...)
	return append(out, jpg[2:]...)
}
