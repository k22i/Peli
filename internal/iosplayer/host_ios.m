//go:build ios

// The video host: libmpv's render API on OpenGL ES, drawn in a CAEAGLLayer
// view that sits BEHIND Wails' WKWebView (ADR-0055). The webview is made
// transparent while the host is attached, so the page's controls float over
// the picture. Productionised from spikes/ios-libmpv/mpvview_ios.m.
//
//   WailsViewController.view
//     ├─ PeliVideoView   (CAEAGLLayer)      ← inserted at index 0, full screen
//     └─ WKWebView       (clear background) ← Wails' own, inside the safe area

#define GLES_SILENCE_DEPRECATION 1
#import <UIKit/UIKit.h>
#import <AVFoundation/AVFoundation.h>
#import <AVKit/AVKit.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <MediaAccessibility/MediaAccessibility.h>
#import <MediaPlayer/MediaPlayer.h>
#import <objc/runtime.h>
#import <OpenGLES/EAGL.h>
#import <OpenGLES/EAGLDrawable.h>
#import <OpenGLES/ES3/gl.h>
#import <QuartzCore/QuartzCore.h>
#import <Metal/Metal.h>
#include <dlfcn.h>
#include <stdatomic.h>
#include <mach/mach.h>
#include <mpv/client.h>
#include <mpv/render_gl.h>
#include "host_ios.h"

static mpv_render_context *g_rctx;

@interface PeliVideoView : UIView
@property(nonatomic, strong) EAGLContext *glctx;
@property(nonatomic, strong) dispatch_queue_t rq;
@property(nonatomic) GLuint fbo, rbo;
@property(nonatomic) GLint w, h;
- (void)requestDraw;
- (void)teardown;
- (void)releaseGL;
- (void)park;
- (void)unpark;
- (void)releaseDrawable;
- (double)setSmooth:(BOOL)on;
@end

@implementation PeliVideoView {
	_Atomic int _needsResize, _pending, _background;
	id _bgObs, _fgObs;
	CADisplayLink *_displayLink;
	BOOL _smooth;
}

+ (Class)layerClass { return [CAEAGLLayer class]; }

- (instancetype)initWithFrame:(CGRect)f {
	if (!(self = [super initWithFrame:f])) return nil;
	self.backgroundColor = UIColor.blackColor;
	self.userInteractionEnabled = NO; // touches go to the webview above
	CAEAGLLayer *l = (CAEAGLLayer *)self.layer;
	l.opaque = YES;
	// PELI_VIDEO_SCALE=1: a drawable at 1x, for the simulator, where GLES runs
	// in software and a 3x iPhone drawable draws about one frame a second.
	l.contentsScale = getenv("PELI_VIDEO_SCALE") && *getenv("PELI_VIDEO_SCALE") ? atof(getenv("PELI_VIDEO_SCALE")) : UIScreen.mainScreen.scale;
	l.drawableProperties = @{kEAGLDrawablePropertyRetainedBacking: @NO,
	                         kEAGLDrawablePropertyColorFormat: kEAGLColorFormatRGBA8};
	dispatch_queue_attr_t attr = dispatch_queue_attr_make_with_autorelease_frequency(
		DISPATCH_QUEUE_SERIAL, DISPATCH_AUTORELEASE_FREQUENCY_WORK_ITEM);
	_rq = dispatch_queue_create("peli.mpv.render", attr);
	atomic_store(&_needsResize, 1);
	NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
	__weak PeliVideoView *weak = self;
	// iOS kills an app that issues OpenGL ES commands once it is in the
	// background (gpus_ReturnNotPermittedKillClient). The earliest warning is
	// WillResignActive, which comes before DidEnterBackground on the way out:
	// the renderer is parked there, synchronously, so the last draw has been
	// presented and no command is queued by the time the app leaves the screen
	// (ADR-0059). It restarts on DidBecomeActive. The simulator doesn't enforce
	// the rule, so this is by design and unverified on a device.
	_bgObs = [nc addObserverForName:UIApplicationWillResignActiveNotification object:nil queue:nil
	                     usingBlock:^(NSNotification *n) { [weak park]; }];
	_fgObs = [nc addObserverForName:UIApplicationDidBecomeActiveNotification object:nil queue:nil
	                     usingBlock:^(NSNotification *n) { [weak unpark]; }];
	return self;
}

// park stops all GL work and returns once the render queue is idle. Safe on
// any thread but the render queue, and to repeat.
- (void)park {
	atomic_store(&_background, 1);
	if (_displayLink) {
		dispatch_async(dispatch_get_main_queue(), ^{ self->_displayLink.paused = YES; });
	}
	dispatch_sync(_rq, ^{
		if (self->_glctx) [EAGLContext setCurrentContext:self->_glctx];
		glFinish();
	});
}

// releaseDrawable detaches the CAEAGLLayer storage while parked in the
// background, returning ~35-66 MiB of drawable surfaces until unpark redraws.
- (void)releaseDrawable {
	if (!atomic_load(&_background)) return;
	dispatch_sync(_rq, ^{
		if (!atomic_load(&self->_background) || !self->_glctx || !self->_rbo) return;
		[EAGLContext setCurrentContext:self->_glctx];
		glBindRenderbuffer(GL_RENDERBUFFER, self->_rbo);
		[self->_glctx renderbufferStorage:GL_RENDERBUFFER fromDrawable:nil];
		self->_w = self->_h = 0;
		atomic_store(&self->_needsResize, 1);
		glFinish();
	});
}

- (void)unpark {
	if (!atomic_exchange(&_background, 0)) return;
	if (_displayLink && _smooth) {
		dispatch_async(dispatch_get_main_queue(), ^{ self->_displayLink.paused = NO; });
	}
	// Draw the frame on screen again even if mpv has no new one (paused).
	atomic_store(&_needsResize, 1);
	[self requestDraw];
}

- (void)onDisplayLink:(CADisplayLink *)link {
	if (!atomic_load(&_background)) [self requestDraw];
}

- (double)setSmooth:(BOOL)on { // main thread
	_smooth = on;
	if (on) {
		if (!_displayLink) {
			_displayLink = [CADisplayLink displayLinkWithTarget:self selector:@selector(onDisplayLink:)];
			[_displayLink addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
		}
		_displayLink.paused = atomic_load(&_background) != 0;
		NSInteger fps = self.window.windowScene.screen.maximumFramesPerSecond;
		if (fps <= 0) fps = UIScreen.mainScreen.maximumFramesPerSecond;
		return fps > 0 ? (double)fps : 60.0;
	}
	if (_displayLink) {
		[_displayLink invalidate];
		_displayLink = nil;
	}
	return 0;
}

- (void)layoutSubviews {
	[super layoutSubviews];
	if (!(getenv("PELI_VIDEO_SCALE") && *getenv("PELI_VIDEO_SCALE")))
		((CAEAGLLayer *)self.layer).contentsScale = self.window.screen.scale ?: UIScreen.mainScreen.scale;
	atomic_store(&_needsResize, 1);
	[self requestDraw];
}

- (void)setupGL { // on rq
	_glctx = [[EAGLContext alloc] initWithAPI:kEAGLRenderingAPIOpenGLES3];
	[EAGLContext setCurrentContext:_glctx];
	glGenFramebuffers(1, &_fbo);
	glGenRenderbuffers(1, &_rbo);
	glBindFramebuffer(GL_FRAMEBUFFER, _fbo);
	glBindRenderbuffer(GL_RENDERBUFFER, _rbo);
	glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, _rbo);
}

