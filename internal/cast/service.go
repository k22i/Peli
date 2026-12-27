package cast

// Service is the bound API.
type Service struct {
	cfg Config
}

// NewService returns a Service; nothing is looked for until Look.
func NewService(cfg Config) *Service { return &Service{cfg: cfg} }

// Look starts or stops looking for devices. EventDevices follows each change.
func (s *Service) Look(on bool) error { return fail(CodeUnsupported) }

// Devices is what's been found so far.
func (s *Service) Devices() Devices { return Devices{Devices: []Device{}} }

// Supports says whether kind can play media.
func (s *Service) Supports(kind string, media Media) Support {
	return Support{Reason: CodeUnsupported}
}

// Play casts media to the device, replacing what it plays. For AirPlay it
// shows the system's picker, and plays once one is picked.
func (s *Service) Play(deviceID string, media Media) error { return fail(CodeUnsupported) }

// State is what the TV is doing now.
func (s *Service) State() State { return State{Status: StatusIdle, Volume: 1} }

// Resume, Pause, Seek, SetVolume and SetMuted control the TV.
func (s *Service) Resume() error              { return fail(CodeUnsupported) }
func (s *Service) Pause() error               { return fail(CodeUnsupported) }
func (s *Service) Seek(to float64) error      { return fail(CodeUnsupported) }
func (s *Service) SetVolume(to float64) error { return fail(CodeUnsupported) }
func (s *Service) SetMuted(on bool) error     { return fail(CodeUnsupported) }

// Stop ends casting.
func (s *Service) Stop() error { return nil }
