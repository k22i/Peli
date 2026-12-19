//go:build ios

#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>
#import <Network/Network.h>
#include "platform_ios.h"

int peli_dl_free_space(const char *dir, long long *out) {
	@autoreleasepool {
		NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:dir] isDirectory:YES];
		NSError *err = nil;
		NSDictionary *v = [url resourceValuesForKeys:@[NSURLVolumeAvailableCapacityForImportantUsageKey] error:&err];
		NSNumber *n = v[NSURLVolumeAvailableCapacityForImportantUsageKey];
		if (n != nil && n.longLongValue > 0) {
			*out = n.longLongValue;
			return 0;
		}
		NSDictionary *a = [NSFileManager.defaultManager attributesOfFileSystemForPath:url.path error:&err];
		NSNumber *f = a[NSFileSystemFreeSize];
		if (f == nil) return -1;
		*out = f.longLongValue;
		return 0;
	}
}

int peli_dl_exclude_backup(const char *path) {
	@autoreleasepool {
		NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path] isDirectory:YES];
		NSError *err = nil;
		return [url setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:&err] ? 0 : -1;
	}
}

static nw_path_monitor_t g_monitor;

void peli_dl_network_start(void) {
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		g_monitor = nw_path_monitor_create();
		nw_path_monitor_set_queue(g_monitor, dispatch_queue_create("peli.downloads.network", DISPATCH_QUEUE_SERIAL));
		nw_path_monitor_set_update_handler(g_monitor, ^(nw_path_t path) {
			int online = nw_path_get_status(path) == nw_path_status_satisfied;
			peliDownloadsNetwork(online, nw_path_is_expensive(path) ? 1 : 0);
		});
		nw_path_monitor_start(g_monitor);
	});
}

// UIKit's notifications, as internal/iosplayer does: Wails' application events
// are not seen under Peli's scene delegate (ADR-0059).
void peli_dl_lifecycle_observe(void) {
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
		[nc addObserverForName:UIApplicationDidEnterBackgroundNotification object:nil queue:nil
		            usingBlock:^(NSNotification *n) { peliDownloadsLifecycle(PELI_DL_BACKGROUND); }];
		[nc addObserverForName:UIApplicationDidBecomeActiveNotification object:nil queue:nil
		            usingBlock:^(NSNotification *n) { peliDownloadsLifecycle(PELI_DL_ACTIVE); }];
	});
}

// Main thread only.
static NSMutableDictionary<NSNumber *, NSTimer *> *g_timers;

static void end_task(unsigned long id) {
	NSNumber *key = @(id);
	NSTimer *t = g_timers[key];
	if (t == nil) return; // already ended
	[t invalidate];
	[g_timers removeObjectForKey:key];
	[UIApplication.sharedApplication endBackgroundTask:(UIBackgroundTaskIdentifier)id];
}

unsigned long peli_dl_background_begin(void) {
	__block unsigned long id = 0;
	void (^work)(void) = ^{
		if (g_timers == nil) g_timers = [NSMutableDictionary dictionary];
		__block UIBackgroundTaskIdentifier task = UIBackgroundTaskInvalid;
		task = [UIApplication.sharedApplication beginBackgroundTaskWithName:@"Peli downloads" expirationHandler:^{
			// Go flushes, then the task ends.
			peliDownloadsExpiring((unsigned long)task, 0);
			end_task((unsigned long)task);
		}];
		if (task == UIBackgroundTaskInvalid) return;
		id = (unsigned long)task;
		unsigned long key = id;
		NSTimer *timer = [NSTimer scheduledTimerWithTimeInterval:1.0 repeats:YES block:^(NSTimer *t) {
			NSTimeInterval left = UIApplication.sharedApplication.backgroundTimeRemaining;
			// Foreground reports a huge value, so only the real countdown fires.
			if (left < 5.0) {
				[t invalidate]; // once per task; the task itself stays until end
				peliDownloadsExpiring(key, 1);
			}
		}];
		g_timers[@(id)] = timer;
	};
	if (NSThread.isMainThread) work(); else dispatch_sync(dispatch_get_main_queue(), work);
	return id;
}

void peli_dl_background_end(unsigned long id) {
	if (id == 0) return;
	dispatch_async(dispatch_get_main_queue(), ^{ end_task(id); });
}

// ---- Background URLSession transfers ---------------------------------------

static NSString *const kBgSessionID = @"k22i.net.peli.downloads";

