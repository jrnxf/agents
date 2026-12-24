// The Dock tile plug-in of the app icon setting (desktop shell spec 5.25).
// The Dock loads it from Contents/PlugIns, also while tiller is closed, and
// it draws the chosen tile. Without it, the Dock of a closed app shows the
// icon of the bundle, and the Dark, Clear and Tinted icon styles of macOS 26
// restyle that icon. An image that a plug-in or a running app sets is not
// restyled.
//
// The main process writes the choice to the user defaults of the app (the
// key AppIcon) and posts a distributed notification. desktop/scripts/
// package.ts builds this file, with APP_ID and the names of the tiles from
// desktop/identity.ts and desktop/contract.ts.

#import <AppKit/AppKit.h>

#ifndef APP_ID
#error "APP_ID must be defined by the build."
#endif
#ifndef APP_ICONS
#error "APP_ICONS must be defined by the build."
#endif
#ifndef DEFAULT_APP_ICON
#error "DEFAULT_APP_ICON must be defined by the build."
#endif

static NSString *const kKey = @"AppIcon";

@interface TillerDockTile : NSObject <NSDockTilePlugIn>
@property(strong) NSDockTile *tile;
@end

@implementation TillerDockTile

- (void)setDockTile:(NSDockTile *)dockTile {
  NSDistributedNotificationCenter *center =
      [NSDistributedNotificationCenter defaultCenter];
  if (dockTile == nil) {
    [center removeObserver:self];
    self.tile = nil;
    return;
  }
  self.tile = dockTile;
  [center addObserver:self
             selector:@selector(iconChanged:)
                 name:@APP_ID ".app-icon"
               object:nil
   suspensionBehavior:NSNotificationSuspensionBehaviorDeliverImmediately];
  [self show];
}

- (void)iconChanged:(NSNotification *)note {
  [self show];
}

/** The saved choice, or the default for a value that is not a tile name. */
- (NSString *)chosenIcon {
  CFStringRef app = CFSTR(APP_ID);
  CFPreferencesAppSynchronize(app);
  id held = CFBridgingRelease(
      CFPreferencesCopyAppValue((__bridge CFStringRef)kKey, app));
  NSArray<NSString *> *icons = @[ APP_ICONS ];
  if ([held isKindOfClass:[NSString class]] && [icons containsObject:held]) {
    return held;
  }
  return @DEFAULT_APP_ICON;
}

- (void)show {
  NSDockTile *tile = self.tile;
  if (tile == nil) return;
  NSString *icon = [self chosenIcon];
  NSImage *image =
      [[NSBundle bundleForClass:[self class]] imageForResource:icon];
  if (image == nil) {
    // No image: the Dock shows the icon of the bundle.
    tile.contentView = nil;
  } else {
    NSImageView *view = [NSImageView imageViewWithImage:image];
    view.imageScaling = NSImageScaleProportionallyUpOrDown;
    view.frame = NSMakeRect(0, 0, tile.size.width, tile.size.height);
    tile.contentView = view;
  }
  [tile display];
}

@end
