//go:build darwin

// AirPlay through AVPlayer and AVRoutePickerView (airplay.m, ADR-0068). Every
// function returns at once and does its work on the main queue; id names the
// player, and calls for any but the latest one are ignored.
#ifndef PELI_AIRPLAY_H
#define PELI_AIRPLAY_H

// The kinds of peliAirPlayEvent, as in airplay.go.
enum {
	PELI_AIRPLAY_SAMPLE,
	PELI_AIRPLAY_PICKER_OPENED,
	PELI_AIRPLAY_PICKER_CLOSED,
	PELI_AIRPLAY_ENDED,
	PELI_AIRPLAY_NO_WINDOW,
};

// peli_airplay_load makes a paused player for address and shows the picker.
void peli_airplay_load(long long id, const char *address);
void peli_airplay_play(long long id);
void peli_airplay_pause(long long id);
void peli_airplay_seek(long long id, double to);
void peli_airplay_volume(long long id, double to);
void peli_airplay_muted(long long id, int on);
void peli_airplay_release(long long id);

// Exported from airplay_apple.go, called on the main thread.
void peliAirPlayEvent(long long id, int kind, int external, int item, int control,
                      double position, double duration, char *domain, long code);

#ifdef __OBJC__
#import <AVFoundation/AVFoundation.h>
#import <AVKit/AVKit.h>
#include <TargetConditionals.h>
#if TARGET_OS_IPHONE
#import <UIKit/UIKit.h>
#define PeliView UIView
#else
#import <AppKit/AppKit.h>
#define PeliView NSView
#endif

// What differs by platform (airplay_darwin.m, airplay_ios.m). Main thread.

// peliAirPlayHost is the view the picker is put in, or nil with no window.
PeliView *peliAirPlayHost(void);
void peliAirPlayPreparePicker(AVRoutePickerView *picker, AVPlayer *player);
// peliAirPlayPress clicks the picker's own button.
void peliAirPlayPress(AVRoutePickerView *picker);
void peliAirPlayBeginAudio(void);
void peliAirPlayEndAudio(void);
#endif

#endif
