# SilkStack Image Browser v2.6.0

SilkStack 2.6.0 adds Albums, a new way to group images without moving or copying any files. It also adds a compare view for two images, and it makes the AI features skip work they have already done for the same prompt. Along the way we fixed several problems with drag and drop, stacking, and images that had been deleted.

Everything the app does with AI still runs on your own computer. Your images, prompts and tags stay on your machine, and the app only makes the network calls listed in the README.

## Features

### Albums

Albums is a new premium tab where you can build your own sets of images, such as favorites, a themed collection, or a clean batch for training a LoRA. You create an album and then add photos either from the album's own picker or from the selection toolbar in the library. The whole album opens as one grid, and when you open a photo, Previous and Next stay inside that album. You can remove photos one at a time or several at once, and you can rename, re-describe and delete an album.

Photos are only referenced, never copied or moved. Removing a photo from an album and deleting an album both leave every file on disk untouched. Albums are stored on your computer, survive a restart, and follow in-app moves and renames. They also respect your folder settings: photos on a disconnected drive are not offered when you add photos, and they are hidden from the album until the drive comes back, with their place kept.

The Albums tab has its own search and sort. Search narrows the album list by name, and inside an open album it searches the photo metadata using the same rules as the library. Sort offers A-Z, Z-A, Newest/Oldest and Random for both the album list and its photos. The old sort menu inside an album is gone; the top bar now controls it. Album cards show a collage of up to five photos from that album, and the footer has a zoom slider that resizes the album cards and the album grid.

When Albums is available, the viewer's Tags section also becomes Tags & Albums. It lists every album that contains the current photo, shows each album's photo count, and lets you remove the photo from an album or add it to another without leaving the viewer.

### Compare two images

You can now compare two images directly. Compare is one of the premium features. Select exactly two images that share the same aspect ratio and click Compare in the selection toolbar. The pair opens in a separate window. One image is laid over the other, and moving the pointer across the picture wipes the right image over the left along a split line. A footer button switches to two side-by-side panes instead.

Both pictures zoom and pan together, so the same area stays aligned even when the two images have different resolutions. You can drag the split line, nudge it with the left and right arrow keys, or snap it to an edge with Home and End. Double-click toggles between Fit and 2x, the 0 key resets the view, and Escape closes the window. The window remembers its position for next time, and the next comparison opens in the layout you chose last. Compare only appears for two still images with the same shape, so videos and mismatched aspect ratios stay out of the list.

### Repeated prompts are processed once

The premium auto-tagging and semantic indexing features now reuse their results for images that share the same prompt. If a folder contains many variations made from one prompt, the AI processes that prompt once instead of once per image. The results are kept in a local prompt cache, so a library whose prompts are already known can run again without loading the model at all. The cache survives Reprocess Images and Re-index, and on the first start after this update it fills itself from the tags and embeddings the library already has, so nothing is reprocessed.

You can see what is stored and clear it in Settings > AI Intelligence > Processed prompts. The cache stays on your computer.

### Viewer keyboard shortcuts

The image viewer now has single-key shortcuts. S toggles the image's favorite star, A toggles the metadata sidebar, C toggles compact mode in popped-out viewer windows, and Enter toggles fullscreen. Alt+Enter still works too, and each shortcut is named in its button's tooltip. The single-key shortcuts do not fire while you are typing in a text field, and Enter keeps working even when a viewer button has focus. Mouse clicks also no longer leave viewer buttons focused.

### Keyword search understands AI tags

If you use the premium auto-tagging feature, normal search now also matches the synonyms and subject categories it writes, even when semantic search is turned off. When a result matched only through this AI vocabulary, the grid and list show a small cyan AI tag badge so the result never looks unexplained.

### Megapixels filter

A two-knob Megapixels slider now sits in the sidebar right below Folders. It narrows the grid by image size from 0.5 MP to 50+ MP, with stops at 0.5, 1, 2, 3, 5, 8, 10, 12, 15, 20, 25, 30 and 50+. The top stop is open-ended, so images larger than 50 MP remain visible. The chosen range also appears as a removable pill in the footer.

### Select and act on a whole stack

Ctrl+click (Command+click on macOS) on a stack card's select box now adds the whole stack to the current selection. You can also use the Select all control in the stack view header, or right-click a stack and choose Select All N Images in Stack. The footer's favorite, delete and merge actions then apply to the whole stack, and the Stacks tab shows selected cards with the same selection toolbar as the Library tab. Stacks and stack windows are part of the premium features.

