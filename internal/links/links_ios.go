//go:build ios

package links

import "C"

// peliOpenURL is a URL iOS opened Peli with: build/ios/main.m's scene
// delegate calls it, for the launch itself and for a running app.
//
//export peliOpenURL
func peliOpenURL(url *C.char) {
	Open(C.GoString(url))
}
