package report

import "syscall"

// System is the system's version, as "macOS 26.4 (25E246)", and the Mac's
// model, as "Mac16,8"; what cannot be read is "".
func System() (system, model string) {
	version, _ := syscall.Sysctl("kern.osproductversion")
	build, _ := syscall.Sysctl("kern.osversion")
	model, _ = syscall.Sysctl("hw.model")
	if version != "" {
		system = "macOS " + version
		if build != "" {
			system += " (" + build + ")"
		}
	}
	return system, model
}
