//go:build ios

// The iOS half of airplay.m: the picker goes in the key window, and the audio
// session the libmpv player and its Picture in Picture use (host_ios.m) is put
// back as it was afterwards.

#include "airplay.h"

static UIWindow *keyWindow(void) {
	UIWindow *first = nil;
	for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
		if (![scene isKindOfClass:UIWindowScene.class]) continue;
		for (UIWindow *w in ((UIWindowScene *)scene).windows) {
			if (w.isKeyWindow) return w;
			if (!first) first = w;
		}
	}
	return first;
}

PeliView *peliAirPlayHost(void) { return keyWindow(); }

void peliAirPlayPreparePicker(AVRoutePickerView *picker, AVPlayer *player) {
	picker.prioritizesVideoDevices = YES;
	// Present but unseen: the system's sheet or popover is what shows.
	picker.tintColor = UIColor.clearColor;
	picker.activeTintColor = UIColor.clearColor;
}

static UIControl *button(UIView *view) {
	if ([view isKindOfClass:UIControl.class]) return (UIControl *)view;
	for (UIView *sub in view.subviews) {
		UIControl *found = button(sub);
		if (found) return found;
	}
	return nil;
}

void peliAirPlayPress(AVRoutePickerView *picker) {
	[picker layoutIfNeeded];
	[button(picker) sendActionsForControlEvents:UIControlEventTouchUpInside];
}

static AVAudioSessionCategory savedCategory;
static AVAudioSessionMode savedMode;
static AVAudioSessionCategoryOptions savedOptions;
static AVAudioSessionRouteSharingPolicy savedPolicy;

void peliAirPlayBeginAudio(void) {
	AVAudioSession *s = AVAudioSession.sharedInstance;
	if (!savedCategory) {
		savedCategory = s.category;
		savedMode = s.mode;
		savedOptions = s.categoryOptions;
		savedPolicy = s.routeSharingPolicy;
	}
	// Long-form video is what has the picker offer TVs for this app's video.
	[s setCategory:AVAudioSessionCategoryPlayback
	          mode:AVAudioSessionModeMoviePlayback
	    routeSharingPolicy:AVAudioSessionRouteSharingPolicyLongFormVideo
	       options:0
	         error:nil];
}

// The player keeps the session active for as long as its picture is up
// (host_ios.m's views), and has let it go once that is gone.
static BOOL playerIsOpen(void) {
	Class gles = NSClassFromString(@"PeliVideoView"), metal = NSClassFromString(@"PeliMetalView");
	for (UIView *v in keyWindow().rootViewController.view.subviews)
		if ((gles && [v isKindOfClass:gles]) || (metal && [v isKindOfClass:metal])) return YES;
	return NO;
}

void peliAirPlayEndAudio(void) {
	if (!savedCategory) return;
	AVAudioSession *s = AVAudioSession.sharedInstance;
	BOOL open = playerIsOpen();
	// AVPlayer activated the session to play: with no player to hold it,
	// give other apps their sound back.
	if (!open) [s setActive:NO withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation error:nil];
	[s setCategory:savedCategory mode:savedMode routeSharingPolicy:savedPolicy options:savedOptions error:nil];
	if (open) [s setActive:YES error:nil];
	savedCategory = nil;
	savedMode = nil;
}