- (void)resizeGL {
	glBindRenderbuffer(GL_RENDERBUFFER, _rbo);
	[_glctx renderbufferStorage:GL_RENDERBUFFER fromDrawable:(CAEAGLLayer *)self.layer];
	glGetRenderbufferParameteriv(GL_RENDERBUFFER, GL_RENDERBUFFER_WIDTH, &_w);
	glGetRenderbufferParameteriv(GL_RENDERBUFFER, GL_RENDERBUFFER_HEIGHT, &_h);
}

- (void)requestDraw {
	if (!g_rctx || atomic_exchange(&_pending, 1)) return;
	dispatch_async(_rq, ^{
		atomic_store(&self->_pending, 0);
		[self draw];
	});
}

- (void)draw { // on rq
	if (!g_rctx || atomic_load(&_background)) return;
	[EAGLContext setCurrentContext:_glctx];
	BOOL resized = atomic_exchange(&_needsResize, 0);
	if (resized) [self resizeGL];
	uint64_t flags = mpv_render_context_update(g_rctx);
	if (!resized && !(flags & MPV_RENDER_UPDATE_FRAME)) return;
	glBindFramebuffer(GL_FRAMEBUFFER, _fbo);
	mpv_opengl_fbo fbo = {.fbo = (int)_fbo, .w = _w, .h = _h, .internal_format = GL_RGBA8};
	int flip = 1;
	mpv_render_param params[] = {
		{MPV_RENDER_PARAM_OPENGL_FBO, &fbo},
		{MPV_RENDER_PARAM_FLIP_Y, &flip},
		{MPV_RENDER_PARAM_INVALID, NULL},
	};
	mpv_render_context_render(g_rctx, params);
#if TARGET_OS_SIMULATOR
	// The simulator's software renderer was still drawing when the frame was
	// presented: screenshots showed frames black, or cut along the video
	// quad's diagonal. A device's GPU orders this itself.
	glFinish();
#endif
	glBindRenderbuffer(GL_RENDERBUFFER, _rbo);
	[_glctx presentRenderbuffer:GL_RENDERBUFFER];
	mpv_render_context_report_swap(g_rctx);
}

- (void)teardown {
	if (_displayLink) {
		[_displayLink invalidate];
		_displayLink = nil;
	}
	NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
	if (_bgObs) [nc removeObserver:_bgObs];
	if (_fgObs) [nc removeObserver:_fgObs];
	_bgObs = _fgObs = nil;
}

// releaseGL deletes the framebuffer and the renderbuffer that draws into the
// layer, and lets go of the EAGL context. On the render queue, after
// mpv_render_context_free and before the view is removed from the screen.
//
// Deleting the renderbuffer is what releases the CAEAGLLayer's drawable
// (three colour surfaces of 2732x2048 on an iPad Pro: ~66 MB that otherwise
// stay until the layer is deallocated), and letting go of the context here
// takes the driver's own allocations for a session with it now, rather than
// whenever ARC gets to the view: one context was made per session, for a
// picture that could be 3840x2160.
- (void)releaseGL { // on rq
	if (_glctx) [EAGLContext setCurrentContext:_glctx];
	if (_fbo) {
		glBindFramebuffer(GL_FRAMEBUFFER, _fbo);
		glDeleteFramebuffers(1, &_fbo);
		_fbo = 0;
	}
	if (_rbo) {
		glBindRenderbuffer(GL_RENDERBUFFER, _rbo);
		glDeleteRenderbuffers(1, &_rbo);
		_rbo = 0;
	}
	glBindFramebuffer(GL_FRAMEBUFFER, 0);
	glBindRenderbuffer(GL_RENDERBUFFER, 0);
	glFinish();
	_w = _h = 0;
	atomic_store(&_needsResize, 1);
	atomic_store(&_pending, 0);
	[EAGLContext setCurrentContext:nil];
	self.glctx = nil;
}
@end

static PeliVideoView *g_view;
static UIView *g_metalView;
static UIView *g_web;
static BOOL g_webOpaque;
static UIColor *g_webBackground;
static UIColor *g_scrollBackground;
static BOOL g_scrollOpaque;
static UIColor *g_rootBackground;

static void volume_attach(UIView *root);
static void volume_detach(void);
static void pip_attach(UIView *host);
static void pip_detach(void);
static void on_main(void (^work)(void));
static UIScreen *player_screen(void);

static void *get_proc_address(void *ctx, const char *name) { return dlsym(RTLD_DEFAULT, name); }
static void on_update(void *ctx) { [g_view requestDraw]; }

int peli_host_attach(void *vcHandle, void *mpvHandle) {
	__block int rc = 0;
	void (^work)(void) = ^{
		UIViewController *vc = (__bridge UIViewController *)vcHandle;
		if (!vc || ![vc isKindOfClass:UIViewController.class]) { rc = -1; return; }
		UIView *root = vc.view;
		UIView *web = nil;
		@try { web = [vc valueForKey:@"webView"]; } @catch (NSException *e) {}
		if (!web) { rc = -2; return; }

		PeliVideoView *v = [[PeliVideoView alloc] initWithFrame:root.bounds];
		v.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
		g_rootBackground = root.backgroundColor;
		root.backgroundColor = UIColor.blackColor;
		[root insertSubview:v belowSubview:web];
		// A WKWebView is transparent only when neither it nor its scroll view
		// is opaque. Remember what Wails set, for detach.
		g_web = web;
		g_webOpaque = web.opaque;
		g_webBackground = web.backgroundColor;
		web.opaque = NO;
		web.backgroundColor = UIColor.clearColor;
		UIScrollView *sv = [web respondsToSelector:@selector(scrollView)] ? [(id)web scrollView] : nil;
		if (sv) {
			g_scrollOpaque = sv.opaque;
			g_scrollBackground = sv.backgroundColor;
			sv.opaque = NO;
			sv.backgroundColor = UIColor.clearColor;
		}
		g_view = v;
		volume_attach(root);
		pip_attach(v);
	};
	if (NSThread.isMainThread) work(); else dispatch_sync(dispatch_get_main_queue(), work);
	if (rc) return rc;

	dispatch_sync(g_view.rq, ^{
		[g_view setupGL];
		mpv_opengl_init_params init = {.get_proc_address = get_proc_address};
		int adv = 1;
		mpv_render_param params[] = {
			{MPV_RENDER_PARAM_API_TYPE, MPV_RENDER_API_TYPE_OPENGL},
			{MPV_RENDER_PARAM_OPENGL_INIT_PARAMS, &init},
			{MPV_RENDER_PARAM_ADVANCED_CONTROL, &adv},
			{MPV_RENDER_PARAM_INVALID, NULL},
		};
		if (mpv_render_context_create(&g_rctx, (mpv_handle *)mpvHandle, params) < 0) { rc = -3; return; }
		mpv_render_context_set_update_callback(g_rctx, on_update, NULL);
	});
	if (rc) { peli_host_detach(); return rc; }
	[g_view requestDraw];
	return 0;
}

