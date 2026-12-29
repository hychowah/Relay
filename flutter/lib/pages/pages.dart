/// The web page engine's interface: all that the rest of the client may use.
/// Inside this folder is how a tab's page is made, loaded, routed and read.
library;

export 'android_page_touches.dart' show pageTitleOnAndroid;
export 'browser_ad_block.dart' show AdBlockShield, BrowserAdBlock;
export 'browser_downloads.dart' show BrowserDownloads;
export 'browser_route.dart' show browserAddress, BrowserRoute, namedAddress;
export 'browser_transcript.dart'
    show paragraphStarts, transcriptPage, youtubeVideoId;
export 'links.dart' show chatLink, openLink;
export 'model_png.dart' show modelPng;
export 'page_keyboard.dart' show sendRelayKeys;
export 'page_surface.dart'
    show
        adBlockReport,
        AgentActivity,
        BrowserSurface,
        cueLasts,
        MemoryReading,
        PageFactory,
        PageMemory,
        PagePicture,
        PageSpec,
        PageSurface,
        vpnTabsOpen;
export 'site_icon.dart' show SiteIcon;
export 'vpn_sites.dart' show VpnSiteGate, VpnSites;
export 'web_page.dart' show createWebPage, readMemory, setLinksOpenTabs;
export 'windows_web_view.dart' show registerWindowsWebView, windowsPageNumbers;
