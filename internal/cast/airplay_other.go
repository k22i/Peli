//go:build !darwin || !cgo

package cast

// newAirPlay returns nil: only Apple's systems have AirPlay.
func newAirPlay(string) receiver { return nil }
