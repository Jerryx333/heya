package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	"image/png"
	"math"

	"github.com/egoist/mygo/ui"
	xdraw "golang.org/x/image/draw"
)

// thumbW and thumbH bound the pixels a thumbnail keeps: twice the 220×160
// a pasted image and a draft's show it at, for a Retina screen. A
// message's attachments keep more (messageThumbShort).
const thumbW, thumbH = 440, 320

// thumbSlot lets one picture decode at a time off the main thread: a
// screenshot is some 20 MB while it decodes, and a session opening with
// eight did them all at once.
var thumbSlot = make(chan struct{}, 1)

// queuedThumbnail is thumbnail for the loaders off the main thread, which
// wait their turn; a paste or a drop on the main thread decodes at once
// rather than wait behind them.
func queuedThumbnail(data []byte) (*ui.Bitmap, error) {
	return queuedThumbnailIn(data, thumbW, thumbH)
}

// queuedThumbnailIn is queuedThumbnail for a box other than a message's.
func queuedThumbnailIn(data []byte, boxW, boxH int) (*ui.Bitmap, error) {
	thumbSlot <- struct{}{}
	defer func() { <-thumbSlot }()
	return thumbnailIn(data, boxW, boxH)
}

// queuedThumbnailShort is thumbnailShort for the loaders, in turn.
func queuedThumbnailShort(data []byte, short, maxPixels int) (*ui.Bitmap, error) {
	thumbSlot <- struct{}{}
	defer func() { <-thumbSlot }()
	return thumbnailShort(data, short, maxPixels)
}

// thumbnail decodes a picture to a bitmap no larger than a thumbnail shows,
// upright as a JPEG's EXIF says, as DecodeBitmap would. The bitmap keeps
// only those pixels: one DecodeBitmap made keeps the file and decodes it
// again at full size, some 26 MB for a screenshot, whenever the window had
// let its textures go after a quiet moment. The picture shows large
// from the file read again (App.showImage).
func thumbnail(data []byte) (*ui.Bitmap, error) {
	return thumbnailIn(data, thumbW, thumbH)
}

// thumbnailIn is thumbnail no larger than boxW×boxH pixels.
func thumbnailIn(data []byte, boxW, boxH int) (*ui.Bitmap, error) {
	return decodeThumb(data, func(w, h int) float64 {
		return min(1, float64(boxW)/float64(w), float64(boxH)/float64(h))
	})
}

// thumbnailShort is a thumbnail whose shorter side keeps short pixels, for
// a tile that crops the picture to fill it (ui.Cover): fit in a box, a
// wide one kept too few rows for its tile and showed blurred (// 「有时候图都很模糊」). Past maxPixels, a very long picture
// keeps fewer.
func thumbnailShort(data []byte, short, maxPixels int) (*ui.Bitmap, error) {
	return decodeThumb(data, func(w, h int) float64 {
		scale := float64(short) / float64(min(w, h))
		if pixels := float64(w) * float64(h) * scale * scale; pixels > float64(maxPixels) {
			scale *= math.Sqrt(float64(maxPixels) / pixels)
		}
		return min(1, scale)
	})
}

// decodeThumb decodes data and keeps it at the scale scaleFor gives its
// upright size, as DecodeBitmap would turn it.
func decodeThumb(data []byte, scaleFor func(w, h int) float64) (*ui.Bitmap, error) {
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	o := jpegOrientation(data)
	src := img.Bounds()
	if src.Empty() {
		return nil, errors.New("empty picture")
	}
	uw, uh := src.Dx(), src.Dy()
	if o >= 5 {
		uw, uh = uh, uw
	}
	scale := scaleFor(uw, uh)
	w, h := max(1, int(float64(src.Dx())*scale+0.5)), max(1, int(float64(src.Dy())*scale+0.5))
	// Halving averages four pixels into one, little work and memory where
	// a filter over the whole picture at once took more than the picture;
	// the last step makes the size.
	for src.Dx()/2 >= w && src.Dy()/2 >= h {
		half := image.NewRGBA(image.Rect(0, 0, src.Dx()/2, src.Dy()/2))
		xdraw.ApproxBiLinear.Scale(half, half.Rect, img, src, xdraw.Src, nil)
		img, src = half, half.Rect
	}
	small := image.NewRGBA(image.Rect(0, 0, w, h))
	xdraw.ApproxBiLinear.Scale(small, small.Rect, img, src, xdraw.Src, nil)
	return ui.NewBitmap(upright(small, o)), nil
}

