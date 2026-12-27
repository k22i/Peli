//go:build darwin

// One AVPlayer with no layer of its own: its picture only ever shows on the
// AirPlay receiver picked in the system's picker. What it does is passed to Go
// as it is; airplay.go decides what it means.

#include <math.h>
#include "airplay.h"

static NSString *const kExternal = @"externalPlaybackActive";
static NSString *const kControl = @"timeControlStatus";
static NSString *const kItemStatus = @"currentItem.status";
static NSString *const kItemDuration = @"currentItem.duration";

@interface PeliAirPlay : NSObject <AVRoutePickerViewDelegate>
@property(nonatomic) long long session;
@property(nonatomic, strong) AVPlayer *player;
@property(nonatomic, strong) AVRoutePickerView *picker;
@property(nonatomic, strong) id clock;
@property(nonatomic, strong) NSError *failure; // playing to the end failed
@end

static PeliAirPlay *current;

@implementation PeliAirPlay

- (instancetype)initWithSession:(long long)session url:(NSURL *)url {
	if (!(self = [super init])) return nil;
	_session = session;
	_player = [AVPlayer playerWithPlayerItem:[AVPlayerItem playerItemWithURL:url]];
	_player.allowsExternalPlayback = YES;
#if TARGET_OS_IPHONE
	// With screen mirroring on, send the video itself and not the mirror.
	_player.usesExternalPlaybackWhileExternalScreenIsActive = YES;
#endif
	for (NSString *path in @[ kExternal, kControl, kItemStatus, kItemDuration ])
		[_player addObserver:self forKeyPath:path options:0 context:NULL];
	__weak PeliAirPlay *weak = self;
	_clock = [_player addPeriodicTimeObserverForInterval:CMTimeMakeWithSeconds(1, 600)
	                                               queue:dispatch_get_main_queue()
	                                          usingBlock:^(CMTime time) { [weak sample]; }];
	NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
	[nc addObserver:self selector:@selector(ended:) name:AVPlayerItemDidPlayToEndTimeNotification
	         object:_player.currentItem];
	[nc addObserver:self selector:@selector(failedToEnd:) name:AVPlayerItemFailedToPlayToEndTimeNotification
	         object:_player.currentItem];
	return self;
}

- (void)close {
	[NSNotificationCenter.defaultCenter removeObserver:self];
	for (NSString *path in @[ kExternal, kControl, kItemStatus, kItemDuration ])
		[_player removeObserver:self forKeyPath:path];
	[_player removeTimeObserver:_clock];
	_clock = nil;
	[_player pause];
	[_player replaceCurrentItemWithPlayerItem:nil];
	_player = nil;
	[self removePicker];
}

- (void)removePicker {
	_picker.delegate = nil;
	[_picker removeFromSuperview];
	_picker = nil;
}

- (void)showPicker {
	PeliView *host = peliAirPlayHost();
	if (!host) {
		[self event:PELI_AIRPLAY_NO_WINDOW];
		return;
	}
	// In the middle, which is where the popover of an iPad or a Mac opens.
	CGRect frame = CGRectMake(CGRectGetMidX(host.bounds) - 22, CGRectGetMidY(host.bounds) - 22, 44, 44);
	_picker = [[AVRoutePickerView alloc] initWithFrame:frame];
	_picker.delegate = self;
	peliAirPlayPreparePicker(_picker, _player);
	[host addSubview:_picker];
	// Once it is laid out, press it.
	AVRoutePickerView *picker = _picker;
	dispatch_async(dispatch_get_main_queue(), ^{
		if (picker.superview) peliAirPlayPress(picker);
	});
}

- (void)event:(int)kind {
	AVPlayerItem *item = _player.currentItem;
	double position = CMTimeGetSeconds(_player.currentTime);
	double duration = item ? CMTimeGetSeconds(item.duration) : 0;
	NSError *error = _failure ?: item.error;
	peliAirPlayEvent(_session, kind, _player.externalPlaybackActive,
	                 (int)(_failure ? AVPlayerItemStatusFailed : item.status),
	                 (int)_player.timeControlStatus,
	                 isfinite(position) ? position : 0, isfinite(duration) ? duration : 0,
	                 (char *)error.domain.UTF8String,
	                 (long)error.code);
}

- (void)sample { [self event:PELI_AIRPLAY_SAMPLE]; }

// KVO and the item's notifications can arrive on any thread.
- (void)onMain:(void (^)(PeliAirPlay *))work {
	dispatch_async(dispatch_get_main_queue(), ^{
		if (current == self) work(self);
	});
}

- (void)observeValueForKeyPath:(NSString *)path ofObject:(id)object
                        change:(NSDictionary *)change context:(void *)context {
	[self onMain:^(PeliAirPlay *me) { [me sample]; }];
}

- (void)ended:(NSNotification *)note {
	[self onMain:^(PeliAirPlay *me) { [me event:PELI_AIRPLAY_ENDED]; }];
}

- (void)failedToEnd:(NSNotification *)note {
	NSError *error = note.userInfo[AVPlayerItemFailedToPlayToEndTimeErrorKey];
	[self onMain:^(PeliAirPlay *me) {
		me.failure = error ?: [NSError errorWithDomain:AVFoundationErrorDomain code:AVErrorUnknown userInfo:nil];
		[me sample];
	}];
}

- (void)routePickerViewWillBeginPresentingRoutes:(AVRoutePickerView *)view {
	[self event:PELI_AIRPLAY_PICKER_OPENED];
}

- (void)routePickerViewDidEndPresentingRoutes:(AVRoutePickerView *)view {
	[self removePicker];
	[self event:PELI_AIRPLAY_PICKER_CLOSED];
}

@end

static void closeCurrent(void) {
	[current close];
	current = nil;
}

// with runs work on the main queue for the player named id, if it still is.
static void with(long long session, void (^work)(PeliAirPlay *)) {
	dispatch_async(dispatch_get_main_queue(), ^{
		if (current && current.session == session) work(current);
	});
}

void peli_airplay_load(long long session, const char *address) {
	NSString *text = [NSString stringWithUTF8String:address];
	dispatch_async(dispatch_get_main_queue(), ^{
		if (current) {
			closeCurrent();
			peliAirPlayEndAudio();
		}
		NSURL *url = text ? [NSURL URLWithString:text] : nil;
		if (!url) {
			peliAirPlayEvent(session, PELI_AIRPLAY_NO_WINDOW, 0, 0, 0, 0, 0, NULL, 0);
			return;
		}
		peliAirPlayBeginAudio();
		current = [[PeliAirPlay alloc] initWithSession:session url:url];
		[current showPicker];
	});
}

void peli_airplay_release(long long session) {
	with(session, ^(PeliAirPlay *a) {
		closeCurrent();
		peliAirPlayEndAudio();
	});
}

void peli_airplay_play(long long session) {
	with(session, ^(PeliAirPlay *a) { [a.player play]; });
}

void peli_airplay_pause(long long session) {
	with(session, ^(PeliAirPlay *a) { [a.player pause]; });
}

void peli_airplay_seek(long long session, double to) {
	with(session, ^(PeliAirPlay *a) {
		[a.player seekToTime:CMTimeMakeWithSeconds(to, 600)
		     toleranceBefore:kCMTimeZero
		      toleranceAfter:kCMTimeZero];
	});
}

void peli_airplay_volume(long long session, double to) {
	with(session, ^(PeliAirPlay *a) { a.player.volume = (float)to; });
}

void peli_airplay_muted(long long session, int on) {
	with(session, ^(PeliAirPlay *a) { a.player.muted = on != 0; });
}
