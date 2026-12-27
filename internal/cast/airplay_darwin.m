//go:build darwin && !ios

// The macOS half of airplay.m: the picker goes in the key window, and there
// is no audio session.

#include "airplay.h"

PeliView *peliAirPlayHost(void) {
	NSWindow *window = NSApp.keyWindow ?: NSApp.mainWindow;
	for (NSWindow *w in NSApp.windows) {
		if (window) break;
		if (w.isVisible && w.canBecomeMainWindow) window = w;
	}
	return window.contentView;
}

void peliAirPlayPreparePicker(AVRoutePickerView *picker, AVPlayer *player) {
	// On macOS the picker routes the player it is given, not the system.
	picker.player = player;
	picker.routePickerButtonBordered = NO;
}

static NSButton *button(NSView *view) {
	if ([view isKindOfClass:NSButton.class]) return (NSButton *)view;
	for (NSView *sub in view.subviews) {
		NSButton *found = button(sub);
		if (found) return found;
	}
	return nil;
}

void peliAirPlayPress(AVRoutePickerView *picker) {
	[picker layoutSubtreeIfNeeded];
	[button(picker) performClick:nil];
}

void peliAirPlayBeginAudio(void) {}
void peliAirPlayEndAudio(void) {}
