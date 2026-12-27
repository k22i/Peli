#import <UIKit/UIKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include "picker_ios.h"
#include "_cgo_export.h"

@interface PeliBackupPicker : NSObject <UIDocumentPickerDelegate>
@end

@implementation PeliBackupPicker
- (void)documentPicker:(UIDocumentPickerViewController *)controller didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls {
    const char *path = urls.firstObject.path.fileSystemRepresentation;
    peliBackupPicked((char *)(path ? path : ""));
}
- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)controller {
    peliBackupPicked((char *)"");
}
@end

// The picker holds its delegate weakly.
static PeliBackupPicker *peliBackupDelegate;

static int peliBackupPresent(UIDocumentPickerViewController *(^make)(void)) {
    __block int rc = -1;
    void (^present)(void) = ^{
        id delegate = UIApplication.sharedApplication.delegate;
        UIWindow *window = nil;
        @try { window = [delegate valueForKey:@"window"]; } @catch (NSException *e) {}
        UIViewController *top = window.rootViewController;
        while (top.presentedViewController) top = top.presentedViewController;
        if (!top) return;
        if (!peliBackupDelegate) peliBackupDelegate = [[PeliBackupPicker alloc] init];
        UIDocumentPickerViewController *picker = make();
        picker.delegate = peliBackupDelegate;
        [top presentViewController:picker animated:YES completion:nil];
        rc = 0;
    };
    if (NSThread.isMainThread) present();
    else dispatch_sync(dispatch_get_main_queue(), present);
    return rc;
}

int peli_backup_export(const char *path) {
    @autoreleasepool {
        NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path]];
        return peliBackupPresent(^{
            return [[UIDocumentPickerViewController alloc] initForExportingURLs:@[url] asCopy:YES];
        });
    }
}

int peli_backup_import(void) {
    @autoreleasepool {
        return peliBackupPresent(^{
            // Any data: .pelibackup is not a type iOS knows.
            UIDocumentPickerViewController *picker =
                [[UIDocumentPickerViewController alloc] initForOpeningContentTypes:@[UTTypeData] asCopy:YES];
            picker.allowsMultipleSelection = NO;
            return picker;
        });
    }
}