@interface PeliTransferMeta : NSObject
@property(nonatomic, copy) NSString *downloadID;
@property(nonatomic, copy) NSString *destPath;
@property(nonatomic, copy) NSString *resumePath;
@property(nonatomic) long long movedBytes;
@property(nonatomic, copy) NSString *moveErr;
@end

@implementation PeliTransferMeta
@end

@interface PeliDownloadDelegate : NSObject <NSURLSessionDownloadDelegate>
@property(nonatomic, strong) NSMutableDictionary<NSString *, NSURLSessionDownloadTask *> *tasks;
@property(nonatomic, strong) NSMutableDictionary<NSString *, PeliTransferMeta *> *metas;
@property(nonatomic, copy) void (^bgCompletion)(void);
@end

@implementation PeliDownloadDelegate

- (instancetype)init {
	if (!(self = [super init])) return nil;
	_tasks = [NSMutableDictionary dictionary];
	_metas = [NSMutableDictionary dictionary];
	return self;
}

- (void)URLSession:(NSURLSession *)session
      downloadTask:(NSURLSessionDownloadTask *)task
      didWriteData:(int64_t)bytesWritten
 totalBytesWritten:(int64_t)totalBytesWritten
totalBytesExpectedToWrite:(int64_t)totalBytesExpectedToWrite {
	NSString *dlID = task.taskDescription;
	if (dlID.length == 0) return;
	long long total = totalBytesExpectedToWrite > 0 ? (long long)totalBytesExpectedToWrite : 0;
	peliDownloadsTransferProgress((char *)dlID.UTF8String, (long long)totalBytesWritten, total);
}

- (void)URLSession:(NSURLSession *)session
      downloadTask:(NSURLSessionDownloadTask *)task
didFinishDownloadingToURL:(NSURL *)location {
	NSString *dlID = task.taskDescription;
	if (dlID.length == 0) return;
	PeliTransferMeta *meta = nil;
	@synchronized (self) {
		meta = self.metas[dlID];
	}
	if (!meta || meta.destPath.length == 0) return;

	NSFileManager *fm = NSFileManager.defaultManager;
	NSURL *dst = [NSURL fileURLWithPath:meta.destPath];
	NSError *err = nil;
	[fm removeItemAtURL:dst error:nil];
	if (![fm moveItemAtURL:location toURL:dst error:&err]) {
		meta.moveErr = err.localizedDescription ?: @"move failed";
		return;
	}
	NSDictionary *attrs = [fm attributesOfItemAtPath:meta.destPath error:nil];
	meta.movedBytes = [attrs[NSFileSize] longLongValue];
	if (meta.resumePath.length > 0) {
		[fm removeItemAtPath:meta.resumePath error:nil];
	}
}

- (void)URLSession:(NSURLSession *)session
              task:(NSURLSessionTask *)task
didCompleteWithError:(NSError *)error {
	NSString *dlID = task.taskDescription;
	if (dlID.length == 0) return;
	PeliTransferMeta *meta = nil;
	@synchronized (self) {
		meta = self.metas[dlID];
		[self.metas removeObjectForKey:dlID];
		[self.tasks removeObjectForKey:dlID];
	}

	int statusCode = 0;
	NSString *ct = @"";
	NSString *cd = @"";
	if ([task.response isKindOfClass:NSHTTPURLResponse.class]) {
		NSHTTPURLResponse *http = (NSHTTPURLResponse *)task.response;
		statusCode = (int)http.statusCode;
		ct = [http valueForHTTPHeaderField:@"Content-Type"] ?: @"";
		cd = [http valueForHTTPHeaderField:@"Content-Disposition"] ?: @"";
	}

	int cancelled = 0;
	NSString *errMsg = @"";
	if (error != nil) {
		if ([error.domain isEqualToString:NSURLErrorDomain] && error.code == NSURLErrorCancelled) {
			cancelled = 1;
		}
		NSData *resumeData = error.userInfo[NSURLSessionDownloadTaskResumeData];
		if (resumeData.length > 0 && meta.resumePath.length > 0) {
			[resumeData writeToFile:meta.resumePath atomically:YES];
		}
		errMsg = error.localizedDescription ?: @"transfer error";
	} else if (meta.moveErr.length > 0) {
		errMsg = meta.moveErr;
	}

	long long written = meta ? meta.movedBytes : (long long)task.countOfBytesReceived;
	long long total = task.countOfBytesExpectedToReceive > 0 ? (long long)task.countOfBytesExpectedToReceive : 0;
	peliDownloadsTransferDone((char *)dlID.UTF8String, statusCode, (char *)ct.UTF8String, (char *)cd.UTF8String,
	                          written, total, cancelled, (char *)errMsg.UTF8String);
}

