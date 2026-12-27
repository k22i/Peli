//go:build darwin

#import <Foundation/Foundation.h>
#import <TargetConditionals.h>
#import <UserNotifications/UserNotifications.h>
#if TARGET_OS_IOS
#import <UIKit/UIKit.h>
#else
#import <AppKit/AppKit.h>
#endif
#include "notify_apple.h"
#include "_cgo_export.h"

static NSString *const kPrefix = @"episode:";

// UNUserNotificationCenter throws in a process with no bundle (go test,
// wails3 dev's bare binary).
static BOOL available(void) {
    return NSBundle.mainBundle.bundleIdentifier != nil;
}

static char *string(NSDictionary *info, NSString *key) {
    id value = info[key];
    return (char *)([value isKindOfClass:NSString.class] ? [value UTF8String] : "");
}

@interface PeliNotifications : NSObject <UNUserNotificationCenterDelegate>
// Whoever had the center before (Wails sets one on iOS); what isn't a
// reminder goes on to it. Strong, as the center holds its delegate weakly.
@property (nonatomic, strong) id<UNUserNotificationCenterDelegate> next;
@end

@implementation PeliNotifications

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))completionHandler {
    if (![notification.request.identifier hasPrefix:kPrefix] && [self.next respondsToSelector:_cmd]) {
        [self.next userNotificationCenter:center willPresentNotification:notification withCompletionHandler:completionHandler];
        return;
    }
    // A banner even with Peli in front.
    completionHandler(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList |
                      UNNotificationPresentationOptionSound);
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
didReceiveNotificationResponse:(UNNotificationResponse *)response
         withCompletionHandler:(void (^)(void))completionHandler {
    UNNotificationRequest *request = response.notification.request;
    if (![request.identifier hasPrefix:kPrefix]) {
        if ([self.next respondsToSelector:_cmd]) {
            [self.next userNotificationCenter:center didReceiveNotificationResponse:response withCompletionHandler:completionHandler];
        } else {
            completionHandler();
        }
        return;
    }
    if ([response.actionIdentifier isEqualToString:UNNotificationDefaultActionIdentifier]) {
        NSDictionary *info = request.content.userInfo;
        peliNotifyTapped(string(info, @"profile"), string(info, @"type"), string(info, @"id"), string(info, @"videoId"));
    }
    completionHandler();
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center openSettingsForNotification:(UNNotification *)notification {
    if ([self.next respondsToSelector:_cmd]) {
        [self.next userNotificationCenter:center openSettingsForNotification:notification];
    }
}

// The tap that launched Peli is only delivered to a delegate set before
// launching ends, which is before any Go code of ours is sure to have run.
// iOS has no "will finish" notification, and Wails sets its own delegate
// inside didFinishLaunching, so there it is taken over straight after.
+ (void)load {
#if TARGET_OS_IOS
    NSNotificationName launching = UIApplicationDidFinishLaunchingNotification;
#else
    NSNotificationName launching = NSApplicationWillFinishLaunchingNotification;
#endif
    [NSNotificationCenter.defaultCenter addObserverForName:launching object:nil queue:nil usingBlock:^(NSNotification *note) {
        if (!available()) return;
        static PeliNotifications *delegate;
        static dispatch_once_t once;
        dispatch_once(&once, ^{
            UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
            delegate = [PeliNotifications new];
            delegate.next = center.delegate;
            center.delegate = delegate;
        });
    }];
}

@end

int peli_notify_permission(void) {
    if (!available()) return PELI_NOTIFY_UNSUPPORTED;
    __block UNAuthorizationStatus status = UNAuthorizationStatusNotDetermined;
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    [UNUserNotificationCenter.currentNotificationCenter getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
        status = settings.authorizationStatus;
        dispatch_semaphore_signal(done);
    }];
    dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
    switch (status) {
    case UNAuthorizationStatusNotDetermined: return PELI_NOTIFY_UNDETERMINED;
    case UNAuthorizationStatusDenied: return PELI_NOTIFY_DENIED;
    default: return PELI_NOTIFY_GRANTED; // authorized, provisional, ephemeral
    }
}

int peli_notify_request(void) {
    if (!available()) return PELI_NOTIFY_UNSUPPORTED;
    __block BOOL failed = NO;
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    [UNUserNotificationCenter.currentNotificationCenter
        requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionSound
                      completionHandler:^(BOOL granted, NSError *error) {
        failed = error != nil;
        dispatch_semaphore_signal(done);
    }];
    dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
    int permission = peli_notify_permission();
    // An error with nobody asked: the system won't let this bundle notify.
    if (failed && permission == PELI_NOTIFY_UNDETERMINED) return PELI_NOTIFY_UNSUPPORTED;
    return permission;
}

char *peli_notify_pending(void) {
    if (!available()) return NULL;
    NSMutableArray *entries = [NSMutableArray array];
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    [UNUserNotificationCenter.currentNotificationCenter getPendingNotificationRequestsWithCompletionHandler:^(NSArray<UNNotificationRequest *> *requests) {
        for (UNNotificationRequest *request in requests) {
            if (![request.identifier hasPrefix:kPrefix]) continue;
            // Kept by us: a time-interval trigger's nextTriggerDate counts from now.
            NSNumber *at = request.content.userInfo[@"at"];
            [entries addObject:@{@"ident": request.identifier, @"at": at ?: @0}];
        }
        dispatch_semaphore_signal(done);
    }];
    dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
    NSData *data = [NSJSONSerialization dataWithJSONObject:entries options:0 error:nil];
    if (!data) return NULL;
    return strndup(data.bytes, data.length);
}

static UNNotificationTrigger *triggerAt(NSDate *date) {
    NSTimeInterval wait = date.timeIntervalSinceNow;
    // A calendar trigger counts whole seconds, so one due very soon could
    // already be past and never show.
    if (wait < 60) {
        return [UNTimeIntervalNotificationTrigger triggerWithTimeInterval:MAX(wait, 1) repeats:NO];
    }
    // In UTC, so it stays the same moment if the time zone changes.
    NSCalendar *calendar = [NSCalendar calendarWithIdentifier:NSCalendarIdentifierGregorian];
    calendar.timeZone = [NSTimeZone timeZoneForSecondsFromGMT:0];
    NSDateComponents *parts = [calendar components:NSCalendarUnitYear | NSCalendarUnitMonth | NSCalendarUnitDay |
                                                   NSCalendarUnitHour | NSCalendarUnitMinute | NSCalendarUnitSecond
                                          fromDate:date];
    parts.calendar = calendar;
    parts.timeZone = calendar.timeZone;
    return [UNCalendarNotificationTrigger triggerWithDateMatchingComponents:parts repeats:NO];
}

int peli_notify_apply(const char *remove, const char *add) {
    if (!available()) return 1;
    NSArray *identifiers = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:remove length:strlen(remove)] options:0 error:nil];
    NSArray *items = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:add length:strlen(add)] options:0 error:nil];
    if (!identifiers || !items) return 1;
    UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
    if (identifiers.count) [center removePendingNotificationRequestsWithIdentifiers:identifiers];

    __block int result = 0;
    dispatch_group_t group = dispatch_group_create();
    // Completion handlers run on one queue of the center's, so result needs no lock.
    for (NSDictionary *item in items) {
        UNMutableNotificationContent *content = [UNMutableNotificationContent new];
        content.title = item[@"title"];
        content.body = item[@"body"];
        content.sound = UNNotificationSound.defaultSound;
        content.threadIdentifier = item[@"id"];
        content.userInfo = @{@"at": item[@"at"], @"profile": item[@"profile"], @"type": item[@"type"],
                             @"id": item[@"id"], @"videoId": item[@"videoId"]};
        NSDate *date = [NSDate dateWithTimeIntervalSince1970:[item[@"at"] doubleValue] / 1000];
        dispatch_group_enter(group);
        [center addNotificationRequest:[UNNotificationRequest requestWithIdentifier:item[@"ident"] content:content trigger:triggerAt(date)]
                 withCompletionHandler:^(NSError *error) {
            if (error) result = 1;
            dispatch_group_leave(group);
        }];
    }
    dispatch_group_wait(group, DISPATCH_TIME_FOREVER);
    return result;
}