@interface PeliMetalView : UIView
- (void)setHDR:(BOOL)on;
@end

@implementation PeliMetalView
+ (Class)layerClass { return [CAMetalLayer class]; }

- (instancetype)initWithFrame:(CGRect)f {
	if (!(self = [super initWithFrame:f])) return nil;
	self.backgroundColor = UIColor.blackColor;
	self.userInteractionEnabled = NO;
	CAMetalLayer *l = (CAMetalLayer *)self.layer;
	l.opaque = YES;
	l.device = MTLCreateSystemDefaultDevice();
	l.maximumDrawableCount = 2;
	l.contentsScale = UIScreen.mainScreen.scale;
	[self setHDR:NO];
	return self;
}

- (void)layoutSubviews {
	[super layoutSubviews];
	CAMetalLayer *l = (CAMetalLayer *)self.layer;
	CGFloat scale = self.window.windowScene.screen.scale ?: UIScreen.mainScreen.scale;
	l.contentsScale = scale;
	l.drawableSize = CGSizeMake(self.bounds.size.width * scale, self.bounds.size.height * scale);
}

- (void)setHDR:(BOOL)on {
	CAMetalLayer *l = (CAMetalLayer *)self.layer;
	if (on) {
		l.pixelFormat = MTLPixelFormatRGBA16Float;
		l.wantsExtendedDynamicRangeContent = YES;
		CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceITUR_2100_PQ);
		if (cs) {
			l.colorspace = cs;
			CGColorSpaceRelease(cs);
		}
	} else {
		l.pixelFormat = MTLPixelFormatBGRA8Unorm;
		l.wantsExtendedDynamicRangeContent = NO;
		CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
		if (cs) {
			l.colorspace = cs;
			CGColorSpaceRelease(cs);
		}
	}
}
@end

int peli_host_attach_metal(void *vcHandle, void **layerOut) {
	__block int rc = 0;
	__block void *layerPtr = NULL;
	void (^work)(void) = ^{
		UIViewController *vc = (__bridge UIViewController *)vcHandle;
		if (!vc || ![vc isKindOfClass:UIViewController.class]) { rc = -1; return; }
		UIView *root = vc.view;
		UIView *web = nil;
		@try { web = [vc valueForKey:@"webView"]; } @catch (NSException *e) {}
		if (!web) { rc = -2; return; }

		PeliMetalView *mv = [[PeliMetalView alloc] initWithFrame:root.bounds];
		mv.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
		g_rootBackground = root.backgroundColor;
		root.backgroundColor = UIColor.blackColor;
		[root insertSubview:mv belowSubview:web];
		g_web = web;
		g_webOpaque = web.opaque;
		g_webBackground = web.backgroundColor;
		web.opaque = NO;
		web.backgroundColor = UIColor.clearColor;
		UIScrollView *sv = [web respondsToSelector:@selector(scrollView)] ? [(id)web scrollView] : nil;
		if (sv) {
			g_scrollOpaque = sv.opaque;
			g_scrollBackground = sv.backgroundColor;
			sv.opaque = NO;
			sv.backgroundColor = UIColor.clearColor;
		}
		g_metalView = mv;
		layerPtr = (__bridge void *)mv.layer;
		volume_attach(root);
		pip_attach(mv);
	};
	if (NSThread.isMainThread) work(); else dispatch_sync(dispatch_get_main_queue(), work);
	if (layerOut) *layerOut = layerPtr;
	return rc;
}

int peli_host_can_hdr(void) {
	__block int hdr = 0;
	on_main(^{
		UIScreen *screen = player_screen();
		if (screen && screen.potentialEDRHeadroom > 1.0) hdr = 1;
	});
	return hdr;
}

void peli_host_show_hdr(int on) {
	dispatch_async(dispatch_get_main_queue(), ^{
		if ([g_metalView isKindOfClass:PeliMetalView.class]) {
			[(PeliMetalView *)g_metalView setHDR:(on != 0)];
		}
	});
}

void peli_host_detach(void) {
	PeliVideoView *v = g_view;
	UIView *mv = g_metalView;
	if (!v && !mv) return;
	if (v) {
		// The render context goes first, on the render queue that draws with it
		// (mpv's textures and buffers for the session go with it), then the GL
		// objects this host made and the context that made them.
		dispatch_sync(v.rq, ^{
			if (g_rctx) {
				mpv_render_context_set_update_callback(g_rctx, NULL, NULL);
				[EAGLContext setCurrentContext:v.glctx];
				mpv_render_context_free(g_rctx);
				g_rctx = NULL;
			}
			glFinish();
			[v releaseGL];
		});
	}
	void (^work)(void) = ^{
		pip_detach();
		if (v) {
			[v teardown];
			[v removeFromSuperview];
		}
		if (mv) {
			[mv removeFromSuperview];
		}
		volume_detach();
		if (g_web) {
			g_web.opaque = g_webOpaque;
			g_web.backgroundColor = g_webBackground;
			UIScrollView *sv = [g_web respondsToSelector:@selector(scrollView)] ? [(id)g_web scrollView] : nil;
			if (sv) { sv.opaque = g_scrollOpaque; sv.backgroundColor = g_scrollBackground; }
		}
		g_web = nil;
		g_webBackground = nil;
		g_scrollBackground = nil;
		g_view = nil;
		g_metalView = nil;
		g_rootBackground = nil;
	};
	if (NSThread.isMainThread) work(); else dispatch_sync(dispatch_get_main_queue(), work);
}

void peli_host_awake(int on) {
	dispatch_async(dispatch_get_main_queue(), ^{
		UIApplication.sharedApplication.idleTimerDisabled = on ? YES : NO;
	});
}

