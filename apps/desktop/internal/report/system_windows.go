package report

import (
	"fmt"
	"syscall"
	"unsafe"
)

// RtlGetVersion supplies the actual version even without an application manifest.
func System() (system, model string) {
	var version struct {
		size, major, minor, build, platform uint32
		servicePack                         [128]uint16
	}
	version.size = uint32(unsafe.Sizeof(version))
	query := syscall.NewLazyDLL("ntdll.dll").NewProc("RtlGetVersion")
	if query.Find() == nil {
		status, _, _ := query.Call(uintptr(unsafe.Pointer(&version)))
		if status == 0 {
			system = fmt.Sprintf("Windows %d.%d (%d)", version.major, version.minor, version.build)
		}
	}
	// Hardware model collection needs a Windows system inventory query.
	return system, ""
}