In a popped-out stack window, selecting images brings up a floating bar with the selected count and the library's bulk actions: Deselect, Favorite or Unfavorite, Remove from Stack, and Delete. Favorites update the library immediately, removing images takes them out of the stack everywhere, and Delete moves the files to the trash after the usual confirmation and then removes them from the stack, the library and the caches.

### Keep file names on screen

A new setting, Settings > General > Always show file names, keeps each image's name visible at the bottom of its card in the library grid and in stack views instead of showing it only on hover. The name sits in the same place either way.

### Quick display toggles in the footer

A star button beside the stacking toggle flips the Display Starred images first setting, and the grid re-sorts right away. It lights up yellow with a filled star while the setting is on. The T button beside it does the same for file names and lights up blue while names are pinned.

### Copy several paths at once

With several images selected, right-clicking one of them and choosing Copy Image Path now copies all selected paths, one quoted path per line. Right-clicking outside the selection still copies only the image you clicked.

### Child window names

Popped-out image viewers now show Image: <file name> in the title bar and in the taskbar, and they follow navigation, renaming and deletion. Popped-out stack windows show Stack: <prompt>.

## Fixes

### Deleted images stay deleted

If a file was removed outside the app and its folder could not be rescanned, for example because a drive was offline or a network share was unreachable, the grid used to keep drawing the image from its cached thumbnail on every launch. The app now serves a cached thumbnail only while it can confirm the source file still exists. If the file is gone, the image, its thumbnail and its metadata record are removed.

Deleting an image now also removes its thumbnail and metadata cache entry immediately, whether the deletion happens in the grid, in the viewer, or outside the app while auto-watch is on. Before, thumbnails could stay on disk forever, and the metadata cache kept a record until that folder was next rescanned.

### Deleting a selection no longer shows a false error

Pressing Delete on a selection could show "Operation was aborted" for a file that had actually been removed. The Delete key was bound twice, so two delete runs raced over the same files and the losing run reported the winner's success as a failure. Delete now fires once per keypress, an overlapping run is ignored, and a file that is already gone is treated as deleted even if Windows returns an abort.

### Drag and drop keeps the whole selection

Dragging a multi-image selection could turn into a single-file drag because two main-process handlers were registered at once. There is now one handler, and it carries every selected file.

Images from subfolders also land in the right place again. Dropping an image that was scanned from a subfolder used its path inside the library as the file name instead of just its own name, so the move failed silently, or the file went into a same-named subfolder of the target folder. The dropped file now lands in the folder you dropped it on, under its own name.

### Images no longer drop out of a stack after a move or a scan

A move or scan could start a stacking pass while the images being indexed were still waiting for their metadata. Those images were then marked as not belonging to a stack, and that mark looked permanent, so they never stacked again, even after a restart. Stacking now ignores images whose metadata has not been read yet, runs again after the metadata arrives, and repairs affected records automatically on the next launch.

### Popped-out stack windows

Popped-out stack windows now follow the library as it changes. New images join the window, deleted images leave it, and an emptied stack says so instead of showing images that no longer exist.

A stack window now remembers its size, position and maximized state when you close and reopen it, instead of starting at the default size every time.

The Group by choice for Prompt, Model and Loras is now shared between the in-app stack view and every popped-out stack window. Changing it in one place updates the others immediately, and the next stack opens with the same choice.

Right-clicking an image in a popped-out stack window now opens the same copy, path and folder menu as the library. Copy to Clipboard works there too, even though popped-out windows cannot open library files directly.

A stack window now follows the folder sidebar. It holds only the stack's images from the folders currently selected, and images from a deselected folder or a disconnected drive are left out. The window keeps applying those rules as they change.

Shift+click now selects a range of cards in a popped-out stack window, in the order they are shown. Ctrl+click adds or removes one card, and a plain click still opens the image.

### A blank negative prompt stays blank

ComfyUI workflows with no negative prompt no longer show the positive prompt twice. The app now takes the negative prompt only from the negative input, and Flux-style workflows no longer report their single prompt as both positive and negative.

### The AI progress message closes when the work ends