// peli_lifecycle_observe has Go told when the app resigns, backgrounds and
// becomes active again. UIKit's notifications are used instead of Wails'
// application events: those are queued to a goroutine, so Go can't finish
// before the app leaves, and under the scene delegate they were not seen to
// arrive at all (ADR-0059).
void peli_lifecycle_observe(void) {
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
		[nc addObserverForName:UIApplicationWillResignActiveNotification object:nil queue:nil
		            usingBlock:^(NSNotification *n) { peliLifecycle(PELI_LIFECYCLE_WILL_RESIGN); }];
		[nc addObserverForName:UIApplicationDidEnterBackgroundNotification object:nil queue:nil
		            usingBlock:^(NSNotification *n) { peliLifecycle(PELI_LIFECYCLE_DID_BACKGROUND); }];
		[nc addObserverForName:UIApplicationDidBecomeActiveNotification object:nil queue:nil
		            usingBlock:^(NSNotification *n) { peliLifecycle(PELI_LIFECYCLE_DID_ACTIVE); }];
	});
}

void peli_host_park(void) { [g_view park]; }
void peli_host_unpark(void) { [g_view unpark]; }

// The audio session's interruptions (a call, Siri, an alarm) and route
// changes (headphones unplugged) go to Go, which pauses and reports. The
// observers are installed once, with the first audio session.
static void observe_audio(void) {
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
		[nc addObserverForName:AVAudioSessionInterruptionNotification object:nil queue:nil
		            usingBlock:^(NSNotification *n) {
			NSUInteger type = [n.userInfo[AVAudioSessionInterruptionTypeKey] unsignedIntegerValue];
			if (type == AVAudioSessionInterruptionTypeBegan) {
				peliAudioEvent(PELI_AUDIO_INTERRUPTED, 0);
				return;
			}
			// Ended: take the session back so a tap on play has sound, and
			// say whether the system suggests resuming.
			peli_audio_session();
			NSUInteger opts = [n.userInfo[AVAudioSessionInterruptionOptionKey] unsignedIntegerValue];
			peliAudioEvent(PELI_AUDIO_INTERRUPTION_ENDED, (opts & AVAudioSessionInterruptionOptionShouldResume) ? 1 : 0);
		}];
		[nc addObserverForName:AVAudioSessionRouteChangeNotification object:nil queue:nil
		            usingBlock:^(NSNotification *n) {
			NSUInteger reason = [n.userInfo[AVAudioSessionRouteChangeReasonKey] unsignedIntegerValue];
			if (reason == AVAudioSessionRouteChangeReasonOldDeviceUnavailable)
				peliAudioEvent(PELI_AUDIO_ROUTE_LOST, 0);
		}];
	});
}

// peli_dev_audio_event posts the notification the system would, so the
// observers can be driven in the simulator (build tag pelidev in Go).
void peli_dev_audio_event(int kind, int shouldResume) {
	NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
	switch (kind) {
	case PELI_AUDIO_INTERRUPTED:
		[nc postNotificationName:AVAudioSessionInterruptionNotification object:nil
		                userInfo:@{AVAudioSessionInterruptionTypeKey: @(AVAudioSessionInterruptionTypeBegan)}];
		break;
	case PELI_AUDIO_INTERRUPTION_ENDED:
		[nc postNotificationName:AVAudioSessionInterruptionNotification object:nil
		                userInfo:@{AVAudioSessionInterruptionTypeKey: @(AVAudioSessionInterruptionTypeEnded),
		                           AVAudioSessionInterruptionOptionKey: @(shouldResume ? AVAudioSessionInterruptionOptionShouldResume : 0)}];
		break;
	case PELI_AUDIO_ROUTE_LOST:
		[nc postNotificationName:AVAudioSessionRouteChangeNotification object:nil
		                userInfo:@{AVAudioSessionRouteChangeReasonKey: @(AVAudioSessionRouteChangeReasonOldDeviceUnavailable)}];
		break;
	}
}

int peli_audio_session(void) {
	observe_audio();
	AVAudioSession *s = AVAudioSession.sharedInstance;
	NSError *err = nil;
	// .playback: sound even with the silent switch on, and AirPlay and
	// Bluetooth routes; no mixing, so another app's audio gives way.
	if (![s setCategory:AVAudioSessionCategoryPlayback mode:AVAudioSessionModeMoviePlayback options:0 error:&err]) return -1;
	if (![s setActive:YES error:&err]) return -2;
	return 0;
}

// peli_audio_release gives the audio session back when the player closes: the
// output's I/O thread, its buffers and the app's claim on the route go with
// it, and another app's audio can have the sound again (which an app that
// keeps .playback active is not allowed to do). The next peli_audio_session,
// at the next play, takes it again.
int peli_audio_release(void) {
	// An AirPlay cast holds the session (cast/airplay_ios.m, the only user of
	// this policy): deactivating it as the player closes would pause the TV.
	if (AVAudioSession.sharedInstance.routeSharingPolicy == AVAudioSessionRouteSharingPolicyLongFormVideo) return 0;
	NSError *err = nil;
	if (![AVAudioSession.sharedInstance setActive:NO
	                                 withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation
	                                       error:&err]) {
		return -1;
	}
	return 0;
}

// peli_footprint is the process's phys_footprint, the number iOS kills by
// (the same one diagnostics' `memory:` line logs). The engine reads it on
// either side of a teardown, so a device's log says what closing a session
// actually gave back.
unsigned long long peli_footprint(void) {
	task_vm_info_data_t info;
	mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
	if (task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&info, &count) != KERN_SUCCESS) return 0;
	return (unsigned long long)info.phys_footprint;
}

int peli_is_simulator(void) {
#if TARGET_OS_SIMULATOR
	return 1;
#else
	return 0;
#endif
}

int peli_is_phone(void) {
	// UIKit wants the main thread; the idiom never changes, so ask once.
	static int phone = -1;
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		void (^ask)(void) = ^{
			phone = UIDevice.currentDevice.userInterfaceIdiom == UIUserInterfaceIdiomPhone ? 1 : 0;
		};
		if (NSThread.isMainThread) ask();
		else dispatch_sync(dispatch_get_main_queue(), ask);
	});
	return phone;
}

int peli_system_captions(void) {
	if (MACaptionAppearanceGetDisplayType(kMACaptionAppearanceDomainUser) == kMACaptionAppearanceDisplayTypeAlwaysOn)
		return 1;
	CFArrayRef prefs = MACaptionAppearanceCopyPreferredCaptioningMediaCharacteristics(kMACaptionAppearanceDomainUser);
	if (prefs == NULL) return 0;
	int on = CFArrayContainsValue(prefs, CFRangeMake(0, CFArrayGetCount(prefs)),
		CFSTR("public.accessibility.transcribes-spoken-dialog"));
	CFRelease(prefs);
	return on;
}

int peli_bundle_build(char *buf, int size) {
	@autoreleasepool {
		NSString *build = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleVersion"];
		if (![build isKindOfClass:NSString.class] || build.length == 0 || size <= 0) return 0;
		return [build getCString:buf maxLength:(NSUInteger)size encoding:NSUTF8StringEncoding] ? 1 : 0;
	}
}