// jpegOrientation is a JPEG's EXIF orientation, 1 to 8, or 1 for a
// picture that has none.
func jpegOrientation(data []byte) int {
	if len(data) < 4 || data[0] != 0xff || data[1] != 0xd8 {
		return 1
	}
	for i := 2; i+4 <= len(data); {
		marker, size := data[i+1], int(binary.BigEndian.Uint16(data[i+2:]))
		// The pixels start at SOS (0xda): EXIF comes before them.
		if data[i] != 0xff || marker == 0xda || size < 2 || i+2+size > len(data) {
			return 1
		}
		segment := data[i+4 : i+2+size]
		if marker == 0xe1 && len(segment) > 14 && string(segment[:6]) == "Exif\x00\x00" {
			return tiffOrientation(segment[6:])
		}
		i += 2 + size
	}
	return 1
}

// tiffOrientation is the Orientation tag (0x0112, a SHORT) of the first IFD
// of EXIF's TIFF data, or 1.
func tiffOrientation(t []byte) int {
	var order binary.ByteOrder
	switch string(t[:2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return 1
	}
	ifd := int(order.Uint32(t[4:]))
	if ifd < 8 || ifd+2 > len(t) {
		return 1
	}
	n := int(order.Uint16(t[ifd:]))
	for e := ifd + 2; e+12 <= len(t) && n > 0; e, n = e+12, n-1 {
		if order.Uint16(t[e:]) == 0x0112 && order.Uint16(t[e+2:]) == 3 {
			if o := int(order.Uint16(t[e+8:])); o >= 1 && o <= 8 {
				return o
			}
			return 1
		}
	}
	return 1
}

// upright turns and flips img as EXIF orientation o says it is to show.
func upright(img *image.RGBA, o int) *image.RGBA {
	if o <= 1 || o > 8 {
		return img
	}
	w, h := img.Rect.Dx(), img.Rect.Dy()
	dw, dh := w, h
	if o >= 5 {
		dw, dh = h, w
	}
	out := image.NewRGBA(image.Rect(0, 0, dw, dh))
	for y := range dh {
		for x := range dw {
			var sx, sy int
			switch o {
			case 2:
				sx, sy = w-1-x, y
			case 3:
				sx, sy = w-1-x, h-1-y
			case 4:
				sx, sy = x, h-1-y
			case 5:
				sx, sy = y, x
			case 6:
				sx, sy = y, h-1-x
			case 7:
				sx, sy = w-1-y, h-1-x
			case 8:
				sx, sy = w-1-y, x
			}
			copy(out.Pix[out.PixOffset(x, y):out.PixOffset(x, y)+4], img.Pix[img.PixOffset(sx, sy):])
		}
	}
	return out
}

// pngData is a picture as PNG for the clipboard: a PNG as it is, anything
// else decoded, turned upright as a JPEG's EXIF says, and encoded.
func pngData(data []byte) ([]byte, error) {
	if bytes.HasPrefix(data, []byte("\x89PNG\r\n\x1a\n")) {
		return data, nil
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	rgba := image.NewRGBA(image.Rect(0, 0, img.Bounds().Dx(), img.Bounds().Dy()))
	xdraw.Draw(rgba, rgba.Rect, img, img.Bounds().Min, xdraw.Src)
	var out bytes.Buffer
	if err := png.Encode(&out, upright(rgba, jpegOrientation(data))); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}