The footer's Semantic indexing message could stay on screen after the work finished, most often reading something like "Semantic indexing 2/2 images". A background job that runs during stack clustering was also updating the same message, and nothing closed it afterward. That message can now appear only while a semantic indexing run itself is active.

### The filters sidebar remembers what you left open

Folders, Favorites & Tags, Advanced Filters and the Models, Base Models, LoRAs and Schedulers sections now keep their open or closed state when you collapse and expand the sidebar or restart the app. Before, Folders and Favorites & Tags snapped back open as soon as the sidebar came back.

### Dates follow your system format

The Created column and the viewer's date line now use the date and time format from your operating system instead of always showing US-style dates. On a machine set to dd-MM-yyyy the readout is 05-12-2026, 15:04:05, while a US machine looks the same as before. Windows regional patterns are read directly, and other platforms use the system locale.

### Security updates

All 56 open Dependabot alerts are fixed. Electron, Vite, Vitest and the other flagged packages were updated to their patched versions, and the dependency audit now reports zero known vulnerabilities for the app, its production dependencies and the metadata engine. The app was also packed and tested after the upgrades.

## Enhancements

### Changing the tag prompt no longer re-tags your library

The premium auto-tagging feature now treats any image that already has tags as done, no matter which prompt version produced those tags. Improving the tagging prompt applies only to prompts the library has not seen before, and existing tags and cached results stay exactly as they are. Clear Auto-Tags and Reprocess Images remain the explicit ways to re-tag existing images.

### Better auto-tags

The prompt used by the premium auto-tagging feature now asks for up to 10 core concepts, down from 15, and up to 10 hidden search synonyms, up from 6. It strips weights and parentheses from tags like (cyberpunk city:1.2), drops duplicate synonyms, and no longer includes worked examples that the model tended to copy instead of describing the image. Images that are already tagged keep their tags.

### Albums matches the library

Photos inside an album now use the same grid as the library instead of square tiles, so natural aspect ratios, hover previews, file name strips, stars and drag-out all work the same way. Selection works the same too: the checkbox toggles, Ctrl+click or Command+click adds or removes, Shift+click selects a range, and drag-select works. The library's selection toolbar appears in the Albums footer with Deselect, Favorite, Add to Album, Delete and Merge.

The library's filters are dimmed and disabled while Albums is open, because albums deliberately ignore them. Hovering a disabled section explains that filters are not available in Albums. Folder management stays available, and every filter keeps its state for when you return to the library.

### The About screen no longer scrolls

Settings > About now uses a wider card with the brand mark, tagline and version at the top, three highlight tiles, the links and the license notice below. A live animated silk field plays behind the content. It is built from the theme's own colors, so it works on the dark card and in light mode. The animations stop for reduced-motion users and rest when the window is hidden. On short windows the tiles step aside and spacing tightens, so the tab fits without scrolling at the 800x600 minimum. The copyright year now updates itself.

### A calmer main header

The Library, Stacks and Models tabs now sit directly beside the menu instead of floating in the center, and each tab is its own rounded rectangle rather than a pill inside one shared capsule. The active tab uses a neutral raised gray with brighter text instead of the previous blue, purple and emerald fills, so the header no longer competes with the search box, badges and status. Behavior is unchanged.

### Smaller star badges

The favorite star is more compact in the grid, in stack views and in popped-out stack windows. The hover outline is a little smaller and a filled star is smaller still, so it no longer outweighs the card's other controls.

### Exclude a subfolder from the sidebar

Managing subfolders is easier from the sidebar. The folder menu now offers Exclude Folder for subfolders, which hides the folder and everything under it while its siblings stay visible. Library roots are left out of this menu; removing a root is still done in Settings > Folders. The same screen lists every exclusion, and restoring one brings its images back immediately.

---

## License & Build Provenance

This release contains Mozilla Public License 2.0 code. The corresponding source ships in the attached `silkstack-mpl-covered-sources-v2.6.0.zip` and in the repository's `mpl-covered-sources/` directory. Built from the private ai-intelligence revision `2a20cca`. Covered-sources ZIP SHA-256: `881D58652809E5CB0D4F4EB66B4C47AF70CDB2ABF27BF408F0957F1762A0EF58`.

## Feedback

Found a bug or have a feature request? [Open an issue on GitHub](https://github.com/skkut/SilkStack-Image-Browser/issues).