// --- Launch: no white flash --------------------------------------------------
// The launch screen is --background (UILaunchScreen, the LaunchBackground
// colour), but the webview used to arrive white, a flash. From
// its first layout it is clear and non-opaque over a window and view in the
// same colour as the launch screen, and invisible until the page reports its
// DOMContentLoaded (appinfo.PageReady). Wails' SetBackgroundColour, from
// lib/theme.ts, then makes it opaque in that colour.

static UIView *quietWebview;

// --background: windowColour in lib/theme.ts. Peli is dark only (#143).
static UIColor *peliBackground(void) {
	return [UIColor colorWithRed:14 / 255.0 green:13 / 255.0 blue:12 / 255.0 alpha:1];
}

// Called on the main thread by main.m's layout hook; the first call counts.
void peli_quiet_webview(UIViewController *vc, UIView *web) {
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		quietWebview = web;
		UIColor *background = peliBackground();
		vc.view.backgroundColor = background;
		vc.view.window.backgroundColor = background;
		web.opaque = NO;
		web.backgroundColor = UIColor.clearColor;
		UIScrollView *scroll = [web respondsToSelector:@selector(scrollView)] ? [(id)web scrollView] : nil;
		scroll.opaque = NO;
		scroll.backgroundColor = UIColor.clearColor;
		web.alpha = 0;
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 4 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
			peli_show_webview();
		});
	});
}

void peli_show_webview(void) {
	dispatch_async(dispatch_get_main_queue(), ^{
		UIView *web = quietWebview;
		quietWebview = nil;
		if (!web || web.alpha >= 1) return;
		[UIView animateWithDuration:0.12 animations:^{ web.alpha = 1; }];
	});
}

// ---- The touch player's swipes (#131): brightness, system volume, and the
// system chrome while the player is up. All UIKit work is on the main queue.

static void on_main(void (^work)(void)) {
	if (NSThread.isMainThread) work(); else dispatch_sync(dispatch_get_main_queue(), work);
}

// The player's screen: the video view's window scene's (UIScreen.mainScreen
// is deprecated), else the first window scene's.
static UIScreen *player_screen(void) {
	UIView *host = g_metalView ?: g_view;
	UIScreen *screen = host.window.windowScene.screen;
	if (screen) return screen;
	for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
		if ([scene isKindOfClass:UIWindowScene.class]) return ((UIWindowScene *)scene).screen;
	}
	return nil;
}

// The screen's own brightness from before the player changed it, or -1;
// and the player's level, to put back when the app comes back to it.
static double g_savedBrightness = -1;
static double g_playerBrightness = -1;
static BOOL g_immersive;

static void brightness_restore_now(void) {
	if (g_savedBrightness < 0) return;
	UIScreen *screen = player_screen();
	if (screen) screen.brightness = g_savedBrightness;
	g_savedBrightness = -1;
}

// iOS doesn't restore the brightness an app set, so the app does whenever
// it leaves the screen (Home, the lock button, a call, Control Center), as
// VLC does; back in the player, the player's level returns.
static void brightness_observe(void) {
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
		[nc addObserverForName:UIApplicationWillResignActiveNotification object:nil queue:NSOperationQueue.mainQueue
		            usingBlock:^(NSNotification *n) { brightness_restore_now(); }];
		[nc addObserverForName:UIApplicationDidBecomeActiveNotification object:nil queue:NSOperationQueue.mainQueue
		            usingBlock:^(NSNotification *n) {
			if (!g_immersive || g_playerBrightness < 0 || g_savedBrightness >= 0) return;
			UIScreen *screen = player_screen();
			if (!screen) return;
			g_savedBrightness = screen.brightness;
			screen.brightness = g_playerBrightness;
		}];
	});
}

void peli_brightness_set(double v) {
	if (v < 0) v = 0;
	if (v > 1) v = 1;
	dispatch_async(dispatch_get_main_queue(), ^{
		brightness_observe();
		UIScreen *screen = player_screen();
		if (!screen) return;
		if (g_savedBrightness < 0) g_savedBrightness = screen.brightness;
		g_playerBrightness = v;
		screen.brightness = v;
	});
}

double peli_brightness_get(void) {
	__block double v = -1;
	on_main(^{
		UIScreen *screen = player_screen();
		if (screen) v = screen.brightness;
	});
	return v;
}

void peli_brightness_restore(void) {
	on_main(^{
		brightness_restore_now();
		g_playerBrightness = -1;
	});
}

// The system volume. An app can only set it through MPVolumeView's slider
// (VLC and Infuse do the same); while one is in the window, iOS doesn't
// show its own volume HUD, so the player's level HUD shows instead. It sits
// off screen at alpha 0.01: hidden or alpha 0 would count as not shown.
@interface PeliVolumeObserver : NSObject
@end
@implementation PeliVolumeObserver
- (void)observeValueForKeyPath:(NSString *)path ofObject:(id)object change:(NSDictionary *)change context:(void *)ctx {
	NSNumber *v = change[NSKeyValueChangeNewKey];
	if ([v isKindOfClass:NSNumber.class]) peliSystemVolume(v.doubleValue);
}
@end

static MPVolumeView *g_volumeView;
static __weak UISlider *g_volumeSlider;
static _Atomic int g_volumeHasSlider;
static PeliVolumeObserver *g_volumeObserver;

static UISlider *find_slider(UIView *view);

static void volume_attach(UIView *root) { // main thread
	if (g_volumeView) return;
	g_volumeView = [[MPVolumeView alloc] initWithFrame:CGRectMake(-2000, -2000, 1, 1)];
	g_volumeView.alpha = 0.01;
	g_volumeView.userInteractionEnabled = NO;
	g_volumeView.isAccessibilityElement = NO;
	g_volumeView.accessibilityElementsHidden = YES;
	[root addSubview:g_volumeView];
	[g_volumeView layoutIfNeeded];
	g_volumeSlider = find_slider(g_volumeView);
	atomic_store(&g_volumeHasSlider, g_volumeSlider != nil ? 1 : 0);
	g_volumeObserver = [PeliVolumeObserver new];
	[AVAudioSession.sharedInstance addObserver:g_volumeObserver forKeyPath:@"outputVolume"
	                                  options:NSKeyValueObservingOptionNew context:NULL];
}

static void volume_detach(void) { // main thread
	if (g_volumeObserver) {
		[AVAudioSession.sharedInstance removeObserver:g_volumeObserver forKeyPath:@"outputVolume"];
		g_volumeObserver = nil;
	}
	atomic_store(&g_volumeHasSlider, 0);
	g_volumeSlider = nil;
	[g_volumeView removeFromSuperview];
	g_volumeView = nil;
}

static UISlider *find_slider(UIView *view) {
	for (UIView *sub in view.subviews) {
		if ([sub isKindOfClass:UISlider.class]) return (UISlider *)sub;
		UISlider *deeper = find_slider(sub);
		if (deeper) return deeper;
	}
	return nil;
}