- (void)URLSessionDidFinishEventsForBackgroundURLSession:(NSURLSession *)session {
	void (^completion)(void) = nil;
	@synchronized (self) {
		completion = self.bgCompletion;
		self.bgCompletion = nil;
	}
	if (completion) {
		dispatch_async(dispatch_get_main_queue(), completion);
	}
}

@end

static NSURLSession *g_bgSession;
static PeliDownloadDelegate *g_bgDelegate;

static NSURLSession *bg_session(void) {
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration backgroundSessionConfigurationWithIdentifier:kBgSessionID];
		cfg.sessionSendsLaunchEvents = YES;
		cfg.discretionary = NO;
		cfg.allowsCellularAccess = YES;
		g_bgDelegate = [PeliDownloadDelegate new];
		NSOperationQueue *q = [NSOperationQueue new];
		q.maxConcurrentOperationCount = 1;
		g_bgSession = [NSURLSession sessionWithConfiguration:cfg delegate:g_bgDelegate delegateQueue:q];
	});
	return g_bgSession;
}

// Called from build/ios/main.m when iOS wakes the app for background URLSession events.
void peli_dl_handle_bg_events(NSString *identifier, void (^completionHandler)(void)) {
	if (![identifier isEqualToString:kBgSessionID]) {
		if (completionHandler) completionHandler();
		return;
	}
	(void)bg_session();
	@synchronized (g_bgDelegate) {
		g_bgDelegate.bgCompletion = completionHandler;
	}
}

int peli_dl_transfer_start(const char *idCStr, const char *urlCStr, const char *headersJSON,
                           const char *destCStr, const char *resumeCStr, int wifiOnly) {
	@autoreleasepool {
		if (!idCStr || !urlCStr || !destCStr) return -1;
		NSString *dlID = [NSString stringWithUTF8String:idCStr];
		NSURL *url = [NSURL URLWithString:[NSString stringWithUTF8String:urlCStr]];
		if (dlID.length == 0 || !url) return -1;

		NSURLSession *session = bg_session();
		PeliTransferMeta *meta = [PeliTransferMeta new];
		meta.downloadID = dlID;
		meta.destPath = [NSString stringWithUTF8String:destCStr];
		meta.resumePath = resumeCStr ? [NSString stringWithUTF8String:resumeCStr] : @"";

		NSURLSessionDownloadTask *task = nil;
		if (meta.resumePath.length > 0) {
			NSData *resumeData = [NSData dataWithContentsOfFile:meta.resumePath];
			if (resumeData.length > 0) {
				[NSFileManager.defaultManager removeItemAtPath:meta.resumePath error:nil];
				task = [session downloadTaskWithResumeData:resumeData];
			}
		}
		if (!task) {
			NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url];
			req.allowsExpensiveNetworkAccess = wifiOnly ? NO : YES;
			if (headersJSON && headersJSON[0]) {
				NSData *data = [[NSString stringWithUTF8String:headersJSON] dataUsingEncoding:NSUTF8StringEncoding];
				NSDictionary *hdrs = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
				if ([hdrs isKindOfClass:NSDictionary.class]) {
					for (NSString *k in hdrs) {
						id v = hdrs[k];
						if ([k isKindOfClass:NSString.class] && [v isKindOfClass:NSString.class]) {
							[req setValue:(NSString *)v forHTTPHeaderField:k];
						}
					}
				}
			}
			task = [session downloadTaskWithRequest:req];
		}
		task.taskDescription = dlID;
		@synchronized (g_bgDelegate) {
			g_bgDelegate.metas[dlID] = meta;
			g_bgDelegate.tasks[dlID] = task;
		}
		[task resume];
		return 0;
	}
}

void peli_dl_transfer_cancel(const char *idCStr) {
	if (!idCStr || !g_bgDelegate) return;
	@autoreleasepool {
		NSString *dlID = [NSString stringWithUTF8String:idCStr];
		NSURLSessionDownloadTask *task = nil;
		PeliTransferMeta *meta = nil;
		@synchronized (g_bgDelegate) {
			task = g_bgDelegate.tasks[dlID];
			meta = g_bgDelegate.metas[dlID];
		}
		if (!task) return;
		NSString *resumePath = meta.resumePath;
		[task cancelByProducingResumeData:^(NSData *resumeData) {
			if (resumeData.length > 0 && resumePath.length > 0) {
				[resumeData writeToFile:resumePath atomically:YES];
			}
		}];
	}
}
