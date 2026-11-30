package english

import (
	"embed"
	"fmt"
	"sync"

	"github.com/egoist/mygo/ui"
)

// The typing cat's five faces: the half-length black cat the boss
// approved in the web sample, the sample's own
// transparent busts, unchanged. The sample scaled them from its 1254 wide
// originals to 512; the files here are those 512 ones, so the drawing and the
// sample share one set of measurements.
//
//go:embed catart/bust-base.png catart/bust-blink.png catart/bust-happy.png catart/bust-surprised.png catart/bust-sleep.png
var catArtFS embed.FS

// catFace is which of the five pictures the cat shows.
type catFace int

const (
	catFaceBase catFace = iota
	catFaceBlink
	catFaceHappy
	catFaceSurprised
	catFaceSleep
)

var catArt = map[catFace]string{
	catFaceBase:      "catart/bust-base.png",
	catFaceBlink:     "catart/bust-blink.png",
	catFaceHappy:     "catart/bust-happy.png",
	catFaceSurprised: "catart/bust-surprised.png",
	catFaceSleep:     "catart/bust-sleep.png",
}

// catBitmaps decodes the faces once, on the first frame that draws the cat: the
// decode is not free, and most pages never show one while it's off.
var catBitmaps = struct {
	sync.Once
	m   map[catFace]*ui.Bitmap
	err error
}{}

func catFaceBitmap(f catFace) *ui.Bitmap {
	catBitmaps.Do(func() {
		catBitmaps.m = make(map[catFace]*ui.Bitmap, len(catArt))
		for face, name := range catArt {
			data, err := catArtFS.ReadFile(name)
			if err != nil {
				catBitmaps.err = err
				return
			}
			b, err := ui.DecodeBitmap(data)
			if err != nil {
				catBitmaps.err = fmt.Errorf("%s: %w", name, err)
				return
			}
			catBitmaps.m[face] = b
		}
	})
	return catBitmaps.m[f]
}