int peli_volume_set(double v) {
	if (v < 0) v = 0;
	if (v > 1) v = 1;
	if (!atomic_load(&g_volumeHasSlider)) return -1;
	dispatch_async(dispatch_get_main_queue(), ^{
		UISlider *slider = g_volumeSlider;
		if (!slider) return;
		[slider setValue:(float)v animated:NO];
		[slider sendActionsForControlEvents:UIControlEventValueChanged];
	});
	return 0;
}

double peli_volume_get(void) { return AVAudioSession.sharedInstance.outputVolume; }

// Immersive: the status bar and home indicator hidden, and the screen's
// edges deferring their system gestures (the first swipe up from the bottom
// is the app's, only a second goes home). Wails' view controller owns those
// overrides, so its getters are swapped once for ones that read g_immersive
// and otherwise answer as before (like peliFullScreenWebview in main.m).
static void immersive_install(void) {
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		Class cls = NSClassFromString(@"WailsViewController");
		if (!cls) {
			fprintf(stderr, "iosplayer: immersive: no WailsViewController\n");
			return;
		}
		SEL hidden = @selector(prefersStatusBarHidden);
		BOOL (*wailsHidden)(id, SEL) = (BOOL (*)(id, SEL))class_getMethodImplementation(cls, hidden);
		class_replaceMethod(cls, hidden, imp_implementationWithBlock(^BOOL(UIViewController *vc) {
			return g_immersive ? YES : wailsHidden(vc, hidden);
		}), "B@:");
		SEL indicator = @selector(prefersHomeIndicatorAutoHidden);
		BOOL (*wailsIndicator)(id, SEL) = (BOOL (*)(id, SEL))class_getMethodImplementation(cls, indicator);
		class_replaceMethod(cls, indicator, imp_implementationWithBlock(^BOOL(UIViewController *vc) {
			return g_immersive ? YES : wailsIndicator(vc, indicator);
		}), "B@:");
		SEL edges = @selector(preferredScreenEdgesDeferringSystemGestures);
		UIRectEdge (*wailsEdges)(id, SEL) = (UIRectEdge (*)(id, SEL))class_getMethodImplementation(cls, edges);
		class_replaceMethod(cls, edges, imp_implementationWithBlock(^UIRectEdge(UIViewController *vc) {
			return g_immersive ? UIRectEdgeAll : wailsEdges(vc, edges);
		}), "Q@:");
	});
}

double peli_host_width(void) {
	__block double w = 0;
	void (^work)(void) = ^{
		UIView *host = g_metalView ?: g_view;
		w = host ? host.bounds.size.width : 0;
	};
	if (NSThread.isMainThread) work(); else dispatch_sync(dispatch_get_main_queue(), work);
	return w;
}

double peli_host_smooth(int on) {
	__block double fps = 0;
	void (^work)(void) = ^{
		if (g_view) fps = [g_view setSmooth:(on != 0)];
	};
	if (NSThread.isMainThread) work(); else dispatch_sync(dispatch_get_main_queue(), work);
	return fps;
}

void peli_immersive(int on) {
	dispatch_async(dispatch_get_main_queue(), ^{
		immersive_install();
		if (g_immersive == (on != 0)) return;
		g_immersive = on != 0;
		for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
			if (![scene isKindOfClass:UIWindowScene.class]) continue;
			for (UIWindow *w in ((UIWindowScene *)scene).windows) {
				UIViewController *vc = w.rootViewController;
				if (!vc) continue;
				[vc setNeedsStatusBarAppearanceUpdate];
				[vc setNeedsUpdateOfHomeIndicatorAutoHidden];
				[vc setNeedsUpdateOfScreenEdgesDeferringSystemGestures];
			}
		}
	});
}

// ---- Now Playing and Lock-Screen / Control Center remote commands -----------

static BOOL g_mediaStarted;
static const double kMediaSkip = 10;

static MPRemoteCommandHandlerStatus send_media_command(int cmd, double value) {
	peliMediaCommand(cmd, value);
	return MPRemoteCommandHandlerStatusSuccess;
}

void peli_media_start(void) {
	dispatch_async(dispatch_get_main_queue(), ^{
		if (g_mediaStarted) return;
		g_mediaStarted = YES;
		[UIApplication.sharedApplication beginReceivingRemoteControlEvents];
		MPRemoteCommandCenter *center = [MPRemoteCommandCenter sharedCommandCenter];
		center.playCommand.enabled = YES;
		[center.playCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *e) {
			return send_media_command(PELI_MEDIA_PLAY, 0);
		}];
		center.pauseCommand.enabled = YES;
		[center.pauseCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *e) {
			return send_media_command(PELI_MEDIA_PAUSE, 0);
		}];
		center.togglePlayPauseCommand.enabled = YES;
		[center.togglePlayPauseCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *e) {
			return send_media_command(PELI_MEDIA_TOGGLE, 0);
		}];
		center.skipForwardCommand.enabled = YES;
		center.skipForwardCommand.preferredIntervals = @[ @(kMediaSkip) ];
		[center.skipForwardCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *e) {
			return send_media_command(PELI_MEDIA_SEEK_BY, ((MPSkipIntervalCommandEvent *)e).interval);
		}];
		center.skipBackwardCommand.enabled = YES;
		center.skipBackwardCommand.preferredIntervals = @[ @(kMediaSkip) ];
		[center.skipBackwardCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *e) {
			return send_media_command(PELI_MEDIA_SEEK_BY, -((MPSkipIntervalCommandEvent *)e).interval);
		}];
		center.changePlaybackPositionCommand.enabled = YES;
		[center.changePlaybackPositionCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *e) {
			return send_media_command(PELI_MEDIA_SEEK_TO, ((MPChangePlaybackPositionCommandEvent *)e).positionTime);
		}];
	});
}

void peli_media_show(const char *title, const char *artist, int paused, double position, double duration, double speed) {
	@autoreleasepool {
		NSString *t = title ? [NSString stringWithUTF8String:title] : @"";
		NSString *a = artist ? [NSString stringWithUTF8String:artist] : @"";
		dispatch_async(dispatch_get_main_queue(), ^{
			NSMutableDictionary *info = [NSMutableDictionary dictionary];
			info[MPNowPlayingInfoPropertyMediaType] = @(MPNowPlayingInfoMediaTypeVideo);
			if (t.length > 0) info[MPMediaItemPropertyTitle] = t;
			if (a.length > 0) info[MPMediaItemPropertyArtist] = a;
			if (duration > 0) info[MPMediaItemPropertyPlaybackDuration] = @(duration);
			info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = @(position);
			info[MPNowPlayingInfoPropertyPlaybackRate] = @(paused ? 0.0 : speed);
			info[MPNowPlayingInfoPropertyDefaultPlaybackRate] = @1.0;
			MPNowPlayingInfoCenter *center = [MPNowPlayingInfoCenter defaultCenter];
			center.nowPlayingInfo = info;
			center.playbackState = paused ? MPNowPlayingPlaybackStatePaused : MPNowPlayingPlaybackStatePlaying;
		});
	}
}

