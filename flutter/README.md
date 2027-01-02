# Relay Flutter client

The Flutter app is Relay's main client, made for the Mac. It holds your tabs
and the chat with the agent; your own apps and public websites show in the
system's web views beside it. Every model call and key stays with the Relay
service on your own machine, which the app can reach over your private
Tailscale network. The app needs macOS 14 or later. Windows uses
Relay's web page; a Windows desktop build is in testing.

To build, test or publish the app, see the [development guide](../docs/development.md).

## Chat

Chat supports history, search and Trash, provider/model selection, conversation
thinking effort, bots with app scopes, memory editing, lasting preferences and
decisions the agent remembers without being asked (each shown under its reply,
with Undo to return to the value before it; Relay keeps what you undo privately,
for tests, until you press the bin there and then **Forget for good**, or its
chat is deleted), [projects](#projects), a mark for a wrong answer, which makes
a private [test case](#test-cases) of it, forwarding, Markdown with equations
and citations, saved sources with their revisions and highlights,
checkpoints and app search. Desktop chat width is saved, and chat can fill the
window on its own (chat-only mode); phones use an overlay, and while it is
closed a slim progress line with Stop shows what the agent does, only while it
works.

The button under the message box names the model that answers. Press it to
switch to another provider that has a key, for every chat, or to set how hard
the model thinks and how long its answers are. You can write your next message
while Relay works; it stays in the box until you send it. **Stop** or Escape
ends the reply. A chip in the box shows the page that goes with your message;
press it to leave the page out.

Above each answer, Relay lists the steps it took, such as the page it read or
the files it searched, each with its result. Press a step for what it was given
and got back, with **Copy raw data** for its whole record. Press the line above
the steps to fold them; **Hide all steps** in the conversation's options does
so for every answer until Relay restarts.

Devices share one server. The conversation last opened on any device opens on
each device when it starts or comes back to the front, unless that device chose
or sent in a chat meanwhile. A new chat is not saved until its first message, so
it stays open on its device but a restart opens the last saved one. Opening
chat on a conversation with no message, and not chosen on this device, for an
hour, and no reply running, starts a new one with the same bot and project; the
draft stays.

**Workspace menu → Appearance** sets Relay's own screens to System (the
default), Light or Dark, saved per device. System follows the device's
appearance as it changes. Pages from apps and websites keep their own look, and
the Mac title bar follows macOS. On the Mac and Windows it also holds
[Hide top bar](#full-screen). On Android, under **Tools**, it holds **Full
screen**, saved on the phone, which hides the status bar and gives its place,
up to the camera, to the page; the back and home buttons stay. [Show frame
rate](#frame-rate) is there too.

On Android one bar sits at the bottom of the screen, in reach of the right
thumb. The shown tab is a pill on its left: a tap opens the search box with its
address, and holding it reloads the page. While you hold, the pill fills; while
the page reloads, a spinner and a thin line along the top of the bar show it,
and an app keeps a faded picture of its screen until it is back. If the reload
fails, the pill says so, and an app's page offers Try again, as it does when
the app did not open the first time. Once a second tab was shown, a button
beside the pill shows the icon of the tab shown before; a tap shows that tab,
and a second tap goes back. Then come **Tabs**, with the number of open tabs,
**Chat** and **Tools**. Lists open upward with the likeliest pick nearest the
thumb: the search box's best match sits right above it, and **Tabs** lists the
open tabs by last use, the shown one at the bottom and the one before it just
above, each with a close button. A closed tab's row slides away and folds shut,
so you see it go. Beside the open search box, **New tab** opens the pick in a
new tab, as Ctrl does on a keyboard, and a copy button at the box's end copies
its text, such as the page's address. **Tools** holds the page's own Record,
Report, Back, Forward, VPN and Reload at the foot, with the workspace menu
above them as tiles that all sit in the lower half of the screen; Appearance
and Tabs open their settings inside the sheet. Android's back gesture closes the tab search,
the list of conversations or the chat when one is open, then goes back to the Browser page before, or one
step back inside a connected app that supports it; with nothing to go back to,
it leaves Relay as usual.

The row under an answer copies it, marks it as wrong, asks the question again,
shows its project and says when it came. **Ask again** sends the same question
as a new message, with the page as it is now and the screenshot it had; **Try
again** does so for an answer that was stopped or failed. Both are off for a
question whose screenshot was sent without its page, because Relay did not save
which app that came from.

Your conversations are listed beside the chat where it is wide enough, as in
chat-only mode, and otherwise over it, behind the clock button. Search looks
through titles and messages. **Move to Trash** takes a second, red press, there
or in the conversation's options; **Undo** brings the conversation back, and
Trash keeps it for 24 hours. A new conversation shows your last three, where
the list is not beside it, and, while the open page goes along, questions about
it that are sent as you press them.

## Projects

Relay works out which of your projects each message is about. Each reply shows
its project, and the button under the chat's title shows the last one. A project
is separate from a bot: chats with different bots can share one.

- **Relay chooses** is how a chat starts. The next message begins in the last
  one's project, and changes when it is clearly about another. When Relay cannot
  tell which project a decision is for, it asks and saves nothing.
- **Your choice** in the button's menu holds for the whole chat, old messages
  too, and Relay never changes it. The button is then in colour. The menu also
  creates a project or opens its screen; **Workspace menu → Projects** lists
  them all.
- The project's name under a reply is a button: press it to put the reply in the
  right one. What it saved in the wrong project moves along, and so does your
  message before it when the decision came from there. If nothing was saved in a
  project, Relay checks your message again. With **No project**, what it saved
  in the project is taken back. A shared memory stays shared, and the answer
  stays as it was. Saying "that was for the hand" also moves your message and
  what it saved.
- **Decisions** are saved in the message's project ("Remembered in Arm: …"). A
  message sees its own project's memories, its bot's and the shared ones. A
  project's value beats a bot's, which beats a shared one.
- **Memory changes** appear under a reply when Relay thinks something you
  said or edited needs new wording. **Review changes** shows your message,
  the current wording and the proposed replacement. You can edit it and
  choose which changes to approve or dismiss. **Approve all** saves the whole
  group together. Until approval, the old wording still applies. If a memory
  changes elsewhere, review the remaining suggestions again. **Undo** restores
  the earlier wording. **Memory** shows when you approved the change.
- **Comparing:** name another project in your message and Relay can read that
  project's page and memories. It saves nothing there.
- **Old chats:** the agent can look up messages of the same project and those in
  none. A message in no project finds only those in none. It always sees its own
  chat, so after a change of topic the earlier messages are still there.
- **The page** holds up to 4,000 characters, which the agent reads with every
  message in the project. Only you change it. The agent suggests a change, which its
  reply shows with **Review**: accept it, edit it first, or dismiss it. Until
  you accept it, other chats do not answer from it. When the page changes in the
  meantime, the suggestion goes.
- **Forget** removes a memory with its earlier and undone values, and any waiting
  suggestion or older copy of a page that may hold them. The page stays as you
  wrote it, and the agent keeps reading it. Where a line plainly says the same,
  Relay marks the project in **Projects** and offers **Take out** or **Keep**.
  It can miss other wording.

Only you create projects. They cannot be deleted yet, and the web page does not
show them.

## Test cases

**Workspace menu → Test cases**, on a computer only, shows whether another
version of Relay's memory would have got an answer right where this one was
wrong.

- **To review:** each answer that you or the agent marked as wrong becomes a
  test case, and so does one whose project you corrected. Where it can, Relay
  proposes the right answer from what you had said before. Otherwise you pick
  the message that decided it. You then confirm, change or dismiss the test
  case.
- **Confirmed** test cases are the ones that comparisons use. You can hold one
  back, or delete it.
- **Comparisons** of two to four versions show what differs between them, which
  got it right, and how long each took. Where Relay cannot tell whether a result
  is right, you judge it before you see which version gave it.

A comparison is started with a command, which the screen gives you to copy, on
the computer that runs Relay. One with a real model first shows what private
text would go to which company. Nothing is sent until you allow that comparison,
with a limit in dollars, and you can stop it at any time.

Relay makes test cases only when its data folder is private: outside every Git
checkout, which the default folder is not, and closed to other accounts. The
screen says so when it makes none.

A test case goes with its chat, and shows no text while that is in Trash. Relay
also takes what you forget out of test cases, though it can miss other wording.

## Tabs

Ctrl+T (Cmd+T on the Mac) opens a new tab, as the toolbar's **New tab**
button does. Ctrl+` (Cmd+` on the Mac) shows the tab or split shown before
the current one; pressed again, it goes back.

App tabs keep their views until closed, and tabs are saved as they change.
Every start, including an update
restart, reopens the previous tabs and their views, split tabs included, the
conversation, the draft and the chat panel as it was left; the Mac window keeps
its size and position. Only the last active tab loads, with every pane of its
split; the other tabs keep their names (a website without a saved title shows
its site, such as github.com) and load when shown or when the agent needs
them, so a start with many tabs costs no more than one. A tab you pick
while the tabs reopen stays selected, and the conversation does not wait for
the tabs. A tab that fails to load stays with the error; clicking it or Reload
tries again, and when Relay answers again after a lost connection, the tab on
screen tries by itself while a saved conversation is open. A tab whose app is
not registered is reported; **Reconnect** retries it during that run. A start
that cannot reach the backend, as when a phone opens before its network is up,
tries again every second.

Each device keeps its own tabs and saves them on the server; the new tab page
lists the other devices, and **Open ⟨device⟩'s tabs here** opens a copy beside
the tabs already open. Nothing follows live afterwards. Saved tabs, like the
browsing history, are not given to the agent.

A Browser tab off screen for 30 minutes unloads to free its memory,
unless its page plays sound; its time off screen counts from when it falls
silent. It keeps its address and title, and loads again, without a new history
visit, when shown or when the agent reads it. Back and Forward still work then,
and after a restart: each tab's list is a small file on this device, deleted
when the tab closes, and never sent or saved with your tabs. On the Mac and
Android that file can hold what a form sent, so a tab that has shown a password
field, or the page a sent form led straight to, comes back without its list. Unloading loses text typed in the
page but not sent, and closes the tab's popup windows. If the new load fails,
as when the network is not back after waking, the tab stays unloaded with the
error; clicking it, Reload, Go or the agent showing a view in it tries again. A
VPN tab loads again on the VPN. On the Mac and Windows the web view itself
says whether a page plays sound, from any player in it; on Android only the
page's own audio and video elements are seen. The agent's first read of an
unloaded tab waits for the page, so a slow page can run past the read's time
limit; reading again works.

**Workspace menu → Tabs → Tab limits…** sets the most tabs that
stay loaded and, on desktop (macOS and Windows), the most memory all tabs'
pages may use together
(a web process that tabs share counts once; Relay's own window does not
count). Both are off by default and saved per device. Past either limit, Relay
unloads the tab you used longest ago, a website's or an app's, as above; tabs
on screen and pages playing sound stay loaded. Pages that stay loaded off
screen do not count toward the limits, so they never push out the tab you
just left. An app tab loads again at its
saved report or view; anything else in its view is lost, as after a restart.
When the app cannot show the saved view, as when its own data cannot be
reached yet after waking or a network change, the tab shows the app's own
screen, as a new tab of the app does, instead of an error.

The same dialog's **Open tabs** caps the tab strip itself, also off by
default and saved per device. Past it, Relay closes the tab you used longest
ago; tabs on screen, in a split, playing sound or holding a number key stay
open. The dialog says how many tabs saving a lower cap closes at once.

A Browser tab shows the website's own icon once the page has loaded, in the
strip, in a split pane's title and in the tab search's list; until then,
and for a site whose icon Relay cannot draw (such as one that has only an SVG
icon), it shows the globe. An unloaded tab keeps its icon, and so does a tab
not yet loaded after a restart: each tab's icon is kept as a small file on
this device, deleted when the tab closes, and never sent or saved with your
tabs. An app that publishes an icon shows it on its tabs, in the new tab page
and in the toolbar search; other apps show the grid.

Tabs share the strip like a browser's: they narrow as more open. Once they
reach their narrowest, the strip shows the tabs that fit, always with the
selected one among them, and a counter at each end says how many tabs are
hidden past it; click a counter to pick or close one of them from a list.
On a phone the selected tab shows with one counter for all the others.
The mouse wheel or a swipe over the strip moves along it one tab at a time.
A narrow tab shows its close button only while selected. On desktop, drag a
tab along the strip to move it; the other tabs make room, and the new order
is saved.

**Workspace menu → Tabs → Newest tab first**, off by default and saved per
device, slides each tab you click or open, or the agent opens, to the left end
of the strip. Restoring, closing and split changes keep the order; Reduce
Motion skips the slide.

On macOS and Windows, **Show tab memory** in the Workspace menu puts each tab's
memory on its chip while it is on (Activity Monitor's physical footprint on
macOS; Task Manager's private working set on Windows), except when many tabs
make the chips narrow. Nothing is read while it is off or Relay is not the
active app.

On macOS and Windows, resting the pointer on an app's or a website's tab for
half a second shows its card: the title, a picture of the page when the tab
is off screen, up to half the window in size (none for a PDF in Relay's
viewer on the Mac), and the memory of its web process (whole, when
tabs share one), of all pages and of Relay itself. An unloaded tab's card
shows the picture kept of its page and says it is unloaded, or that it is
loading again, or why loading failed. While a card shows a picture, the page
on screen dims behind it, so the two never blend.

On macOS and Windows, Relay keeps a picture of each tab's page on this
device, so an unloaded tab, or one not yet loaded after a restart, still
shows what its page looked like. It takes one when you leave a tab, at most
once in five minutes for the same page, and just before Relay unloads a tab;
never on a timer. A picture is 1000 pixels wide, sharp enough to read the
page's text. None is kept of a VPN tab or of a page with a password field,
and a tab's picture is deleted when the tab closes. Pictures are never sent
or saved with your tabs.

### Experimental address switching

On Mac, Windows and Android, turn on **Workspace menu → Tabs → Address
switching (experimental)** to switch pages by address or by clicking a tab.
Click the shown tab's pill to see open pages, including splits, in order of
last use. The current tab sits nearest the field, followed by the tab you
just left. Tabs you haven't shown since starting Relay come last. Type a
title or address to search. In a wide window,
**Open beside current page** puts a second page alongside the first. Every
address opens in a tab of its own: a typed one, a link from chat or an app,
and a click or tap on a page's link that leaves the page. An exact address brings
back its open page on the same network, and a link opened in the background,
as by middle-click, then opens nothing. A jump within the page, a form, and
the page's own scripts and redirects stay in the tab.

The existing tab limits still apply: they unload or close the tabs used longest
ago as new ones open. An unloaded Browser page reopens at its saved address.

### Tab search

Ctrl+Shift+F (Cmd+Shift+F on the Mac) opens the toolbar's search box in place
of the shown tab's pill. It searches this device's open tabs and also takes a
web address ([Browser](#browser)); a click on the pill opens it with the tab's
address. The ranked list omits the current tab. Tap **×** beside a matching
tab to close it and keep searching.
The box forgets what you typed when it closes. Words match as you type: a tab is
listed when every word is in its title, its address or its page's text. A word
of three letters or more also matches when its letters come in order within
one word of the title or address ("ghub" finds GitHub), and a word of four
letters or more when it is a typo away from one ("githbu" finds GitHub). App
tabs match by title only. Once you type, the toolbar's box also lists, below
the matching tabs, the apps that are not open whose name matches the same
way; picking one opens it in a tab of its own. On macOS and Windows, a picture of the highlighted
tab's page, or of the tab Enter would show, stands beside the list, across
most of the window's free side, and the page on screen dims behind it.

A moment after you pause, Relay also matches by meaning (semantic search),
across English, Japanese and Chinese: "apple" also finds a page about りんご,
without any of the typed words. A tab whose title is what you typed comes
first. In the toolbar's box the other tabs keep the order words give them, and
a tab found only by meaning is added below them, so a row keeps its number. A
split pane's **Show another tab here** searches the open tabs only, for that
pane, and ranks the other word and meaning matches together, so a page close
in meaning can come before a weak word match. Arrow keys or the mouse move the
highlight through the list, Enter or a click shows the tab, and Esc closes the
search.

To match by meaning, each Browser page's title and text go to the Relay
service as the page loads, where a model on its computer's GPU reads them;
they go no further. Pages in a VPN tab and pages with a password field are
never sent; a field in another site's frame, or one added after the page
loads, is not seen. When Relay cannot match by meaning, the list says so and
words still match. **Search tabs by meaning**, under Tabs in the workspace
menu, turns meaning search off for every device, which frees the memory its
model uses, and on again. A tab not loaded since Relay started matches by its
title and address, and by meaning while the Relay service still holds its
page; after the service restarts, its meaning matches once the tab has loaded.

Relay remembers which site or app you pick for a search on this device.
For example, if you type “maps” and pick a particular site, Relay gives
that site priority the next time you type “maps” or even “ma”.

### Number shortcuts

On Mac and Windows, press Cmd+1 or Ctrl+1 respectively to give the current
tab or split view the number 1. You can use any free digit from 0 to 9.
Press the shortcut from another tab to switch back. If you closed the tab,
the shortcut reopens it. A website reopens at its last address with its
saved VPN setting. Shortcuts stay on this device across restarts.

Tap the shortcut on its own tab to unbind the number. To keep it from
unbinding, hold the shortcut until the ring fills (0.6 seconds), then
release to lock it. A locked tab takes no other number. Hold and release
again to unbind it.

When a press changes the shown tab's number, or its lock refuses the press, a
card near the top of the window says so: bound, locked, unbound or still
locked. The tab shows its number in a frame, solid with a lock when locked.

## Split view

On desktop only, drag a tab onto a page to split it. A new split tab opens in
the tab strip. The page's edge nearest the pointer (left, right, top or bottom)
is where the tab goes, and the highlighted half shows it. Dropped in the
middle of a pane, the tab takes that pane's place instead, or trades places
with it when it is already in the split. Drop more tabs onto any pane to split
it again, side by side or stacked; dropping a tab that is already in the split
on an edge moves it. The split tab has an accent outline and a small map of
its panes, with the last selected pane filled.

Each pane has a title row with two buttons, which work whether or not the
pane is selected. **Show another tab here** turns the pane's title into a
[tab search](#tab-search): before you type it lists every open tab outside the
split, and as you type only the best matches; the tab you pick takes the
pane, and **Choose an app…** at the end opens the app picker there. **Remove
from split view** takes the pane out: its neighbour takes the space and its
tab stays open, and a split left with one pane ends.

Click a pane to select it; the selected pane is the tab the chat's page context
and the agent's navigation use. The toolbar acts on the selected pane: its pill
shows that pane's tab, and Back, Forward, Reload and the pill's buttons work on
its page. Panes keep only their title rows, so selecting a pane never resizes a
page.
Drag a divider to resize its two sides, or double-click it to return to half
and half; split tabs and their dividers are restored with the tabs.

Click an app's own tab to show it full screen, and the split tab to return to
the split. Closing the split tab ends the split and keeps every app open. Drag
a tab from the split down onto the page and back to the tab strip to take it
out; moving it along the strip keeps it in the split; closing an app's
tab takes it out of every split. Narrow windows show only the selected tab.

## Full screen

On the Mac, the window's green button puts Relay in full screen. On Windows,
press F11, also while a page has the keyboard: the window covers the whole
screen, taskbar and title bar included, and Relay's toolbar and chat stay.
F11 again gives the window back as it was. On Android, **Workspace
menu → Appearance → Full screen** hides only the phone's status bar.

On the Mac and Windows, **Workspace menu → Appearance → Hide top bar**, or
Cmd+Shift+B on the Mac (Ctrl+Shift+B on Windows), slides the toolbar up out of
view, leaving the page the whole height. A thin edge stays at the top: move the
pointer onto it and the toolbar slides back down, and it slides away again a
moment after the pointer leaves it. It stays out while the search box or the
menu is open. The choice is saved per device; turn
it off the same way. On Windows the key reaches Relay only while a page does
not have the keyboard.

## Frame rate

On Android 12 and later, **Workspace menu → Appearance → Show frame rate**
shows how many frames a second the phone draws, web pages included, at the top
right. It turns to a warning after a second in which a frame came late, and
says **Still** when nothing moves.

## Browser

Browser tabs open public websites; a top-level navigation from a public tab to
a private address is checked (the Browser's address rule). All pages except VPN
and local tabs share WebKit's persistent website data, which keeps cookies
between starts.

On Mac, Windows and Android, a **local tab** opens pages served by the
computer running the Relay backend. Type an address such as `localhost:9766`
or follow a `localhost` or `127.0.0.1` link in chat, in an app such as Coding
sessions or in another local tab. On Windows Relay opens the page at the address
you typed or followed. On the Mac and Android it shows the page as
`relay.localhost:9766`: the server must accept that name, and a redirect to
plain `localhost` is refused.
A public page's link to a local address stays refused, and the agent cannot
open one, though it can read a local tab you opened. A local tab shows only
those pages: a link to a public site opens in a new tab. On the Mac, images and
scripts a local page takes from public sites come through the Relay backend and
NordVPN, so they load only while NordVPN is on. On Android a local tab loads
images and scripts only from `relay.localhost`. Local tabs have no VPN switch.
Through the Relay backend, any device on your tailnet can reach that
computer's localhost pages.

The toolbar's pill shows the shown tab's title and, for a Browser tab, its
site. A click on it, or Ctrl+L (Cmd+L on the Mac), opens the toolbar's search
box in its place with the whole address selected, so typing replaces it. An
address or search typed there opens in the selected
Browser tab, or from an app's tab in a new Browser tab. Once you type, the box
lists the open tabs that match, found as the [tab search](#tab-search) finds
them, with the matching apps that are not open below them, and beside them the pages visited before, best first by how often and how
recently each was visited; an address opened from the box counts more than a
followed link, and pages the agent opens in a Browser tab count as visits too.
A visited page that an open tab shows is listed only as that tab. In a list
narrower than 600 pixels the tabs stand above the pages. As in Chrome, the best
visited page's address fills in after what you type when it starts with it,
with the filled-in part selected; Backspace or Esc removes it, and a paste
fills nothing in.

The list's top row says what Enter does: switch to the open tab that shows the
filled-in page, or, with nothing filled in, to the tab whose title is or starts
with what you typed; otherwise open what the field shows. Down moves into the
list, Up and Down move within a column, Left and Right between the tabs and the
pages, and moving the mouse over a row highlights it too. Enter or a click
opens the highlighted row: a tab switches to it, a page opens as a typed
address does. With Ctrl (Cmd on the Mac) held, Enter or
a click opens the typed text, a page or a Browser tab's page in a new tab
instead; an app's tab still switches. On the desktop, Alt+1–9 (Option on the
Mac) opens that tab or app and Alt+Shift+1–9 that page; the numbers show while Alt is
held.
Esc, Enter or a pick closes the box and gives the keyboard back to the page.
The history is kept on the Relay server, one entry per address, so every device
using that server shares it. The agent and app integrations never get it. Pages
not visited for 90 days drop out unless **Stored data** says otherwise. Past
10,000 pages, those visited longest ago drop out first.

### New tabs and popup windows

On macOS and Windows, a link opens in a new Relay tab beside its tab: a link
or page that asks for a new tab, a Cmd-click (Ctrl-click on Windows), a
middle-click, or the link menu's **Open Link in New Tab**. As in Chrome, the
menu item, Cmd/Ctrl-click and middle-click open it behind the shown tab; the
others, and a Cmd/Ctrl-click or middle-click with Shift held, show it. A tab
a VPN tab opens is a VPN tab. The new tab loads the address on its own, so
the page that opened it cannot reach it. On macOS, a form that a page sends to
a new tab loads in that page's own tab instead, so its data is kept.

On macOS, a page in a Browser tab that opens a sized window on a user
action (`window.open` with a width or height), as **Continue with Google**
does, gets its own popup window titled with the site's host, beside its tab.
On Android the popup shows over the app, under a bar that names its site and
has Close.
The page and its popup can talk to each other and share sign-in. The popup
closes when its page closes it, when the user closes it, or when its tab or the
main window closes. Popup pages follow the Browser's address rule, and windows
that pages open without a user action stay blocked. On Windows, a sized window
loads in the same tab, and the link menu has only **Open link in new tab**.
A page dialog or file chooser raised inside a popup window is not shown.

A web link in chat, or one in an app's view that leaves the app's own site,
opens in a new Relay tab that is shown at once. A mail link opens the mail
app.

### Downloads

Browser tabs save files in **Downloads**. If the name is taken, the new
file gets its own name. A notice says **Downloading**, then **Saved** with
the file's name or **Couldn't download**. You can close the tab while the
file arrives. The tab's address rules and VPN setting still apply. App
pages, popups and frames inside a page do not download.

If the agent opens an address that downloads a file, the Browser saves
the file and leaves the current page in place. The agent sees that page.

On macOS and Windows, **Show** opens the folder with the file selected.
On Android 10 and later, you can save attachments and files the Browser
cannot display, including PDFs, and files that a page makes itself. Keep
the tab open until such a file is saved. For other files Relay asks the site
again, so single-use links may fail. Downloads that require resubmitting a
form, and files a page packs into the link's address (`data:`), aren't
supported on Android.

### Ad blocking

On macOS and Windows, Browser tabs block ads and trackers with the
EasyList, EasyPrivacy and uBlock filter lists: their loads are refused and
the boxes they leave are hidden. When a page tries to send its own tab to
an ad page the lists name, or to another site just as it opens a new tab,
the tab stays where it was; when a page opens an ad the lists name in a new
tab, that tab closes within its first seconds. Nothing from a list ever runs
in a page, so ads that need a page script to beat may still show, such as
YouTube's video ads or a new tab that a click on a video opens to an ad the
lists do not name yet. A shield in the toolbar's pill shows how many loads
it blocked on the page. Press it to turn blocking off for that site (and
its subdomains), and again to turn it back on; the page reloads, and this
device remembers the choice. App pages are never filtered.

### VPN tabs

On macOS, Windows and Android, the **VPN** switch (on the Mac and Windows at
the end of the toolbar's pill) sends a Browser tab's pages, its popups and the
PDFs it shows out of WSL through NordVPN, by way of the Relay backend. New tabs
start with it off; the setting is saved with the tab. While on, the pill shows
a filled "VPN" tag and the tab's icon carries a small lock. The site icon comes
through the VPN too. Switching
reopens the tab's address in a new web view, without its back history.
Nothing falls back to the device's own network: if the route fails, for
example while NordVPN in WSL is off, the page does not load and says so, and a
VPN tab that could not be set up loads nothing. If NordVPN drops while VPN
tabs are open, the backend closes their connections within about 2 seconds
and nothing loads until it is back; then reload. VPN tabs keep website data
of their own (a WebKit profile on the Mac, a WebView2 data folder on
Windows, a WebView profile on Android), so their sign-ins persist and stay
apart from normal tabs. Video calls do not work in VPN tabs: the tunnel
carries only TCP, and WebRTC's UDP would show the device's own address, so
WebRTC is off there. On Windows a
page that answers with an error, such as 404, also shows the VPN message.

**VPN sites** in the workspace menu lists websites that always open on the
VPN; each covers its subdomains, and the list is the same on every device.
Typing or picking an address on a listed site, or a new tab opening one,
gives a VPN tab. In a normal tab, a link, redirect or Back (not on
Android) that enters a listed site from another site switches the tab to VPN
before the request leaves, without its back history; a form sent that way
loses its data. A page the agent shows on a listed site switches the tab in
the same way. A tab switched off VPN on a listed site stays off while it
browses that site. A VPN tab stays on VPN wherever it goes.

### Fullscreen video

On macOS and Windows, a video's fullscreen button works in a Browser tab, also
for a player embedded from another site that allows fullscreen. In split view
the video fills its own pane, its title row included. A tab shown alone takes
the whole screen: the toolbar and chat hide and the window enters
macOS fullscreen, or on Windows covers the whole screen, taskbar included.
Escape, the player's own button, or leaving macOS fullscreen ends it, and so
does another tab opening, or the player leaving the page. As in a browser, only
a click or key press can start it, and each one starts it once. On the Mac a
video in a popup window fills only that window.

### PDFs

On macOS only, a PDF opened in a Browser tab shows in the Mac's own PDF viewer
(as in Preview) in place of WebKit's. Choose **Download PDF** in the toolbar
to save the original file to **Downloads**. Your Relay highlights stay in
Relay. **Zoom out**, **Zoom in** and **Fit to
width** appear in the toolbar's pill in a window at least 820 pixels wide,
and a pinch zooms too. **Highlight** works as on web pages; a PDF's
highlight also keeps where its lines are drawn, so a PDF that changes under the
same address can
show old highlights in the wrong place. Text selected in the PDF shows in the
chat's page context at once and goes with the next question. The agent reads
the PDF's text from the page in view onward, with that page's number and the
page count. A link in the PDF opens in the tab, under the Browser's address
rule. If the PDF cannot be fetched again for the viewer, or needs a password,
WebKit's own view stays, without these features. A PDF embedded inside a web
page keeps the page's own viewer.

### Seeing the agent work

While the agent works on a page in a Browser tab, the page shows it. Relay's
own dark green pointer, apart from your mouse, carries a small icon and a few
words for what the agent does, and the edge of the page glows softly. As it
reads the page a band runs down it; a ring marks the image it copies; it goes
from field to field over a form it fills. In between the pointer waits in the
corner and shows that the agent is thinking, searching the web or working
elsewhere. It all goes when the reply ends or you press Stop.

Each movement stands for something the agent really did, a moment before: it
works faster than you could follow. The pointer and glow disappear while
the agent takes a screen image. You can
click, type and scroll as usual meanwhile. The pointer appears once the agent
first uses the tab, only for the conversation on screen, and not over a PDF in
the Mac's viewer. A website can tell that Relay's pointer is there, but nothing
from your chat is in it. With reduced motion set on your device, nothing
travels or pulses.

### Filling forms

On the desktop only, ask the agent to fill in a form on the page in a Browser
tab, for example with details from files you shared with it. Only a tab shown
on screen, alone or in a split, can be filled, and not while the conversation
is expanded over it. The form tool (`browser.form`) reports visible fields,
their labels, choices and selections. For a text field it reports only whether
it is empty. With page context included, a vision model can also see visible
entries in a [screen image](#ask-about-what-you-see).
The form tool's visibility check is best effort. A page built
to trick it can still hide a field from you that the agent sees, and Relay
leaves out some fields you can see, such as one under a cover it cannot tell
apart from decoration; the agent tells you how many it left out, so you can
fill those yourself. Like the rest of the chat, this goes to the model
provider. It fills those it has values for: text fields, text areas, lists,
check boxes, radio buttons and dates. Each filled field gets a blue outline,
kept until the page reloads, and the page scrolls to the first one. Relay
itself never presses a button, presses Enter or submits the form: check the
outlined fields, then press Submit yourself. A page can still act on a change
by itself, for example a list that sends the form as soon as an option is
picked; when Relay sees the page submit during the fill, the agent tells you,
but a submit the page makes later is not seen. If the page changed since the
agent read it, the fill is refused and the agent reads it again. Passwords,
file uploads, and disabled or read-only fields are left to you, and so are
fields in a frame from another site, as many card payment boxes are. As with
typing, the website's own scripts see a filled value before you submit.

## Highlights

On the desktop, select text on a page or PDF in a Browser tab: once the mouse
is released, a menu of five colours shows beside it, and a colour marks the
text.
Click marked text for the same menu, with its colour ticked, to change the
colour or remove the mark (a second click on **Remove** confirms). The menu
hides while the page scrolls or a PDF zooms. **Highlight** in the toolbar's
pill marks the selected text in yellow.

Highlights are kept on the Relay server for the page's address (without its
#fragment), so they return on the next visit and on every desktop. A web page's
highlight is the quoted text and a little of the text around it, not a place in
the page: it shows wherever that text is on a page with that address, and only
while it is there. A page that redraws itself, or changes its content under one
address as single-page apps do, keeps its highlights on the right text, and a
view without that text shows none. Text inside a frame, such as an embedded
document, cannot be highlighted. The saved list is private, though
a screen image can show the highlights visible on the page. A page's own scripts can read the
highlights kept for that page's address, since they are shown in the page; they
never get another address's.

## Ask about what you see

On macOS, select page or PDF text and ask a question with page context enabled.
With a YouTube video open in a Browser tab, ask about the video: the agent
reads its full transcript page by page through the page itself (desktop only).
Videos without captions have no transcript. **Transcript** above the
conversation opens the same transcript; text selected there is sent as the
question's selection in place of the page's, until newer text is selected on
the page or the pane is clicked or closed. While the video plays, the pane
highlights the paragraph being spoken and scrolls to it, except during ads.
Scrolling or selecting in the pane stops the scrolling until **Follow video**.

With page context included, Claude, OpenAI and `deepseek-flash` can look at the
active app or Browser page when a question needs visual detail, such as a chart
or a layout. Each look sends the model a fresh image of that pane, including any
visible text and form values. Chat, other panes and the desktop stay outside
it. The image can remain in the agent session. To keep the page private,
click the page name above the message field to exclude it before sending.

Relay skips a changed or hidden view, a page where it detects a password
field and a page it cannot check, including unreadable embedded frames,
unless a connected app seals the frame and takes no input in it.
The check cannot see inside closed shadow roots. Older apps without the screen check can still share text.

Use **Capture an area** beside Send, then drag over the active tab
itself; chat stays open on desktop. Releasing the drag flashes the area like a
camera, and the picture flies into the message box, attached for the next
question. With Reduce Motion it attaches at once. Escape or **Cancel** leaves
the tab unchanged. Image input works with Claude, OpenAI and `deepseek-flash`;
`deepseek-v4-pro` takes no pictures, so Send waits until you pick another model
or remove the screenshot. The service keeps a sent screenshot with
its message, so reopening the chat shows it again; Trash
hides it and the 24-hour Trash cleanup deletes it with the conversation.

On Mac and Windows, the agent can copy a picture from the Browser tab
on screen into chat. Relay skips pages where it detects a password field
or cannot check for one.

## Shared folders

**Workspace menu → Shared folders** lists the folders on the computer that runs
Relay (in WSL) that the agent may read and search. Type a folder's full path,
such as `/home/you/notes` or `/mnt/c/Users/you/Documents`, and press **Add**.
The bin button beside a folder, then **Remove**, stops sharing it. The agent
reads plain text files (such as .txt, .md, .csv, .json, .yaml, .log and source
code) and the text of PDFs, up to 5 million characters each; other files show
by name only. It cannot change, move or delete anything. Hidden files and
folders (names starting with a dot, such as `.ssh` or `.env`) inside a shared
folder and Relay's own records are left out; a hidden folder you add itself,
such as `~/.config`, is shared like any other folder, and everything else in a
shared folder is shared too, such as a Windows profile's AppData. Text the
agent reads is sent to your model provider. Normal chat can use shared folders;
a bot can only when **Files** is one of its apps. A web page or file the agent
reads could try to steer it into reading shared files and sending them out
through the Browser.

On Mac and Windows, a link in chat or an app to a shared file opens it
in a tab beside the original. PDFs and pictures open as they are. Text
files open as plain text.

## Stored data

**Workspace menu → Stored data** lists what the Relay server keeps as you work,
for every device that uses it: browsing history, highlights and test cases now,
and any kind the server adds later. Each kind shows how many items it holds and
their size, and has a clear button. **Auto-clean** forgets a kind's items once
they are older than the number of days you set; turned off, they are kept until
you clear them. Browsing history starts at 90 days, and the others start with
auto-clean off. A period is saved with **Save**; when it would delete items now,
the button first says how many and a second click agrees. The server cleans at
start, every hour and when a period is saved.

## Updates

The app checks for updates on its own and downloads a new build in the
background, usually only the few files that changed. A dot on the Workspace
menu button and its Updates item marks a downloaded update ready to install.
**Workspace menu → Updates** shows progress; **Install and restart** stays your
choice and waits for this window's agent work. Each update is checked before it
replaces the app, and the previous app is kept until the new one starts.