void peli_media_clear(void) {
	dispatch_async(dispatch_get_main_queue(), ^{
		if (g_mediaStarted) {
			g_mediaStarted = NO;
			MPRemoteCommandCenter *center = [MPRemoteCommandCenter sharedCommandCenter];
			for (MPRemoteCommand *each in @[
				     center.playCommand, center.pauseCommand, center.togglePlayPauseCommand,
				     center.skipForwardCommand, center.skipBackwardCommand, center.changePlaybackPositionCommand
			     ]) {
				[each removeTarget:nil];
			}
			[UIApplication.sharedApplication endReceivingRemoteControlEvents];
		}
		MPNowPlayingInfoCenter *info = [MPNowPlayingInfoCenter defaultCenter];
		info.nowPlayingInfo = nil;
		info.playbackState = MPNowPlayingPlaybackStateStopped;
	});
}

// ---- Native iOS Picture-in-Picture (AVKit + AVSampleBufferDisplayLayer) -----

@interface PeliPiPController : NSObject <AVPictureInPictureControllerDelegate, AVPictureInPictureSampleBufferPlaybackDelegate>
@property(nonatomic, strong) AVSampleBufferDisplayLayer *displayLayer;
@property(nonatomic, strong) AVPictureInPictureController *pip;
@property(nonatomic) BOOL paused;
@property(nonatomic) double position;
@property(nonatomic) double duration;
@end

@implementation PeliPiPController {
	_Atomic int _active;
	_Atomic int _inFlight;
	CVPixelBufferPoolRef _pixelPool;
	CMVideoFormatDescriptionRef _formatDesc;
	int _poolW;
	int _poolH;
}

- (instancetype)initWithHostView:(UIView *)host {
	if (!(self = [super init])) return nil;
	if (!AVPictureInPictureController.isPictureInPictureSupported) return nil;
	_displayLayer = [AVSampleBufferDisplayLayer layer];
	_displayLayer.frame = CGRectMake(0, 0, 1, 1);
	_displayLayer.videoGravity = AVLayerVideoGravityResizeAspect;
	_displayLayer.opacity = 0.001f;
	[host.layer addSublayer:_displayLayer];
	AVPictureInPictureControllerContentSource *src =
		[[AVPictureInPictureControllerContentSource alloc] initWithSampleBufferDisplayLayer:_displayLayer
		                                                                   playbackDelegate:self];
	_pip = [[AVPictureInPictureController alloc] initWithContentSource:src];
	_pip.delegate = self;
	_pip.canStartPictureInPictureAutomaticallyFromInline = YES;
	return self;
}

- (BOOL)isActive { return atomic_load(&_active) != 0; }

- (void)releasePixelPool {
	@synchronized(self) {
		if (_formatDesc) {
			CFRelease(_formatDesc);
			_formatDesc = NULL;
		}
		if (_pixelPool) {
			CVPixelBufferPoolFlush(_pixelPool, kCVPixelBufferPoolFlushExcessBuffers);
			CFRelease(_pixelPool);
			_pixelPool = NULL;
		}
		_poolW = 0;
		_poolH = 0;
	}
}

- (void)dealloc {
	[self releasePixelPool];
}

- (void)teardown {
	if (_pip.isPictureInPictureActive) [_pip stopPictureInPicture];
	_pip.delegate = nil;
	_pip = nil;
	[_displayLayer flushAndRemoveImage];
	[_displayLayer removeFromSuperlayer];
	_displayLayer = nil;
	atomic_store(&_active, 0);
	[self releasePixelPool];
}

- (void)enqueueBGRA:(const void *)data width:(int)w height:(int)h stride:(int)stride {
	if (!data || w <= 0 || h <= 0 || stride < w * 4 || !_displayLayer) return;
	// Drop frame if the previous main-queue enqueue has not finished yet,
	// avoiding unbounded queuing of IOSurface-backed sample buffers.
	if (atomic_exchange(&_inFlight, 1)) return;
	@autoreleasepool {
		// Downscale large frames (e.g. 4K -> 960x540) before allocating the
		// PiP IOSurface pool: cuts wired GPU memory up to 16x for a small PiP
		// window without affecting sharpness.
		const int maxW = 960, maxH = 540;
		int dw = w, dh = h;
		if (dw > maxW || dh > maxH) {
			double scaleW = (double)maxW / (double)w;
			double scaleH = (double)maxH / (double)h;
			double scale = scaleW < scaleH ? scaleW : scaleH;
			dw = (int)(w * scale) & ~1;
			dh = (int)(h * scale) & ~1;
			if (dw < 2) dw = 2;
			if (dh < 2) dh = 2;
		}
		CVPixelBufferRef pb = NULL;
		CMVideoFormatDescriptionRef fmt = NULL;
		@synchronized(self) {
			if (!_displayLayer) {
				atomic_store(&_inFlight, 0);
				return;
			}
			if (!_pixelPool || _poolW != dw || _poolH != dh) {
				if (_formatDesc) {
					CFRelease(_formatDesc);
					_formatDesc = NULL;
				}
				if (_pixelPool) {
					CVPixelBufferPoolFlush(_pixelPool, kCVPixelBufferPoolFlushExcessBuffers);
					CFRelease(_pixelPool);
					_pixelPool = NULL;
				}
				_poolW = 0;
				_poolH = 0;
				NSDictionary *attrs = @{
					(id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA),
					(id)kCVPixelBufferWidthKey: @(dw),
					(id)kCVPixelBufferHeightKey: @(dh),
					(id)kCVPixelBufferIOSurfacePropertiesKey: @{},
					(id)kCVPixelBufferCGImageCompatibilityKey: @YES,
					(id)kCVPixelBufferCGBitmapContextCompatibilityKey: @YES,
				};
				if (CVPixelBufferPoolCreate(kCFAllocatorDefault, NULL, (__bridge CFDictionaryRef)attrs, &_pixelPool) != kCVReturnSuccess || !_pixelPool) {
					atomic_store(&_inFlight, 0);
					return;
				}
				_poolW = dw;
				_poolH = dh;
			}
			if (CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, _pixelPool, &pb) != kCVReturnSuccess || !pb) {
				atomic_store(&_inFlight, 0);
				return;
			}
			if (!_formatDesc) {
				if (CMVideoFormatDescriptionCreateForImageBuffer(kCFAllocatorDefault, pb, &_formatDesc) != noErr || !_formatDesc) {
					CVPixelBufferRelease(pb);
					atomic_store(&_inFlight, 0);
					return;
				}
			}
			fmt = (CMVideoFormatDescriptionRef)CFRetain(_formatDesc);
		}
		CVPixelBufferLockBaseAddress(pb, 0);
		uint8_t *dst = (uint8_t *)CVPixelBufferGetBaseAddress(pb);
		size_t dstStride = CVPixelBufferGetBytesPerRow(pb);
		const uint8_t *src = (const uint8_t *)data;
		if (dw == w && dh == h) {
			size_t copyBytes = (size_t)w * 4;
			for (int y = 0; y < h; y++) {
				memcpy(dst + (size_t)y * dstStride, src + (size_t)y * (size_t)stride, copyBytes);
			}
		} else {
			// Nearest-neighbor downscale directly from mpv's BGR0 buffer.
			uint32_t xStep = (uint32_t)(((uint64_t)w << 16) / (uint64_t)dw);
			uint32_t yStep = (uint32_t)(((uint64_t)h << 16) / (uint64_t)dh);
			for (int y = 0; y < dh; y++) {
				int sy = (int)(((uint64_t)y * yStep) >> 16);
				if (sy >= h) sy = h - 1;
				const uint32_t *srow = (const uint32_t *)(src + (size_t)sy * (size_t)stride);
				uint32_t *drow = (uint32_t *)(dst + (size_t)y * dstStride);
				uint32_t sxFixed = 0;
				for (int x = 0; x < dw; x++) {
					drow[x] = srow[sxFixed >> 16];
					sxFixed += xStep;
				}
			}
		}
		CVPixelBufferUnlockBaseAddress(pb, 0);

		CMSampleTimingInfo timing = {
			.duration = CMTimeMake(1, 30),
			.presentationTimeStamp = CMClockGetTime(CMClockGetHostTimeClock()),
			.decodeTimeStamp = kCMTimeInvalid,
		};
		CMSampleBufferRef sb = NULL;
		BOOL dispatched = NO;
		if (CMSampleBufferCreateForImageBuffer(kCFAllocatorDefault, pb, true, NULL, NULL, fmt, &timing, &sb) == noErr && sb) {
			CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sb, true);
			if (attachments && CFArrayGetCount(attachments) > 0) {
				CFMutableDictionaryRef dict = (CFMutableDictionaryRef)CFArrayGetValueAtIndex(attachments, 0);
				CFDictionarySetValue(dict, kCMSampleAttachmentKey_DisplayImmediately, kCFBooleanTrue);
			}
			AVSampleBufferDisplayLayer *layer = _displayLayer;
			if (layer) {
				dispatched = YES;
				dispatch_async(dispatch_get_main_queue(), ^{
					if (layer.status == AVQueuedSampleBufferRenderingStatusFailed) [layer flush];
					if (layer.isReadyForMoreMediaData) {
						[layer enqueueSampleBuffer:sb];
					}
					CFRelease(sb);
					atomic_store(&self->_inFlight, 0);
				});
			} else {
				CFRelease(sb);
			}
		}
		if (!dispatched) {
			atomic_store(&_inFlight, 0);
		}
		CFRelease(fmt);
		CVPixelBufferRelease(pb);
	}
}

- (void)pictureInPictureControllerWillStartPictureInPicture:(AVPictureInPictureController *)controller {
	atomic_store(&_active, 1);
	peliPiPState(1);
}

- (void)pictureInPictureControllerDidStopPictureInPicture:(AVPictureInPictureController *)controller {
	atomic_store(&_active, 0);
	[_displayLayer flushAndRemoveImage];
	[self releasePixelPool];
	peliPiPState(0);
}

- (void)pictureInPictureController:(AVPictureInPictureController *)controller
failedToStartPictureInPictureWithError:(NSError *)error {
	atomic_store(&_active, 0);
	[self releasePixelPool];
	peliPiPState(0);
}

- (void)pictureInPictureController:(AVPictureInPictureController *)controller
restoreUserInterfaceForPictureInPictureStopWithCompletionHandler:(void (^)(BOOL))completionHandler {
	if (completionHandler) completionHandler(YES);
}

- (void)pictureInPictureController:(AVPictureInPictureController *)controller setPlaying:(BOOL)playing {
	peliMediaCommand(playing ? PELI_MEDIA_PLAY : PELI_MEDIA_PAUSE, 0);
}

- (CMTimeRange)pictureInPictureControllerTimeRangeForPlayback:(AVPictureInPictureController *)controller {
	if (_duration <= 0) return CMTimeRangeMake(kCMTimeZero, kCMTimePositiveInfinity);
	return CMTimeRangeMake(kCMTimeZero, CMTimeMakeWithSeconds(_duration, 600));
}

- (BOOL)pictureInPictureControllerIsPlaybackPaused:(AVPictureInPictureController *)controller {
	return _paused;
}

- (void)pictureInPictureController:(AVPictureInPictureController *)controller
         didTransitionToRenderSize:(CMVideoDimensions)newRenderSize {}

- (void)pictureInPictureController:(AVPictureInPictureController *)controller
                    skipByInterval:(CMTime)skipInterval
                 completionHandler:(void (^)(void))completionHandler {
	peliMediaCommand(PELI_MEDIA_SEEK_BY, CMTimeGetSeconds(skipInterval));
	if (completionHandler) completionHandler();
}

@end

static PeliPiPController *g_pip;

static void pip_attach(UIView *host) { // main thread
	if (g_pip || !host) return;
	g_pip = [[PeliPiPController alloc] initWithHostView:host];
}

static void pip_detach(void) { // main thread
	if (!g_pip) return;
	[g_pip teardown];
	g_pip = nil;
}

int peli_pip_set(int on) {
	__block int rc = -1;
	on_main(^{
		if (!g_pip || !g_pip.pip) return;
		if (on) {
			if (!g_pip.pip.isPictureInPictureActive) [g_pip.pip startPictureInPicture];
		} else {
			if (g_pip.pip.isPictureInPictureActive) [g_pip.pip stopPictureInPicture];
		}
		rc = 0;
	});
	return rc;
}

int peli_pip_active(void) {
	return g_pip && [g_pip isActive] ? 1 : 0;
}

void peli_pip_update(int paused, double position, double duration) {
	dispatch_async(dispatch_get_main_queue(), ^{
		if (!g_pip) return;
		g_pip.paused = paused != 0;
		g_pip.position = position;
		g_pip.duration = duration;
		[g_pip.pip invalidatePlaybackState];
	});
}

void peli_pip_enqueue_bgra(const void *data, int w, int h, int stride) {
	PeliPiPController *pip = g_pip;
	if (!pip) return;
	[pip enqueueBGRA:data width:w height:h stride:stride];
}

void peli_host_trim_memory(void) {
	PeliPiPController *pip = g_pip;
	if (pip && ![pip isActive]) {
		[pip releasePixelPool];
	}
	PeliVideoView *v = g_view;
	if (v) {
		[v releaseDrawable];
	}
}
