# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

### Added

- **Rename folders without re-indexing** — a folder or subfolder can now be renamed in place from its right-click menu in the sidebar tree (including collapsed icons), from the pencil button or right-click menu in **Settings → Folders**, and from the excluded-folders list. The folder on disk is renamed and every image inside follows automatically: paths, thumbnails, metadata cache, tags, favorites, album and Lens membership, stacks and AI indexes are re-keyed rather than rebuilt, so nothing is re-parsed or reprocessed. Renaming a library root keeps that root in the library at its new path, with its settings, emoji, watcher and exclusions intact; renaming a subfolder updates selections and exclusions beneath it.
- **100% zoom button in the image viewer** — a **100%** button sits just before **Reset** and jumps straight to actual size (one image pixel per screen pixel) for any image.

### Changed

- **The viewer's floating controls stay out of the picture until you need them** — the image count, previous/next arrows, zoom controls, minimap and viewer action buttons now start hidden and fade in together when you hover any of them, then fade away again when you move off. The picture stays unobstructed while viewing, and hidden controls no longer intercept clicks, pans or drags.

### Fixed

- **Very large images can be zoomed all the way to 100%** — the viewer's zoom range now always reaches actual size, however small the image's fit is, instead of stopping at a fixed 10× of the fit (which fell short of 100% for upscales beyond roughly 50 MP). Smaller images keep the existing range and steps.
- **ComfyUI system prompts are never shown as the image prompt** — workflows that enhance a prompt with an LLM node (`TextGenerateV2` and similar) now resolve the user's positive prompt instead of the long `system_prompt` instruction block: system-prompt inputs and nodes are skipped by graph traversal and by every fallback scanner.
- **ComfyUI prompts no longer fall back to a subgraph template default** — link targets are now resolved against each node's own input order instead of the registry's, so a CLIP connection can no longer overwrite a CLIPTextEncode node's `text` link and leave a stale template prompt (such as an old `ye-pop` positive) in the metadata view.
- **The image grid no longer overlaps after resizing the window or deleting an image** — rows are repositioned for the new layout in the same frame, instead of keeping the previous row spacing until you scroll.
- **Metadata from newer ComfyUI save nodes and custom-node workflows now resolves** — WebP files written by nodes such as SaveCompressedWeppy (which store the workflow and prompt in different EXIF tags than SaveWebP) are read correctly, and workflows built from unregistered custom nodes (for example an upscale-only KandinskySR workflow) now resolve the model, VAE and sampling settings by walking the graph and reading conventionally named inputs, without adding a definition per node.

## [2.7.0] - 2026-12-17

### Added

- **Choose Light, Dark or System appearance** — **Settings → General → Display** now has a **Theme** control with **Light**, **Dark** and **System** options. **System** (the default) keeps following the operating system's appearance as before; **Light** or **Dark** pins the whole app — main window, popped-out viewer, stack, collection and compare windows, and native window chrome — regardless of the system setting, and the choice is remembered across restarts.
- **Qwen3.5 vision models join the Auto-Tag models** — three custom vision builds — **Qwen3.5 0.8B VL** (~1.8 GB VRAM, ~0.6 GB download), **Qwen3.5 2B VL** (~2.8 GB VRAM, ~1.7 GB download) and **Qwen3.5 4B VL** (~4.3 GB VRAM, ~3 GB download) — are now selectable in Settings → AI Intelligence, the Auto-Tag and Vision testers, and Albums LoRA captions. Each handles text tagging and image descriptions (fixed 448×448 input) using the manifest WebGPU build.
- **Phi 3.5 Vision joins the Auto-Tag models** — the prebuilt Phi-3.5-vision model (~4.5 GB VRAM, ~2.8 GB download) is available in Settings → AI Intelligence, the Auto-Tag and Vision testers, and Albums LoRA captions, handling both text tags and image descriptions. It is older and less accurate than Gemma 4 E2B.
- **LoRA captions and dataset export in Albums** — an album's detail header now has **LoRA captions**: generate a caption for each photo with the selected vision-capable Auto-Tag model (or type and edit your own), and keep captions per **album + image** — stored separately from image tags and annotations, so the same photo can carry different captions in different albums and captions follow renames, removals and album deletion. The captions window keeps **Trigger word (optional)** at the top, with the export summary and the `.txt` layout explanation in the footer at the bottom; **Export LoRA dataset…** opens the folder chooser directly — duplicate names are suffixed and existing files are never overwritten. Also available from a popped-out Album window. Available in Albums only, not Lenses.
- **Undo now restores deleted images** — deleting images no longer means losing them for good: **File → Undo** (or **Ctrl+Z / ⌘Z**, also from the viewer, stack and collection windows) moves the files back from the system Recycle Bin / Trash to their original folders and re-adds them to the library with their favorites, tags and stack membership intact. Undo is one shared last-action stack with stack merge/unmerge, so it always reverses the most recent action; delete undo works without a licence. If the trash was emptied, Undo says which files could not be restored. Confirmation prompts now note that a delete can be undone while the files remain in the trash.
- **Newer base models in the manual picker** — **Settings → Base Models** now offers MOSS Image (OpenMOSS), Fibo 2.0 (Bria AI), HappyWan, MiniMax H3 Image and Ideogram 4.6 alongside the existing Civitai values when assigning a base model to a checkpoint by hand. Audio-only models (`MiniMax Music 3`, `YuE2`) are no longer offered.
- **Gemma 4 E2B joins the Auto-Tag models** — the vision build now appears in **Settings → AI Intelligence → Choose Auto Tag and Caption Model** and the Auto-Tag tester, where it tags prompts from text like the other chat models and also understands images. Model pickers now show each model's capabilities (e.g. **Vision**) and list the selected model's capabilities underneath. In the Vision dev-tools tab, **Image → text description** is enabled only when a vision-capable model is selected; text generation works with any Auto-Tag model.
- **Open Albums and Lenses in their own window** — each Album and Lens detail header now has an **Open in new window** button on desktop, and **Ctrl+click** (⌘+click on macOS) on an overview card opens it straight in a new window without opening the detail first. The window shows the collection on the Library's justified grid with stacking, selection, keyboard navigation and the shared right-click menu, and all file actions work there: copy image/prompt/seed/model/path/raw metadata, show in folder, open in native viewer, drag files out, open in the image viewer, favorite, remove from the collection, and delete to trash. A popped-out Album window also carries the album's own controls — the album name and description in the existing header row, **LoRA captions**, **Add photos** and **Edit album** (with **Delete album** inside it) — plus a footer with the zoom slider, file-name, starred-first, stacking and safe-mode toggles, and **Add to Album** and **Compare** in the selection bar. A popped-out Lens window mirrors the Lenses tab's controls — the Lens name, concept, match strength, **Removed photos** with **Restore**, **Recompute** and **Edit Lens** (with **Delete Lens** inside it) — with no LoRA captioning on Lenses. Favorites, deletions and album changes sync back to the main library; membership and matching changes refresh open windows live. Window size and position are remembered separately.
- **Stacking inside Albums and Lenses** — with stacking enabled, photos inside an album or Lens now group into the same stack cards as the Library instead of always rendering one card per photo. Clicking a stack opens the familiar drill-down, narrowed to that collection's own photos (the stack may hold more images elsewhere in the library). A stacking toggle now appears in the Albums and Lenses footers too, and the choice is the same global setting used by the Library.
- **Lenses — automatic concept collections** — a new premium **Lenses** tab groups photos by a concept instead of by hand. Create a Lens with a name and a concept such as `neon-lit cyberpunk city` or `golden hour portrait`; it matches your semantic index — prompts, tags and AI concepts, not pixels — at **Precise**, **Balanced** or **Broad** strength. New photos join automatically as they are indexed, and re-indexed photos are re-checked, so a changed prompt can add or remove one. An open Lens can be sorted by **Relevance** (match score) as well as name/date/random; edit the concept or strength to re-match, or recompute on demand. Photos cannot be added by hand, but any photo can be removed: select it and choose **Remove from Lens** (or the hover × on a tile) and it is excluded from that Lens — re-indexing, **Recompute** and concept edits never add it back. The **N removed** button lists removed photos with **Restore** / **Restore all**. Lenses live in their own tab and database, separate from Albums. A Lens created while AI features are off is saved and marked **Waiting for AI features**; it matches automatically once AI is switched on. Everything stays local.
- **Group the Models tab by base model** — a **Group by base model** checkbox in the footer (before the file-name toggle) splits the cards into labelled sections (SDXL 1.0, SD 1.5, …), so an architecture and the checkpoints built on it read as one unit. A group's own base-model card leads it when there is more than one checkpoint underneath; with only one, the heading already names the base model and the card steps aside. Checkpoints the lookup cannot answer, and images with no model, collect in a final **Unknown base model** section instead of disappearing. The choice is remembered across restarts.

### Fixed

- **Keyboard shortcuts no longer interfere with typing** — Delete now erases text in every text field (tag box, rename, search, settings) instead of being swallowed or acting on the selected image, and other shortcuts (Enter, Ctrl+A, `/`, Ctrl+Y and the viewer's arrow/Delete/Escape keys) yield whenever a text field has focus. Sliders and checkboxes keep their keyboard shortcuts.
- **The New/Edit Lens dialog and Album dialog are readable in light mode** — the selected **Match strength** option now uses a dark blue label instead of pale blue on a light background, and error messages in the Lens and Album dialogs switch to a readable dark red. Dark mode is unchanged.
- **Starred photos now come first in Albums and Lenses** — with **Settings → General → Display starred images first** on (or the footer star toggle), starred photos lead an open album or Lens in the Albums and Lenses tabs and in popped-out collection windows, ahead of the chosen A-Z, date or random order. Relevance in a Lens keeps its pure match-score order, matching semantic search in the Library.
- **Auto-tagging no longer biases tags toward the prompt's own examples** — the auto-tag instructions no longer name sample subjects in their category rules, so prompts tagged from now on get concepts, synonyms and categories describing their actual content instead of echoing example words. Already-tagged images and cached results are kept.
- **Semantic search and indexing work on the upgraded WebLLM runtime** — the Qwen3 Embedding model libraries (4B, 8B, 0.6B) were rebuilt for the newer `@mlc-ai/web-llm` 0.2.89 runtime, so indexing, semantic search and Lenses keep working after the upgrade. The rebuilt libraries return the same vectors as before (bit-identical on the 4B and 0.6B probes); only the small library file is downloaded — the existing model downloads are reused.
- **Compare works across folders** — selecting two images in different folders (for example, one picked in one folder and the other after switching folders) now offers the **Compare** button and opens the compare window with both pictures. The selection toolbar resolves the library-wide selection instead of only the images currently on screen, so **Favorite** and the stack-merge check see the off-screen half too.
- **The stack drill-down's back button names where it came from** — opening a stack from Albums, Lenses, the Stacks tab or a search now labels the back button **Album**, **Lens**, **Stacks** or **Search** instead of always saying **Library**. The label stays in step with the active search query, and the popped-out stack window is unchanged because it has no back button.
- **Starring and deleting in the viewer now say so on screen** — pressing **S** with the metadata panel collapsed no longer changes an image's favourite state silently: the viewer raises the same notification card the main window uses, in the same top-right corner, green for **Added to favorites** and red for **Removed from favorites**. Deleting shows a red notice naming the file that was removed, since the viewer has already moved on to the next image. Each notice slides in, can be dismissed with its **×**, and fades after three seconds; it works in popped-out viewer windows too and is announced to screen readers.
- **The stacking toggle leaves the footer while a stack is open** — with a stack open in the Library drill-down, the footer no longer shows the stack/unstack button. Opening a stack already suspends stacking, so the button had nothing sensible to do there; it comes back when you leave the stack.
- **The compare window zooms toward the pointer** — scrolling the wheel now magnifies the region under the cursor rather than the frame's corner, in both the overlaid wipe and the side-by-side layout, and both pictures still share one transform so they stay exactly registered. On an axis the window is growing to hold whole the picture stays centred, which is where it would land anyway.
- **The Sort control works inside an open stack** — changing **Sort** while a stack is open now reorders the images in it, in the Library drill-down and the Stacks tab alike. Newest/Oldest, A-Z/Z-A, Random (with **Reshuffle**) and Relevance order the cards and their prompt panels; starred-first still applies, and the stack's cover and prompt title stay unchanged.

### Changed

- **A tighter Lenses header** — an open Lens now shows its concept beside the Lens name (left-aligned) and the **N removed** button with the action controls (right-aligned) in the header row instead of on a separate line, and the long how-it-works sentence underneath is gone, leaving more room for photos. The removal and restore behavior is still explained in tooltips, the creation dialog and the removal notice.

## [2.6.0] - 2026-12-07

### Added

- **Compare two images in their own window** — select exactly two images that share an aspect ratio and the selection toolbar gains a **Compare** button. It opens a separate window compacted to the picture, with the pair overlaid; move the pointer across the image to wipe the right image over the left along the split line, or drag the split handle. The footer's layout toggle switches to **two side-by-side panes** that zoom and pan in lockstep, so equal regions stay matched; the choice is remembered and the next comparison opens in it. **Zoom and pan both pictures together** with the wheel or the footer's − / + controls: the window grows with the zoom so the picture stays whole until the display's work area stops it, then dragging pans the zoomed region (double-click toggles Fit/2×, **0** resets) — both are mapped onto one shared box, so different resolutions stay exactly aligned under the split. **←/→** nudge the split (Shift moves 10%), **Home/End** snap to an edge, and **Escape** closes the window. Compact mode owns the frame: a stale maximised state from an earlier session is ignored, and clicking maximise grows the frame to the picture's largest fit at its own aspect ratio — the picture scales up to fill it — instead of an OS-shaped full screen; zooming inside that frame crops and pans, and a hand-enlarged frame keeps the picture centred. The window opens centred, then comes back to the position you left it. The action appears only for two stills of the same shape — videos and mismatched ratios stay out of the way.

- **Viewer keyboard shortcuts: S star, A sidebar, C compact, Enter fullscreen** — in the image viewer, **S** toggles the image's favourite star, **A** toggles the metadata sidebar, **C** toggles compact mode in popped-out viewer windows, and **Enter** toggles fullscreen (**Alt+Enter** still works), with each key named in its button's tooltip. The single-key shortcuts stay out of the way while typing in a text field, Enter keeps working even when a viewer button has keyboard focus (**Space** still presses that button), and mouse clicks no longer leave viewer buttons focused.

- **Search and sort in Albums** — the top bar's search and sort now work in the Albums tab. Search narrows albums by name on the overview and photos by their metadata inside an open album, using the same keyword rules as the Library (file name, path, model, base model, prompt and the auto-tag synonyms). Sort offers A-Z, Z-A, Newest/Oldest and Random for both the album list and its photos; Newest/Oldest uses the photo's file date, exactly as in the Library. The old in-album sort menu is gone — the top-bar control replaces it.
- **Albums — your own photo collections** — a new premium **Albums** tab for manually curated sets: favourite shots, a themed category, or a clean batch for LoRA training. Create an album, add photos from its own picker or straight from a library selection with the new **Add to Album** action in the selection toolbar, view the album as one grid, and open any photo into the viewer with prev/next staying inside the album. Remove photos individually or in bulk; rename, re-describe and delete albums. Photos are **referenced, never copied or moved** — removing a photo from an album and deleting the album both leave every file untouched. Albums follow the library's folder rules too: photos on a disconnected drive are not offered when adding and are hidden from the album while the drive is disconnected — their place is kept, and they reappear when it reconnects. Albums are stored locally, survive restarts, and follow in-app moves and renames.
- **Albums in the image viewer** — with Albums unlocked, the viewer's **Tags** section becomes **Tags & Albums**. It lists every album the current photo belongs to (with that album's photo count), removes it from one with a single click, and an **Add to album** menu adds it without leaving the viewer. Works in the in-app modal and in popped-out viewer windows; without a licence the group stays plain **Tags**, matching the gated content.
- **Repeated prompts are processed once** — auto-tagging and semantic indexing now reuse results per prompt instead of per image. Images that share a prompt get the same tags, synonyms and embedding, computed once and kept in a local prompt cache (`silkstack-prompt-cache`), so a batch of seed variations from one prompt costs one model call instead of one per image — and a library whose prompts are already known re-runs with no model load at all. The cache survives **Reprocess Images** and **Re-index**, and on the first start after updating it fills itself automatically from the tags and vectors already in the library — no re-run and no button. **Settings → AI Intelligence → Processed prompts** shows what is stored and has a **Clear prompt cache** button. Everything stays on the device.
- **Selection actions in a popped-out stack window** — selecting images in a stack's own window now brings up a floating bar with the selected count and the library footer's bulk actions: **Deselect**, **Favorite** (or **Unfavorite** when the whole selection is already starred), **Remove from Stack**, and **Delete**. Favourites update the library immediately; removing images from the stack takes them out of that stack everywhere; delete moves the files to the trash after the usual confirmation, then removes them from the stack, the library grid and the caches — no need to find the image again in the main window.
- **File names can stay on screen** — a new **Settings → General → Always show file names** switch keeps each image's name visible at the bottom of its card in the library grid and in stack views (in-app and in their own windows), instead of showing it only on hover. The name sits in the same place either way. Off by default, preserving hover-only behavior.
- **Select every image in a stack at once** — **Ctrl+click** (⌘+click) a stack card's select box in the grid to add the whole stack to the current selection, or use the **Select all** control in the stack view header / **Select All N Images in Stack** in the right-click menu on stack cards and stacked images (both replace the selection with the stack). The footer's favourite, delete and merge actions then apply to the whole stack. No new icons are added to the cards, and the **Stacks** tab now shows selected cards and the same selection toolbar the Library tab has.
- **Right-click a subfolder to exclude it** — the sidebar's folder menu now offers **Exclude Folder** for subfolders, hiding that folder and everything under it while its siblings stay visible. Library roots are left out (removing one stays in **Settings → Folders**). The same screen lists every exclusion, and restoring one now brings its images back immediately.
- **Child windows are named in their title bar and taskbar** — image viewers show **Image: <file name>** at the top of the window, follow navigation, renaming and deletion, and carry the same name in the taskbar; popped-out stack windows show **Stack: <prompt>**.
- **Megapixel filter** — a two-knob **Megapixels** slider sits in the sidebar right below **Folders** and narrows the grid by image size, from **0.5 MP to 50+ MP**. The steps follow real output — 0.5, 1, 2, 3, 5, 8, 10, 12, 15, 20, 25, 30 and 50+ — and the top stop is open-ended, so images above 50 MP stay visible. The chosen range also appears as a removable pill in the footer.
- **Keyword search understands the AI's hidden vocabulary** — normal search now matches the synonyms and subject categories the auto-tag pass writes, with semantic search off. A result that only matched this way carries a cyan **AI tag** badge in the grid and list (hover: *AI tag*), so it never appears unexplained.
- **Starred-first toggle in the footer** — a star button beside the stacking toggle flips **Settings → General → Display Starred images first** without opening Settings, and the grid re-sorts immediately. It lights up yellow with a filled star while on.
- **File-name toggle in the footer** — a **T** button before the starred-first star flips **Settings → General → Always show file names** without opening Settings, so every card's name strip switches between always visible and hover-only on the spot. It lights up blue while names are pinned.

### Fixed

- **Dates follow the system format** — the **Created** column and the viewer's date line now use the OS regional date and time format instead of always rendering US-style dates. On a machine set to `dd-MM-yyyy` the readout is `05-12-2026, 15:04:05`; a US machine is unchanged. Windows regional patterns are read directly, and other platforms use the system locale.
- **The About screen makes the most of its space, without scrolling** — **Settings → About** now fills the panel with a wider card: brand mark, tagline and version up top, three highlight tiles (**Local & private**, **Search everything**, **Reads AI metadata**), the links and the licence notice below. A live silk field plays behind them — fine iridescent threads with glowing tips drift across the card and part around the pointer, over slowly drifting colour glows and a light travelling around the card's edge. It is built from the theme's own colours, so it glows on the dark card and stays pastel in light mode; every animation stops for reduced-motion users and the field rests when the window is hidden. On short windows the highlight tiles step aside and spacing tightens, so the tab still never scrolls, including at the 800×600 minimum. The copyright year now updates itself.
- **Deleting images no longer reports a phantom "Operation was aborted"** — pressing **Delete** on a selection could show *Failed to delete …: Operation was aborted* for a file that had actually been removed. The key was bound twice, so two delete runs raced over the same files and the losing call reported the winner's deletion as a failure. Delete now fires once per keypress, an overlapping run is ignored, and the trash handler treats a file that is already gone as deleted even if Windows returns an abort.
- **The AI progress pill always closes when its operation ends** — the footer's *Semantic indexing* pill could stay on screen after the work finished, most often reading *"Semantic indexing 2/2 images — Reused 0 cached prompt vectors"*: the prompt-vector backfill that runs during stack clustering reports on the same progress channel, and nothing closed the pill afterwards. The channel can now only drive the pill while a semantic indexing run itself is active, so that backfill — or the model load a semantic search can trigger — no longer reopens it.
- **The filters sidebar remembers which panels you left open** — **Folders**, **Favorites & Tags**, **Advanced Filters** and the **Models / Base Models / LoRAs / Schedulers** sections keep their open or closed state across a sidebar collapse/expand and an app restart, instead of reopening at their defaults (Folders and Favorites & Tags used to snap back open the moment the sidebar came back).
- **Dragging a selection no longer degrades to one file** — the drag channel had two main-process handlers registered at once, so both ran for every gesture and the single-file handler could win over the selection's own file list. There is now one handler: it keeps the cached-thumbnail drag icon and the video/image fallbacks, supports both the multi-file and the viewer's single-file payload, and applies the library allow-list to every path.
- **Images from subfolders can be dragged into folders again** — dropping an image from a library scanned with subfolders included used its root-relative name (`thumbs/pic.webp`) as the destination file name, so the move failed silently — or, when the target folder had a `thumbs` subfolder of its own, put the file there instead. The dropped file now lands in the folder it was dropped on, under its own name.
- **Moving images no longer unstack the newest stack for good** — a move (or any scan) could start a stacking pass while the images being indexed were still waiting for their metadata, and those images were then marked "no stack" in a way that looked like a deliberate unmerge. They never stacked again, even after a restart, even with identical prompts. Stacking now ignores images whose metadata has not been read yet, re-runs after the enrichment results land, and repairs the affected records automatically on the next launch.
- **Shift+click selects a range in a popped-out stack window** — Shift+clicking another card, or its checkbox, now selects every card between them in the order they are shown, exactly as in the library grid, instead of opening the viewer. **Ctrl+click** (⌘+click) toggles one card in or out of the selection there too; a plain click still opens the image.
- **A blank negative prompt stays blank** — ComfyUI workflows with no negative prompt no longer show the positive prompt twice. The last-resort prompt walker now follows only the matching side of a shared positive/negative node (style selectors, guiders), and Flux-style `BasicGuider` no longer reports its single conditioning as both prompts.
- **Deleted images can no longer reappear as thumbnails** — when a file was removed outside the app and that folder's rescan was skipped (an offline drive, an unreachable share, an empty listing from a failed read), the grid kept painting the image from its cached thumbnail on every launch. A cached thumbnail is now served only while its source file is confirmed present; a missing one drops the image, its thumbnail and its metadata-cache record on the spot.
- **Deleted images take their cached data with them** — deleting an image now also removes its thumbnail and its metadata-cache entry immediately, whether the deletion happens in the grid, in the viewer, or outside the app with auto-watch on. Previously thumbnails were left on disk forever in most paths, and the metadata cache kept a ghost record until that folder was next rescanned.
- **A popped-out stack window follows its stack live** — new images join it, deleted images leave it, and an emptied stack says so instead of showing images that no longer exist. The main window re-resolves the group and pushes a fresh snapshot as the library changes.
- **A stack window remembers its size, position and maximised state** — resizing, moving or maximising it now survives closing and reopening, instead of every window starting at the default size.
- **The stack view's Group by selection is shared everywhere** — choosing Prompt, Model and/or Loras now applies to the in-app drill-down and every popped-out stack window, live in both directions, and the next stack opens with it. Each window used to keep its own copy until restart.
- **Right-click works in popped-out stack windows** — an image card there opens the same copy, path and folder menu as the library. **Copy to Clipboard** works there too: child windows cannot use the file handle, so the image's bytes now come through the local media protocol instead.
- **Stack windows follow the folder sidebar** — **Open Stack in New Window** now holds only the stack's images from the folders currently selected. Images from a deselected folder or a disconnected drive are left out, and the window keeps applying both rules as they change — a drive that disconnects drops its thumbnails immediately. A group with fewer than two members in the current context no longer offers the action, matching the single card it is shown as.

### Changed

- **Clearer AI model setting name** — Settings → AI Intelligence's model picker is now labelled **Choose Auto Tag and Caption Model**, since the selected model is used both for auto-tagging and for generating LoRA captions in Albums, and its helper text explains both uses and the vision requirement.
- **Album and Lens deletion are harder to trigger by mistake** — the separate trash icons are gone from the album and Lens headers in the main tabs and popped-out windows; **Delete album** / **Delete Lens** now sit inside the **Edit album** / **Edit Lens** dialogs as danger actions and still open the confirmation dialog, so editing details no longer puts delete one click away.
- **Albums uses the Library grid and the full selection model** — photos inside an album now render in the same justified grid as the Library (natural aspect ratios, hover previews, filename strips, stars, drag-out) instead of square tiles. Selection matches the Library too: the checkbox toggles, Ctrl/Cmd+click adds or removes, Shift+click selects a range measured in the album's own order, and drag-select works. The Library's selection toolbar now appears in the Albums footer with the selected count, Deselect, Favourite, Add to Album, Delete and Merge; the album's own **Remove from album** sits directly before **Add photos** in the header, on the same row. Album scroll position and zoom remain separate from the Library's.
- **Library filters are disabled while Albums is open** — the sidebar's folder selection, model, base-model, LoRA, scheduler, megapixel, tag/favourite and advanced filters are shown but dimmed and non-interactive in Albums, so they cannot silently change a view that deliberately ignores them; hovering any disabled section (or the Filters heading) explains *Filters are not available in Albums. Exit Albums to filter.* Folder management (add, refresh, exclude, remove) stays available, and every filter keeps its state for when you return to the Library.
- **Prompt updates no longer re-tag your library** — auto-tagging now treats any image that was already tagged as done, whatever prompt version produced its tags. Improving the tagging prompt applies only to prompts the library has not seen before; existing tags and cached results stay exactly as they are. **Clear Auto-Tags** and **Reprocess Images** remain the explicit ways to re-tag existing images.
- **Album cards are collages, and the Albums tab has its own zoom slider** — every album in the overview now wears a random mosaic of up to five photos from that album, cut fresh on each visit instead of a fixed grid built around its first photo, with its name and photo count below the collage rather than over it; the photos themselves stay stable, and photos on a disconnected drive drop out. The **Stacks/Models-style zoom slider** now sits in the Albums footer too, backed by its own remembered size: it resizes the album cards and the album's photo grid, and changing it no longer moves the library grid.
- **Sharper auto-tags** — the auto-tag prompt now asks for up to **10 core concepts** (down from 15) and up to **10 hidden search synonyms** (up from 6), strips weights and parentheses from tags like `(cyberpunk city:1.2)` explicitly, and drops duplicate synonyms. Images already tagged keep their tags — prompt improvements apply to prompts the library has not seen before.
- **Less biased auto-tags** — the tag prompt no longer includes worked examples, which the model was echoing instead of describing each image's own content; it is rules-only now. Images already tagged keep their tags, and prompts already in the prompt cache keep their results, so nothing is re-processed.
- **A calmer, left-aligned main header** — the **Library / Stacks / Models** tabs now sit directly beside the menu instead of floating in the centre, each drawn as its own rounded rectangle rather than a pill inside one shared capsule. The three competing blue, purple and emerald fills are gone: the active view is a neutral raised gray with brighter text, so the header no longer competes with search, badges and status. Behavior is unchanged.
- **Smaller star badges on cards** — the favourite star is more compact in the grid and in stack views (in-app and in their own windows): the hover outline is a little smaller, and a starred (filled) star is smaller still, so it no longer outweighs the card's other controls.
- **Copy every selected path at once** — with several images selected, right-clicking one of them and choosing **Copy Image Path** now copies all selected paths, one quoted path per line, ready to paste into a script or terminal. Right-clicking outside the selection still copies only the image you clicked.

### Security

- **All 56 open Dependabot alerts cleared** — the root and `packages/metadata-engine` lockfiles now resolve every flagged package to its patched release: Electron 43.9.1, Vite 8.4.1, Vitest 4.1.12, tar 8.1.3, glob 14.0.7, minimatch 11.0.10, undici 6.29.1/7.30.1, cross-spawn 7.1.2, fast-uri 3.1.9, follow-redirects 1.16.3 and postcss-selector-parser 6.1.6, with refreshed `joi` and `ws` pins. `npm audit` now reports **0 vulnerabilities** for the app, its production dependency tree and the metadata engine. Packaging was verified with `electron-builder --dir`.

## [2.5.0] - 2026-10-16

### Added

- **Base model column** — every image now shows the architecture its checkpoint was built on (`SD 1.5`, `SDXL 1.0`, `Pony`, `Flux.1 D`, `Krea 2`, `Qwen 2.1`, `ZImageTurbo`, …), in a new **Base Model** column beside **Model**, in the viewer's sidebar, and as a **Base Models** sidebar facet whose last row is **Not resolved**. It sorts, searches and filters like every other field. Answers are resolved **per checkpoint, not per image** and cached in an offline table, so 18,000 images from 60 checkpoints costs 60 requests once, ever. On by default, with the switch, **Resolve now** and **Clear cached table** in **Settings → Base Models**.
- **Manual base-model mappings** — **Settings → Base Models** lists every checkpoint in your library with its image count, unanswered ones first, and assigns one by hand from Civitai's own list of values. A manual mapping covers every image of that checkpoint, hash or no hash, outranks the looked-up answer, never expires, and survives **Clear cached table**.
- **Base model cards in the Models tab** — base models now appear as their own labelled cards beside the checkpoints, and clicking one filters the library to that architecture.
- **Open a stack in its own window** — **Ctrl+click** (⌘+click) a stack's badge in the library or a stack card in the **Stacks** tab, or right-click an image and pick **Open Stack in New Window**. A second view, not a navigation: the drill-down behind it is left as it was, the window keeps its own size, position and title, and Escape closes it.
- **Hover previews for video and GIF** — after a **200 ms** dwell, cards in the grid, the list and the expanded stack view play a muted looping preview. One preview runs at a time, a small cache makes re-hovering free, and a mouse-down cancels. Toggle in **Settings → General → Preview videos on hover**, on by default.

### Performance

- **Large libraries open far faster** — the file watcher now uses one native recursive `fs.watch` instead of an OS watch per file, removing a 3.1-second, 20,401-handle startup crawl. On 20,008 files: first image **11,781 ms → 783 ms**, indexing **13.67 s → 2.71 s**. chokidar still covers Linux, UNC and network paths, and `IMH_FORCE_POLLING`.
- **Videos are streamed, not read whole** — a new `silkstack-media://` protocol serves byte ranges off disk against the open-library allow-list, so a 300 MB generation no longer lands in renderer memory. The MP4 `moov` box is read on its own instead of parsing the file, and `ffprobe` is a bounded fallback (15 s timeout) rather than a step every video takes.
- **Images appear while the folder is still being scanned** — the directory walk streams in batches with the cached catalog hydrating first, and thumbnails render during indexing instead of being suppressed for its whole duration.

### Changed

- **Viewer sidebar** — one card per metadata group, tag pills on a row of their own, and the favourite star moved out of Tags to sit beside the file name. Renaming is a double-click on the name; the pencil button is gone.
- **Icon-led readouts name themselves on hover**, across the whole row rather than the glyph, and the help cursor is gone from anything that is not clickable.
- **Semantic search has one switch** — the sparkles button in the search bar. The duplicate Settings card is removed and the stored preference is unchanged, so an install with it on keeps it on.
- **New images join their stacks sooner** — prompt-text grouping runs immediately after stacking instead of last, so a freshly indexed image is not left as a loose card while the model phases run.

### Fixed

- **Images no longer go missing from a stack view** — every surface derives membership from one rule (`resolveStackGroupKey`: `similarityGroupId || stackGroupId`), and a stack's key no longer changes when its newest image does.
- **A video the decoder cannot open no longer wedges the thumbnail pipeline** — the waits are bounded, the job has a 30-second ceiling, and failures are negatively cached, so a broken file cannot stall every thumbnail after it.
- **The base model now shows in the viewer window** — every window that displays one loads the checkpoint table on mount and is told when another window changes it.
- **Manual mappings cover the whole checkpoint** — a mapping filed by name answers its hashed images too, and is consulted before the looked-up answer.
- **Filtering by a base model no longer hides the toolbar** — the toolbar's render gate and the filter pills share one `useHasActiveFilters` hook, so the control that clears the filter stays on screen.

### Security

- **Root dependency audit: 22 findings → 15, both criticals cleared** — `shell-quote` 1.12.0 via `concurrently` 9.2.5, plus `http-cache-semantics`, `source-map-js`, `sharp` and `wrangler` bumped inside their current majors. The remainder are build-time only and never packed into `app.asar` (confirmed with `npm ls --omit=dev`); `braces` and `sprintf-js` have no patched release and are recorded as accepted.

## [2.4.0] - 2026-10-08

### Added

- **A 7-day free trial, and a subscription to go with it** — the premium features were only ever purchasable one way: a one-time license, bought before you could see what any of it did. There are now two doors. **Start 7-day free trial** takes a card and begins a monthly membership that converts by itself when the week ends — Gumroad emails a warning about 48 hours before the first charge, and cancelling before then costs nothing. **Buy lifetime license** is the same one-time purchase as before. Both email a key that goes into the same box in **Settings → License**. The trial *is* the subscription, which is the point: a trial purchase verifies as an ordinary active license, so the app needs no trial clock of its own and cannot miscount one — Gumroad owns the week's countdown, the charge and the conversion. The license panel labels what it is looking at — **Trial — N days left** while the week runs, **Subscription — active** after it converts, **Subscription cancelled — active until the period ends** — but all three read the same `valid` underneath, so a subscriber who cancels keeps working to the end of the period they paid for. Subscribers are also offered the buyout, in an **Own It Forever** panel on the same screen, since switching is just entering a different key.

- **Anonymous usage ping** — the packaged app sends one ping per day with a random install ID, the app version, the operating system, and the plan — free, trial or pro. Nothing from your library is included, and the country is derived from the connection with the IP discarded. It runs only in packaged builds, and the server side is one small Cloudflare Worker (`cloudflare/usage-worker/`).

### Changed

- **Auto-tagging now starts on Qwen3 1.7B** — Hermes 3 3B had been the fixed default since LLM tagging shipped; the catalog's default entry is now **Qwen3 1.7B**, so a fresh install — and any install that never picked a model in **Settings → AI Intelligence** — tags with it instead. It is the smaller of the two (the catalog's ~1.2 GB against ~2.0 GB), multilingual, and carries the best quality-per-GB in the low-VRAM tier, so the first tagging run downloads less and leaves more room beside the embedding model. Nothing else moves: the model list is unchanged (Hermes 3 3B included, still one pick away), and a model you chose yourself stays chosen — only the untouched default follows the catalog.

- **A license is now verified against the right product, and a subscription is re-checked daily** — a key is tried against the lifetime product first — byte-identical to the old path for everyone who already owns one, still a single request — and only then against the membership. A subscription can lapse (cancelled, a failed charge, a refund) and Gumroad does not push that to a desktop app, so the app pulls it: once per launch, at most once a day, the stored key is re-verified **against the product it was activated on**, never the fallback chain. Answers that state a fact — ended, refunded, charged back, charge failed — are applied immediately. Anything ambiguous, offline included, leaves the stored state exactly as it was: a key Gumroad briefly fails to recognize must not drop a paying customer, and the offline window below already bounds how long a stale state stays usable. Offline trust is unchanged and unbounded for a lifetime license; a subscription keeps working for **14 days** between successful checks, and running past that window **withholds** premium without erasing anything — the next successful check restores it with no key re-entry. That subtraction is what the re-validation exists for: without it a cancelled subscriber who never opens the app online would keep premium forever. **The product is recorded alongside the key**, since it is what decides the offline rule. **Legacy states keep working untouched** — an upgraded install's state is read as "no product recorded, therefore lifetime", which is historically exactly true — so no existing customer re-enters a key, and nothing about their stored state changes.

- **The metadata panel is five collapsible groups** — Tags, Prompt, Generation details, Performance and Raw data each fold away behind their own header, so a long prompt or a forty-row generation block no longer buries the tags under it. (The file's own stats were the sixth, Image info, until they moved into the header — see below.) All five open by default, and each remembers its own state the way the sidebar's own collapse does. Fields are flat label/value rows sharing one card per group rather than a bordered tile each, with the copy button on the row it copies, and the raw-metadata views sit in a well that inverts with the theme — light mode used to draw dark text onto a panel that stayed dark, in the JSON view and in both banners. **Performance** is drawn only for files that carry analytics, and **Raw data** stays available for a file whose metadata failed to parse, which is when reading it raw is worth the most. The group now opens on the **Full JSON** — the whole metadata block read out of the file — with the app's own parsed object one click away and the **Parsed** view retired: it held nothing but a sentence pointing at the sections above it, which are the sections above it. The file is read while the group is on screen, so Full JSON is there without being asked for, and nothing touches the file while the group is folded away. The **Copy Raw Metadata** and **Show in Folder** buttons that used to sit as a row under the last group are gone — the panel is a readout, and neither action was lost: right-click gives **Show in Folder**, and the raw JSON has a copy button on the very view that displays it. **Ctrl+F** reopens the Prompt group by itself if you had folded it away — the matches its counter reads live inside it — and puts the group back the way you left it when the search closes, without overwriting what the panel remembers.
- **The metadata panel reads a size up, and no longer in monospace** — every label, value, prompt and JSON dump in the panel was 12px, with the values set in a monospace face on top of that, which made the sidebar scan as a console transcript rather than as part of the app. The panel now sits at 14px in the same UI font as the rest of the window, the prompt included — its two blocks had been 16px monospace, and the prompt label was styled exactly like a group header, so the Prompt group showed the word "PROMPT" twice in a row in identical type. Both now read as field labels at the same size as every other row, with the copy button still on the block it copies. The monospace is gone from the panel entirely, the raw-JSON views included: they wrap to the card's width, so the column alignment it bought was already spent. Field labels also move from `gray-500` to `gray-400`, which is not a taste call: on the group card's own surface `gray-500` lands at about **3.6:1** in dark mode, under the 4.5:1 floor for body text, where `gray-400` reaches about **6.8:1** dark and **7.6:1** light — the theme-inverted gray scale makes the one token the better choice on both themes at once. Nothing outside the metadata sidebar is touched, so no other screen's type moves.

- **The metadata panel is resizable, and remembers the width you give it** — drag the panel's left edge and it stays where you put it, in the viewer and in a compact window alike. This replaces the fixed split the panel used to have: the body is a flex row, so the panel and the picture are one width cut in two and must sum to 1 — widening one without narrowing the other by the same amount overflows the frame and pushes the picture past the edge of the window it was sized for. They are now **one number**, the panel's share of the room, read once and handed to both halves: the panel takes it, the picture is given `100% - share`, and the rule that used to be an essay next to two literals some three hundred lines apart is now something the layout cannot get wrong. The default is **80/20** — a little narrower than the 70/30 the panel used to be fixed at, because its content no longer needs more, and inside the range with room to drag in either direction; dragging is live, with the panel and the picture tracking the cursor; the value is written to storage **once, when the drag ends**, not per frame; and a double click on the edge puts it back to 20%. The floor is fifteen percent of the room and the ceiling a quarter — the floor because below it the panel is a column of broken words, which the icon-led rows and paired stats have moved a good deal lower than the fifth it once was; the ceiling because past a quarter the panel stops reading as a sidebar beside the picture and starts reading as a second pane. **In a compact window the share is read against the display's work area rather than the frame**, which is the one thing this mode cannot borrow: a compact window is the *picture's* size, so a share of it would make the panel as narrow as the file is small, while the panel holds text whose needs do not shrink along with the picture beside it. That also retires the fixed 384px the compact panel used to be — it is a genuine share now, so it is ~384px on a 1920-wide display and ~768px on a 4K one, where before it was whatever 384px looked like on both. A drag there previews in the panel and commits to the window on release, the same one-resize-per-gesture pacing every other compact resize uses, and where the frame has no room left to grow the **panel crops the picture rather than rescaling it** — the picture keeps its size to the pixel, and dragging reaches the rest.

- **The compact window remembers its metadata panel** — expanding the panel in a compact window now outlives that window: close it with the panel open and the next image opens with the panel already docked, at the width you last dragged it to. Collapse it there and the window after that is the picture alone. It is remembered as the compact mode's **own** setting rather than by borrowing the ordinary viewer's sidebar flag, because that flag means "my sidebar is visible", which is the default — reading it here would have docked a panel in every compact window for every user who had never collapsed their sidebar, in a mode whose whole promise is that it starts as the picture alone. Entering the mode with the **Compact mode** button still starts on the picture, since there has to be a window shaped to the image before there is anything to dock beside it; the memory is for a window that *opens* in the mode. The restore is one motion rather than two because the new window is sized for the panel **before it is ever shown**, by the same pre-size every compact window gets, so it opens at picture-plus-panel instead of opening at the picture and widening a moment later. A panel that **Ctrl+F** docked by itself is not remembered — the search gives back what the search opened, exactly as it does in the ordinary viewer — so a search you closed does not become a standing choice about every window after it.

- **The Generation details group pairs its short rows two to a row, and every row leads with an icon** — Steps beside CFG Scale, Clip Skip beside Seed, Sampler beside Scheduler, the way a generator's own info block groups them, so the label/value rows stop stretching across the panel with a dead middle. Values that are file names or lists — Model, VAE, Generator, LoRAs, and the video and analytics rows — keep the full width they need. Each pair is its own two-column grid rather than one grid over the whole group, because a row that renders nothing is not a grid item at all: auto-placement would slide the next row's left cell up into the hole and silently re-pair everything after it, so a pair with one value missing would put Sampler beside Denoise. A pair that carries only one value is not drawn as a half-empty row at all — the survivor takes the whole row, since a lone value beside an empty cell reads as something that failed to load — and a pair with nothing at all renders nothing, so no empty row draws its divider. The group's labels are now icons, the way the file stats above are: the icon carries the meaning and its name moves into the hover text (the same native tooltip every toolbar button uses) and the row's screen-reader text — which is also what stops a label like "CFG Scale" from eating the room its two-character value needs. And with the label gone, the value no longer hugs the far edge of the row: it sits **beside its icon**, the header stats' rhythm, because a short value like "28" flung to the edge leaves a row of dead space, and inside a pair the left value was right-aligning to the middle of the card, against nothing. One x for the icon column and one for the value column, down the whole group and across both halves of every pair; the groups that kept text labels keep the label-left/value-right table layout.

- **The file's stats moved under the file name, and the Image info group is gone** — dimensions, megapixels, aspect ratio and file size were four label/value rows in a group of their own, each pair stretched across the panel's full width with a column of dead space down the middle. They are now **two rows of two under the file name and timestamp** — **2252 × 4000 / 9.01 MP** over **9:16 / 40.7 KB** — with a small icon in place of each label, the way a photo library shows a file's details, and the date itself gains a calendar-clock icon to sit in the same rhythm. Name, timestamp and stats sit together on the **same card surface as the sections below** — bare text on the panel background read as page chrome next to five bounded cards — but it is not a section of its own: no header row, no chevron, no remembered state. Two rows rather than one line because the panel is resizable and a single long row was the widest thing in the header, so it — not the content — set how narrow the panel could usefully go. The stats still read the file itself rather than its generation metadata, so they appear for a file nothing was parsed from, exactly as the group did, and the rows wrap when the panel is narrow. The labels are kept as screen-reader-only text rather than dropped, since "9:16" is only self-explanatory once you know it is an aspect ratio; a settings record written by an older build still carries the retired group's key, which is read normally and simply has nothing to open. Aspect ratios also stop being mathematically exact and unrecognisable — **2252×4000 now reads 9:16, not 563:1000**: a ratio is shown by the name of the *nearest* ratio people actually name (1:1, 4:3, 3:2, 16:9, 21:9 and their portrait counterparts) when it lies within **2.5%** of it, and keeps its exact reduced form otherwise. Nearest rather than first-match, and 2.5% rather than a tighter window, are both sized by the list itself: the window is wider than half the closest pair of names (5:4 and 4:3, 6.25% apart) so order must not decide, and the common near-misses sit between 1.5% and 2.5% — **960×1176 reduces to the 40:49 a user asked about, 2.04% off 4:5, and now reads 4:5**, while 1344×768 reads 16:9. SDXL's own bucket reductions sit just beyond the window (7:9 is 2.78% off 4:5, 13:19 is 2.63% off 2:3) and keep their exact form, so a bucket name is never replaced by a neighbouring one that is not what the bucket is. The same function builds the **Aspect Ratio** filter's option list, so that dropdown gets the recognisable names too, and its matching stays consistent by construction.

### Fixed

- **Moving or renaming an image no longer throws away everything derived from it** — image identity is path-derived (`{directoryId}::{relativePath}`), so a move changes an image's id and every record keyed by it, and the file watcher reports the move as `unlink(old)` + `add(new)`: the delete path destroyed that image's annotations and vectors, and the add path re-extracted, re-tagged and re-embedded the file from scratch at its new location. The derived records are now **re-keyed** from the old id to the new one immediately after the filesystem operation — the JSON metadata-cache record, rewritten in place in whichever layout its cache uses so the target cache classifies the file as already cached instead of re-parsing it; the thumbnails; and the annotation and semantic/prompt vectors. The existing delete paths then find nothing to destroy and the pipeline gates skip every phase, so a moved or renamed image keeps its tags, annotations, thumbnail and embeddings and costs no re-indexing, while a file that is genuinely deleted keeps every protection it had. Each leg fails soft — a failed cache move costs a re-parse and nothing else — and the whole relocation is exercised by dedicated store, cache and drag tests.

- **The AI features now start in their proper order — tag first, then index** — switching them on with the master toggle, or making them possible again by activating a license, resumed the semantic index directly, skipping the enrichment pass that runs ahead of it everywhere else. A freshly added image was therefore embedded from its prompt and existing tags alone, with no auto-tags (the index text weights them *above* curated tags) and none of the hidden synonym vocabulary — and the moment the tag pass did run it cleared that image's index stamp, forcing a full second embed of text that had just been indexed in its weaker form. The switch now enters the same post-indexing pipeline startup and the file watcher use, so auto-tagging completes before the semantic phase and the enrichment is in the very first embed. Every phase of that round is idempotent, so flipping the switch on a library that is already processed costs one cheap pass, and with the semantic-search preference off the round stops after tagging without creating the embedding coordinator. A license activated mid-session takes the same path, for the same reason — including when semantic search is switched off, where activation now starts tagging alone instead of doing nothing at all — and images an earlier license already tagged and indexed are skipped by their stamps, so a renewal over an existing library re-embeds nothing.

- **The app no longer calls out to a font CDN on every launch** — `index.html` requested an Inter stylesheet from Google Fonts, with two preconnects, but nothing in the codebase ever applied it: `fontFamily.sans` is the platform UI stack and no rule anywhere set `font-family: Inter`. The request changed nothing on screen and bought a page view per startup in an app whose whole claim is that your library never leaves the machine. The link and its preconnects are gone, and the app renders exactly as it did, because the font it was actually using was never the one being downloaded.

- **The compact window grows with the zoom** — magnifying in compact mode left the window exactly the size it opened at, so the picture was cropped by a frame that never moved. The frame now grows into whatever the display still has, and it does so **per axis**: a frame is usually out of room in one direction long before the other, and a portrait file on a wide screen is out of height at its opening size with most of the width still free — so a shared ratio froze exactly where the zoom started. A 1024x1024 that had 3% of headroom now fills the screen as it is zoomed, and a 832x1216 widens across it. The window still never shows background and still never leaves the work area: each axis stops at the display, and the magnification past that point crops and pans inside the frame as before, with zooming back out returning it to the image's own shape.
- **The compact window moves in one motion per zoom step** — the frame was resized and then re-centred as two separate window operations, so each step of a zoom drew the window at its new size in its *old* place before it jumped to where it belonged: 182px off on the way in, 293px on the way out, on every step in both directions. Size and position are now committed together, so there is no in-between position left to see. The window is also asked for its new shape *before* the picture is drawn at the new magnification rather than after it, and a pan that a resized frame no longer allows is corrected on the resize's own frame — three small motions per step, arriving one after another, are now one.
- **Magnifying no longer makes the picture flicker** — every step of a zoom resized the window, and Windows takes 45–95ms to put new content on screen after a resize (measured on a bare window with none of this app in it, so it is not a cost the viewer can render its way out of). Steps of a real flick are ~40ms apart, so at speed the resizes arrived faster than they could be shown and the picture never once appeared at the size it was actually at. That was the flicker. Magnifying now moves only the picture — something the graphics layer does in a single frame — and the window opens around it **when the zoom stops**: a flick's dozen steps are a handful of resizes at the end instead of a dozen through it. A coalesced flick can ask for a frame two and a half times the size it was showing, though, and a resize of that size was the one thing left in this mode that read as a flash — photographed through a zoom run, what is on the glass for the 40–60ms before new content reaches the screen is the previous frame **rescaled** into the new rectangle: the picture at the right size, because the frame follows the magnification, but resampled, with the padding and the drag bar rescaled along with it. That cost is proportional to how far the resize moved, so the growth now lands in steps no larger than a single wheel step's (**1.25**), each one waiting for the last to be shown; ordinary scrolling is untouched, since a wheel step already moves the frame by only 1.11–1.24. Zooming **out** is still applied immediately, so the frame is never left larger than the picture and no background is ever shown; zooming in magnifies inside the frame it has and the frame catches up the moment you stop, the same crop-and-pan the viewer already uses once a window has reached the edge of the screen.
- **The compact window shrinks when you zoom out** — the frame followed the magnification up but never down: once the picture was back at its fit the window stayed the size it had grown to, and scrolling the other way did nothing at all, because the zoom was floored at 1x in three separate places. The floor is now the **window's own minimum** rather than 1x — the frame stops when its dominant axis reaches **40% of the screen**, or when it would be smaller than the window manager will make it, whichever comes first, so a wide panorama stops sooner than a square does. The share is taken on the axis the frame actually fills: a 288px stop on a 2048x1152 display is a quarter of the *height* but only a seventh of the width — 3.5% of the screen's area — which is what "25% of 25%" looked like. At 40% a file shaped like that display stops at **808x454** instead of 505x284, and a square one at **454x454** instead of 288x288. The frame also shrinks **about its centre** rather than holding its corner, so stepping the window down does not walk it towards the top-left of the screen, and a window you have moved by hand keeps the spot you put it in. Zooming out now takes the window down with the picture exactly as zooming in takes it up, and it stops where the frame is still covered by the picture: any smaller and the background this mode exists to hide would show through. There is no way to pace a shrink the way a growth is paced — a frame left larger than its picture *is* the flash — so every step down is a **proportion** (÷1.2) instead of the flat 0.25 the wheel subtracts, which from 1x would have asked for a third of the window in a single commit. The zoom-out button, the slider and Reset all follow the same floor, and Reset is live below the fit, since that is the way back up.
- **The compact window keeps the size you give it** — shrinking the window by scrolling wrote the *magnification*, which belongs to the image you are looking at, so the next image opened at its own fit again and the size you had chosen was gone. The gesture now writes the same remembered size a hand-drag writes, and that number outlives the image: the window you leave is the window the next image opens in. Below the fit it is a **share of the display** rather than a multiple of the image's own fit — the frame's dominant axis comes out at that share of the display dimension the file's fit fills — so it means the same thing for every file: a portrait opened after a landscape lands on the same share of the screen rather than on its own 100%, and two files that run out of the same dimension, a wide landscape and a square on a wide display, open with that edge identical. The hand-drag reader was brought into the same unit: a magnified frame that a hand dragged down to the picture's own size used to be remembered as "one times the fit", a number the sizing rule now reads as a share of the screen and answers with a window several times the size that was dragged. A drag that comes out under the smallest frame the window manager will make is **refused rather than clamped**: the window keeps the size the hand gave it and the remembered size stays at the last one both images could honour, where a clamp would spring the frame back out to a size nobody asked for and a smaller one carried forward would open the next image with its background showing.
- **Wheel-zooming no longer nudges the picture sideways** — every step of a wheel zoom magnified the picture and then moved it to keep the point under the cursor in place, and the window — which grows to hold the magnification — put the picture back in the middle a moment later. Two motions, in opposite directions, for one step: that is what a zooming picture jittering sideways is. The picture is now anchored only on an axis the display has actually **stopped the frame on**, where magnifying really does crop it and the pane it is measured against is not going to change. On an axis the frame can still grow into, the middle is the only place the picture can end up, so that is where it stays: one motion per step, in one direction. A portrait file on a wide screen shows both at once — it runs out of height at its opening size, so the wheel magnifies about the cursor vertically, while the width keeps following the zoom and nothing is pushed sideways.
- **Model-loading progress is visible again** — clicking **Auto-Tag** shows *"Loading AI model: N%"* with a filling progress bar while the tag model is fetched and loaded into GPU memory, instead of a pill that disappeared for the entire load and reappeared only once the first image was tagged. Semantic indexing shows the same readout during its model load, rather than counting images it is not yet indexing.
- **The metadata panel opens *inside* the compact window** — the sidebar button in the compact bar used to be a way out of the mode: one press threw away the window you had shaped to the image and re-fit it to the app's normal viewer, because the panel and the mode were mutually exclusive. It now docks the panel into the compact window instead. The picture keeps the size it has, to the pixel — it is pinned, never rescaled — and the window grows by exactly the panel's width to hold it, so nothing that was on screen moves when the panel arrives. When the display has no room left to grow into, it is the *pane* that gives way: the picture is **cropped rather than shrunk**, and dragging it reaches the rest, with the minimap appearing to say which part you are on. Opening is one window resize with the panel's contents fading in behind it, and closing fades them out before the frame is taken back in, so the panel is never drawn clipped while it moves. **Ctrl+F** docks the panel on the same terms rather than handing the picture back to the desktop, and a window you have dragged by hand with the panel open is still remembered as the picture's own size, not the picture plus panel. The panel's state in the compact window is kept apart from the ordinary viewer's sidebar flag, and now outlives the window — see *the compact window remembers its metadata panel* above.
- **Shift+click selects exactly the run you can see** — the run connects the clicked card to the **nearest edge** of the selection: clicking before it fills up to its *first* image, clicking after it extends from its *last*, and a click landing inside fills the gap back to the last image picked. It is always unioned with what is already selected, so nothing is ever dropped, and a selection built part by part keeps its gaps instead of being swept into one block when you click past it. The run is measured in the order the cards are actually drawn — with stacks (or a sorted table) that order is not the library's, so a run could light up images scrolled far away while leaving the cards between the two clicks unselected. Two gestures that used to miss the range entirely now work: a Shift+click on a card's **checkbox** (the box's own handler swallowed the modifier, so it toggled that single image and left the images in between unselected) and a Shift+click continuing a selection built by simply opening images (the run was anchored on the last image *opened* rather than the last one *picked*). Previously a Shift+click could also wipe the selection and pop open the viewer instead.

### Security

- **Dependency audit comes back clean in all three packages** — `npm audit` reported 24 findings at the workspace root (1 critical, 19 high), 3 in the AI module and 5 in the metadata engine; it now reports **zero** everywhere. Every fix lands inside its current major version, so nothing here is an API change: Electron 43.7.7, Vite 8.3.2 (its `server.fs.deny` bypass on Windows alternate paths mattered because the dev server binds the LAN), Vitest 4.1.11, electron-builder 26.15.3, `concurrently` 9.2.4, and Recharts/Zustand to their latest 3.x and 5.x. The transitive packages no direct bump can reach are pinned with `npm overrides` — `tar` (the critical one), `js-yaml`, `nanoid`, `form-data`, `@xmldom/xmldom`, `browserslist`, `ip-address`, `joi`, `postcss-selector-parser`, `baseline-browser-mapping`, and each of the three `brace-expansion` major lines separately, since a single global pin would force v1 consumers onto v5. The `shell-quote` override that pinned **1.8.4** — a version that itself became vulnerable after the pin was written — is gone; `concurrently` 9.2.4 carries the patched 1.9.0 on its own.
- **The app no longer ships `axios`** — it was declared in `dependencies` but imported by nothing: not in `src/`, not in `electron/`, not in the AI module or the metadata engine. Its only effect was to carry itself and `form-data` into `app.asar`, 22 advisories between them, for code that never ran. Both are out of the packaged app; `wait-on`, a dev-only tool, still resolves a patched axios that never reaches the build.
- **The metadata parsers no longer backtrack quadratically** — CodeQL's default setup flagged 18 high-severity alerts, 13 of them `js/polynomial-redos` on the parser regexes. They were real: `/(\d+)x(\d+)/` against a size field that never contains an `x` ran **462ms on 40KB** because `\d+` walked to the end of the string at every start position and then backtracked looking for a literal that wasn't there, and `/<lora:([^:>]+):[^>]*>/gi` did the same with `[^>]*` on a prompt whose LoRA tags were never closed — **519ms** on the Fooocus variant. Every affected quantifier is now bounded (`{1,6}` for dimensions, `{1,200}`/`{0,50}` for LoRA names and weights, `{0,20000}?` for the Civitai resources block), which makes each attempt cost a constant instead of a function of the input length and turns the whole scan linear. The bounds are far above anything real metadata contains, so results on actual images are unchanged: a 2,678-character Civitai block with 40 resources still parses, and the guard test asserts both the timing and the extracted values.
- **`&amp;` is decoded last, so escaped entities decode exactly once** — `decodeXmlEntities` replaced `&amp;` before the numeric decoders ran, so an entity that was escaped in the source — `&amp;#60;`, which means the literal text `&#60;` — came back as `<`. The `&amp;` pass now runs after `&lt;`, `&gt;`, `&quot;`, `&apos;` and both numeric forms, keeping every entity to a single decode. Ordinary single-escaped text is untouched, which the guard test pins down case by case.
- **Two CodeQL alerts were dismissed as false positives, not "fixed"** — `electron/main.mjs:2463` strips tags from `mockUpdateInfo.releaseNotes`, which is a hardcoded object literal twenty lines above it inside the dev-only `test-update-dialog` handler, so no untrusted data reaches the replace chain; and `scripts/generate-release.js:55` calls `.replace(']', '')`, which deliberately replaces only the first occurrence because it is removing the closing bracket from a version heading. Both are dismissed with their reasoning recorded rather than silenced by a code change that would have made the real behaviour worse.

A note for anyone changing a parser: the same regexes exist in **two trees** — `src/services/parsers/` and `packages/metadata-engine/src/parsers/` — and they are forks, not re-exports. They have drifted in both directions (`forgeParser.ts` is 198 lines in one and 174 in the other), and they have *diverged in approach*, not just in age: the `src/` copies were refactored onto a shared `extractLoRAsWithWeights` helper in `src/utils/promptCleaner.ts` while the package copies still inline their own LoRA patterns. CodeQL only flagged the package copies, because it treats a packaged module's exported parameters as library input and could not find a taint source reaching the app-internal ones — so fixing only what it flagged would have left the version the app actually ships still quadratic. Both trees are fixed here, `src/__tests__/parser-redos-guard.test.ts` now asserts the bounds in both directions, and collapsing the fork is worth doing on its own merits.

## [2.3.0] - 2026-09-20

### Similarity Stacks (Premium)

- **Vector-based prompt grouping** — prompts are embedded with the same local model that powers semantic search, and images whose prompts *mean* the same thing are grouped together, so reworded, translated and synonym-only variations land in the same stack
- A stack now forms when **either** the lexical hybrid (0.6·Jaccard + 0.4·Levenshtein) **or** the vector cosine clears its bar — the merge is a union, so vector similarity can only *add* members and can never split a group text matching already found
- Vector grouping is additive over text matching, so stacks still work with AI features switched off
- Group by **Prompt**, **Model** or **Loras**, or turn grouping off
- **Highlight prompt variations** — with Prompt grouping on, the words that differ between the prompts in a stack are highlighted
- Stacks view gains **Most Images** / **Fewest Images** sort orders (view-scoped, never persisted)

### AI Feature Control

- **Master AI on/off toggle** in the top bar — one button disables all model loading, semantic search and auto-tagging (license-gated)
- **Settings → AI Intelligence** manages cached models end to end: every model on disk is listed with its size and can be deleted individually; deleted models are re-downloaded on demand
- AI settings section reorganised

### Image Viewer

- **`Ctrl+F` in-prompt search** — search inside the prompt of the current image, with match highlighting, a match counter, `Enter` / `Shift+Enter` cycling with wrap-around, and `Esc` closing the search without closing the viewer
- **Minimap** appears when zoomed in and can be dragged to navigate; zoom percentage and one-click reset in the footer
- **Compact window mode** (*Fit window to image*) collapses the viewer into a window sized to the image; maximise, free resize and fullscreen all handled correctly in this mode

### Pipelines & Reliability

- **Auto-watch consistency rewrite** — in-place overwrites (`change` events) force a re-index; an unlink + add inside one batch window is treated as a **replace** (the stale store entry is dropped before the re-add, so the new content is actually indexed); sidecar JSON edits re-index the image; deletions are always delivered before additions
- Folders on removable drives that go offline and come back resume monitoring automatically

### UI

- Sort order dropdown moved from the sidebar to the **top bar**, so it stays reachable with the sidebar collapsed
- **Copy Image Path** added to the context menus (grid, table, stacks, image modal)
- Global **auto-watch toggle** button in the top bar
- Toasts repositioned below the top bar (they were rendering underneath it)
- Tags panel sorted by count
- Image preview pane removed

### Under the Hood

- **Electron 43**
- New CLI command `npm run prompt <file>` — extract a plain prompt from a workflow JSON or a media file, with content-based detection and `--negative` / `--json` / `--require-prompt`
- Krea2 / OREX style-selector ComfyUI node support
- Parser fixes, CLI fixes, more efficient model loading, cleaner semantic indexing progress
- MPL compliance update

### Fixed

- Incorrect vector similarity grouping
- Fullscreen handling in compact mode
- Viewer zoom, navigation and sidebar fixes
- Notifications hidden behind the top bar

### Not Included

- **Gemma-4-E2B** was evaluated as a tag-generation model and rejected: as a multimodal instruct model it will not perform the plain text-only tag extraction the pipeline requires. The trial was rolled back and the existing tag models are unchanged.

## [2.2.0] - 2026-08-21

### AI Intelligence (Premium)

- Fully local **semantic search** and **LLM auto-tagging** powered by WebGPU — images, prompts, and tags never leave your machine
- Whole AI section gated behind a premium license (stamped, tamper-checked validation)

### Semantic Search

- Search by meaning with local Qwen3-Embedding models (0.6B / 4B / 8B; arctic-embed fallbacks) — model selectable in Settings
- Semantic mode toggle in the search bar with live loading/ready/error status
- Union with keyword search — semantic hits first, keyword-only appended, deduplicated
- Sparkle badge on semantic hits in the grid and table views
- Relevance sort order while semantic search is active
- Model-aware thresholds + lexical blend with synonym/hypernym expansion for search quality
- One-time indexing per image, persisted in IndexedDB (`semanticVectors` store, DB v8) and resumed across restarts

### Auto-Tagging with LLMs

- Qwen3-powered tag extraction from embedded prompts (Qwen3 0.6B–8B; Llama 3.2 1B/3B and Hermes 3 3B/8B remain available)
- One model call per image → one bounded flat list (max 15 tags) including search-friendly synonyms
- Processed-once flag; **Clear Auto-Tags** resets it for re-evaluation
- Rule-based fallback when WebGPU is unavailable; auto-tagging shares one WebLLM engine with semantic search

### AI Model Management

- Footer AI-model pill with declared VRAM per model and load/eject controls
- Settings → AI Intelligence: model selection, semantic search toggle, indexing progress and errors

### GPU Selection in Settings

- GPU dropdown lists detected adapter names (auto / high-performance / low-power / software)
- `requestDevice` shim raises WebGPU buffer limits to adapter caps (larger models fit)
- Fixes WebLLM running on the iGPU of dual-GPU laptops (DXGI_ERROR_DEVICE_HUNG) — pick High performance

### Reprocess Images

- Settings → Reprocess Images wipes derived data (thumbnails, auto-tags, semantic vectors) and rebuilds the library through the full pipeline; disabled while processing is in flight

### Developer Tools

- DevTools shell with Semantic Search Tester and Auto-Tagging Tester against an isolated test store (library DB untouched)

### Bug Fixes & Polish

- Semantic search no longer activates by itself — respects the settings toggle
- Clear semantic search resets index state consistently
- Relevance sort appears only while semantic hits are on screen; restores durable sort when cleared
- Offline launches skip AI model loads without erroring
- Semantic tester previews reuse the app thumbnail cache; persisted IDs matched against historical and current shapes

## [2.1.0] - 2026-08-10

### Video Metadata Support

- Bundled ffprobe for MP4 probing — video metadata works without ffmpeg/ffprobe on PATH
- Rotation-aware video dimensions (portrait phone recordings display correctly)
- ComfyUI MP4 (mdta) metadata extraction — videos show full generation parameters like images
- Pure byte-level mdta parser fallback for machines where the bundled probe can't run

### Expanded Format Support

- TIFF metadata extraction (IFD walker reads Make/Model tags, incl. ComfyUI SaveWebP metadata)
- WebP parsing no longer fails when exifr errors — ComfyUI WebP metadata read from TIFF bytes directly

### ComfyUI Parser Expansion

- Qwen-Image / Qwen-Image-Edit text encoder support
- MiniMax H3 video models (text-to-video, first/last-frame image-to-video)
- LTXV video model family — schedulers, conditioning, latent upsampling, audio latents, video VAEs
- Additional nodes: CreateVideo, SaveVideo, EmptyImage, GetImageSize, PrimitiveInt/Float, ManualSigmas, VAELoaderKJ, LatentUpscaleModelLoader, CFGNorm, and more
- Improved subgraph traversal for prompt and parameter resolution

### Model View

- Images without model metadata now grouped under a filterable **(no model)** entry

### Clipboard & Context Menu

- **Copy Image** re-encodes non-PNG formats (e.g. JPEG) to PNG on the fly — clipboard copy now works for every format
- Right-click context menus work from stack cards and expanded stack views
- Layered Escape: with the context menu open, Escape closes only the menu; a second Escape closes the stack view

### Bug Fixes & Polish

- License tab errors no longer break the production packaging build
- Format-aware file parameter display for video files in the image modal
- **SilkStack-cli** launches again under modern Node — exifr is now imported with a cross-environment-compatible form (Node's ESM loader can't resolve exifr's named `parse` export from its CJS build)

## [2.0.0] - 2026-08-03

_Release notes to be added._

## [1.1.2] - 2026-04-20

- Updated **axios** to latest version (1.15.1) for security and performance
- Updated **rollup** and other build dependencies in `packages/metadata-engine` to fix path traversal and ReDoS vulnerabilities
- Fixed high-severity vulnerabilities in **Electron** (upgraded to 41.2.1)
- Resolved vulnerabilities in **picomatch**, **tar**, and **brace-expansion**
- Updated **wait-on** to latest version (9.0.5)
- Verified build and application stability after major upgrades

## [1.1.1] - 2026-04-20

- Upgrade to **Vite 8** (introducing the Rolldown unified bundler)
- Upgrade to **Vitest 4** and **@vitejs/plugin-react 6**
- Added `lightningcss` for optimized CSS minification
- Fixed vulnerabilities in `vite` and related dependencies
- Restored missing `eslint` dependency to devDependencies
- Fixed Vitest configuration compatibility with version 4

## [1.1.0] - 2026-04-15

- Add context menu to Folder icons in collapsed sidebar
- Option to remove confirmation dialog when deleting files
- The sort mechanism is saved after app restart
- Use ctrl+scroll to control thumbnail size in the grid
- Updated zoom controls in Image view (consistent with image grid)
- Remove option to display file names below the image
- Removed Edit metadata functionality
- Different zoom levels for Library, Smart library and Model view
- Remove file from library if underlying file is deleted
- Bug fixes and improvements
  - Bigger Emoji icons
  - Optimized thumbnail file size to make library compact
  - moved delete button (so it is visible even if the sidebar is collapsed)
  - Images can now be dragged and dropped to external apps (ComfyUI) even when images are zoomed in

## [1.0.0] - 2026-04-07

### Added

- **An adaptive Image Grid** that automatically adjusts images based on the aspect ratio of the images and reduces white spaces.
- **Collapsible UI** that focuses on providing the best user experience for viewing images.
- **New Window layout** that is more compact and easier to navigate.
- **Easier Themes** - Removed the need to apply themes manually. The app will now automatically apply the system theme (Light/Dark).
- **Navigation improvements** - Added folders to the sidebar for easier navigation. You can also add emoji icons to folders 😉.
- **Support for Removable Drives** - You can add folders from removable drives (USB drives, SD cards, mount encrypted drives etc.) to the sidebar and the app will automatically restore the folders when the drive is reconnected.
- **& A lot of usability improvements** - Just try it out 😉.

## [0.13.0] - 2026-02-03

### Added

- **Video & GIF Support**: Early implementation of support for video formats (MP4, WEBM) and GIFs, allowing indexing, thumbnail display, and playback within the viewer.
- **Image Stacking Navigation**: Fully implemented stack navigation, allowing users to stack images with the same prompt, drill down into stacks, and navigate back to the main view seamlessly.
- **Subfolder Removal**: Added ability to exclude specific subfolders from the index directly from the directory tree context menu.
- **Partial Folder Refresh**: New efficient refresh mechanism for subfolders that updates only the specific directory cache without re-indexing the entire library.
- **Random Sort**: New "Random" sort order with a "Reshuffle" option.
- **UI & UX Improvements**:
  - Added "Copy Raw Metadata" to context menus.
  - Removed expansion arrows from empty folders to improve navigation clarity.

### Improved

- **Indexing Performance**: Major underlying optimization to file indexing (Phase B), significantly reducing time and UI lag for large libraries. Switched to synchronous header reads with controlled concurrency, eliminating disk contention and improving read times by ~98% (from ~800ms to ~10ms).

### Fixed

- **Thumbnail Staling**: Resolved issue where thumbnails stuck to old versions after overwriting files.
- **Prompt Library**: Fixed crashes/instability in the Prompt Library (IndexedDB errors).
- **Cache Management**: Refactored cache manager code to adhere to best practices.
- **Indexing Resiliency**: Fixed an issue where interrupted indexing operations left files with incomplete metadata (stubs) in the cache that never got re-indexed. The system now automatically detects these incomplete entries on startup/refresh and forces them to be fully enriched, eliminating the need to clear cache after an interrupted scan.

## [0.12.2] - 2026-01-24

### Improved

- **Indexing Performance**: Faster Phase B indexing with head-only reads, deferred cache flushes, and batched UI merges/filter refresh to reduce stalls.
- **Image Loading Speed**: Modal and preview images now load faster via thumbnail placeholders and Blob URLs instead of base64.
- **ComfyUI LoRA Selection**: Added a searchable field for LoRAs in the "Generate with ComfyUI" modal.
- **Recent Tag Suggestions**: Newly added tags now show in suggestions and the list remains available when adding multiple tags.
- **External Drag & Drop**: Enabled dragging images from ImageModal to other programs.

### Added

- **Batch Export**: Export selected or filtered images in bulk to a folder or ZIP with progress tracking (desktop only).
- **Privacy Settings Tab**: New Privacy tab with content filtering controls for sensitive tags and blur behavior.

## [0.12.1] - 2025-01-13

### Fixed

- **V8 Cache Serializer Chunking**: Implemented size-based chunking to prevent oversized cache writes.

### Added

- **Grid Toolbar Selection Actions**: Added GridToolbar with selection actions for faster multi-image workflows.
- **Settings Modal Double-Click Toggle**: Added double-click toggle behavior for the settings modal.

## [0.12.0] - 2025-01-12

### Added

- **Smart Library Foundation - Image Clustering**: Revolutionary clustering system that organizes images into prompt-similarity stacks:
  - Background clustering worker with TF-IDF vectorization and hierarchical clustering
  - Multiple similarity metrics: Jaccard (token-based), Levenshtein (character-based), and hybrid scoring
  - Prompt normalization and FNV-1a hashing for efficient deduplication
  - Stack cards showing cover image, prompt preview, and image counts
  - StackExpandedView for browsing images within each cluster
  - Real-time progress streaming across clustering phases
  - File watcher integration: deletions automatically update clusters and remove empty ones

- **TF-IDF Auto-Tagging Engine**: Intelligent automatic tag generation from image metadata:
  - Metadata-weighted boosts for model and LoRA names for more relevant tags
  - ComfyUI workflow facts resolver for enhanced metadata extraction
  - Displayed in ImageModal and ImagePreviewSidebar
  - Auto-tag filtering with frequency counts
  - "Promote to tag" workflow to convert auto-tags into permanent tags
  - Per-tag removal capability

- **Enhanced Generation Workflow**: Comprehensive improvements to image generation modals and accessibility:
  - Generate dropdown in header for quick access to A1111 and ComfyUI generation from anywhere
  - Support for generation from scratch without requiring a base image
  - "Generate" option added to gallery context menu
  - Parameter persistence across sessions: model, LoRAs, cfg_scale, steps, randomSeed, and sampler/scheduler
  - "Load from Image" button to restore original image parameters after adjusting persisted values
  - Separated Sampler and Scheduler into distinct fields in ComfyUI modal (matching ComfyUI interface)

- **Smart Library UI**: Complete browsing interface for clustered images:
  - SmartLibrary.tsx with grid layout for stack cards
  - StackCard.tsx showing cover, prompt, and counts
  - Collections sidebar with filtering capabilities
  - Loading and empty states for better UX
  - Aligned with Gallery view for consistent experience
  - Reuses ImageGrid component for efficiency

- **Intelligent Deduplication Helper (Beta)**: Foundation for managing duplicate images:
  - Heuristic ranking: favorites -> file size -> creation date
  - Visual badges in ImageGrid for "best" vs "archived" images
  - Manual selection override support
  - Disk space savings estimation
  - Persistent deduplication preferences

### Changed

- **Directory Navigation**
- Refactored root folder behavior to align with standard Explorer patterns. Clicking a root folder row now selects and filters its content directly instead of opening the system file explorer.
- "Auto-watch" and recursive subfolder scanning are now enabled by default. New folders automatically index and watch all nested subdirectories.

### Improved

- **Performance Optimizations**:
  - Lazy thumbnail loading with IntersectionObserver for faster stack rendering
  - Increased thumbnail concurrency in thumbnailManager
  - Precomputed token/Jaccard filter to skip expensive Levenshtein comparisons
  - Efficient background worker architecture for non-blocking operations

- **Enhanced IPC & Cache Management**:
  - Exposed userData and FS helpers via IPC for cache operations
  - Stream progress updates across all clustering phases
  - Multiple cache path fallbacks for increased reliability
  - IndexedDB version bump to resolve mismatch issues
  - Guarded cache IPC writes against oversized metadata payloads to prevent scan crashes

### Technical Improvements

- **ComfyUI Integration**: Extended comfyUIParser.ts with workflow facts resolver for better metadata extraction

## [0.11.1] - 2025-01-10

### Added

- **External Drag & Drop**: Enabled native drag and drop support for images in the Gallery View. Users can now directly drag images from the application to external programs (ComfyUI, Photoshop, Discord, file explorer, etc.) for a seamless workflow.

### Fixed

- **Forge Metadata Parsing**: Fixed "No normalized metadata available" issue for images created with newer Forge versions (f2.0.1+). The Forge backend update removed "Forge"/"Gradio" keywords from metadata, causing images to fall through to A1111 parser. Updated detection logic to recognize Forge version patterns (`/Version:\s*f\d+\./i`) in addition to keyword matching. (Issue #108)
- **Image Compare Mode - Hover & Slider**: Fixed critical rendering bug where images appeared as black screen in Hover and Slider comparison modes. The issue was caused by `react-zoom-pan-pinch` wrapper not receiving explicit height styles, causing the container to collapse to 0px height. Added `wrapperStyle` and `contentStyle` inline styles to force proper dimensions.

### Improved

- **Auto-Watch Instant Sync**: Activating auto-watch now triggers an immediate folder refresh, ensuring the gallery is instantly synchronized with the current directory state without waiting for the next file change event.
- **Image Compare Mode - Slider Interaction**: Significantly improved slider usability:
  - Expanded clickable area from 1px to 40px (20px on each side of the divider line) for much easier dragging
  - Removed 180ms transition delay during drag operations for instant response
  - Smooth transitions still apply when using keyboard or range input for fine adjustments

## [0.11.0] - 2025-01-07

### Added

- **MetaHub Save Node for ComfyUI**: Official companion custom node released alongside this version:
  - Custom node that auto-extracts all generation parameters from ComfyUI workflows
  - Saves metadata in both A1111 and Image MetaHub formats for maximum compatibility
  - Includes MetaHub Timer Node for accurate performance tracking
  - Available on [ComfyUI Registry](https://registry.comfy.org/publishers/image-metahub/nodes/imagemetahub-comfyui-save) and [GitHub](https://github.com/skkut/ImageMetaHub-ComfyUI-Save)
  - Enables instant parsing (10-20x faster) and future-proof ComfyUI support without nodeRegistry maintenance
- **Auto-Watch Functionality**: Automatic folder monitoring for real-time image detection:
  - Individual toggle per directory with eye icon in directory list
  - Real-time file monitoring using chokidar for instant detection
  - Intelligent debouncing (500ms) and batch processing for optimal performance
  - Silent background processing without notifications or interruptions
  - State persistence - watchers automatically restored on app restart
  - Support for PNG, JPG, JPEG, and WEBP formats
  - Filters cache folders and system directories automatically
  - Perfect for monitoring ComfyUI/A1111 output folders during generation
  - **ComfyUI Generation Integration**: Complete workflow-based image generation directly from Image MetaHub:
    - "Generate with ComfyUI" button in ImageModal for creating variations
    - Full parameter customization (model, LoRAs, seed, steps, CFG, size)
    - Real-time WebSocket-based progress tracking during generation
    - Copy workflow JSON to clipboard functionality
    - Automatic integration with MetaHub Save Node for metadata preservation
    - Purple-themed UI distinct from A1111 integration
    - Connection testing and settings persistence
  - **Unified Generation Queue**: New queue sidebar for tracking A1111 and ComfyUI jobs:
    - Toggle queue from footer with badge count
    - Per-item progress with steps/images and overall progress bar
    - Actions for cancel, retry, remove, clear finished, and clear all
  - **Enhanced A1111 Generation**: Major improvements to Automatic1111 integration:
    - Model and LoRA selection with search filters in generation modal
    - Image size controls (width/height inputs)
    - "Remember last selected model" - automatically selects previously used model
    - Renamed "Generate Variation" to "Generate with A1111" for clarity
- **WebP Image Support**: Full support for WebP format across the application:
  - WebP indexing, parsing, and preview generation
  - MetaHub Save Node metadata detection in WebP files
  - Extends compatibility beyond PNG and JPEG
- **MetaHub Save Node Extended Support**: Enhanced integration with ComfyUI MetaHub Save Node:
  - **Automatic Tags Import**: Tags from `imh_pro.user_tags` are automatically imported into ImageAnnotations system for filtering
  - **Notes Display**: Notes from `imh_pro.notes` shown as read-only metadata in ImageModal and sidebar
  - **Performance Metrics**: GPU/performance analytics display with three-tier metric system:
    - Tier 1: VRAM peak usage, GPU device, generation time
    - Tier 2: Steps/second, ComfyUI version
    - Tier 3: PyTorch and Python versions
  - **Verified Telemetry Badges**: Visual badges and filter for images with verified analytics data
  - **Timer Node Support**: Integration with MetaHub Timer Node for accurate performance tracking
  - Support for both `analytics` and `_analytics` field naming conventions
- **Performance Analytics Dashboard**: New analytics visualizations for images with MetaHub Save Node telemetry data:
  - **Overview Cards**: Average speed (it/s), VRAM usage (GB), generation time, and telemetry coverage percentage
  - **Generation Time Distribution**: Histogram showing distribution of generation times across time buckets (< 1s, 1-5s, 5-10s, etc.)
  - **Performance by GPU Device**: Dual-axis bar chart comparing average speed and VRAM usage across different GPU devices
  - **Performance Over Time**: Timeline chart tracking generation speed and VRAM trends over days/weeks/months
  - **Dismissible Promo Banner**: Top banner with links to MetaHub Save Node (ComfyUI Registry and GitHub) for users without telemetry data
  - **Subtle Footer Reminder**: Always-visible footer link encouraging adoption of MetaHub Save Node
  - **localStorage Persistence**: Banner dismissal preference saved to avoid repeated prompts
- **Standalone Metadata Engine Package**: Extracted `@image-metahub/metadata-engine` v1.0.0-beta.1 as publishable npm package:
  - Parse metadata from 15+ AI generators (ComfyUI, InvokeAI, A1111, DALL-E, Adobe Firefly, Midjourney, etc.)
  - Dual build: CommonJS + ESM with TypeScript declarations
  - Normalized BaseMetadata schema for all formats
  - SHA-256 hashing and dimension extraction
  - Apache-2.0 license, ready for ecosystem adoption
  - Package size: 65.6 KB compressed, 353.1 KB unpacked
- **CLI Enhancements**: Improved command-line interface capabilities:
  - `--concurrency <n>` flag for parallel processing (defaults to CPU cores)
  - `--quiet` flag to suppress informational logs during bulk operations
  - Schema versioning (`schema_version: "1.0.0"`) in output
  - Standardized telemetry blocks in metadata output
  - JSONL indexing support
- **VAE and Denoise Display**: Added visual display of VAE model and denoise strength in metadata panels
- **Metadata Comparison Diff View**: Enhanced comparison modal with intelligent difference highlighting for iterating through generation variations:
  - **Toggle between Standard and Diff views**: New view mode button in comparison metadata panel
  - **Word-level diff for prompts**: Only changed words are highlighted (e.g., "brick" vs "wooden" or "yellow" vs "red")
  - **Smart field comparison**: Automatically detects differences in models, LoRAs, seeds, CFG, clip skip, steps, sampler, and other generation parameters
  - **Neutral visual design**: Subtle blue highlighting for differences, no intrusive badges
  - **Clip Skip field added**: Now displays clip_skip values in comparison view (previously missing)
  - **Array comparison**: Deep comparison for LoRAs arrays with weights
- **LoRA Weight Display**: ImageModal and ImagePreviewSidebar now display LoRA weights when available (e.g., `style_lora_v1.safetensors (0.8)`), providing better visibility of LoRA strength used in generation
- **Shared LoRA Extraction Helper**: Added `extractLoRAsWithWeights()` utility function in `promptCleaner.ts` to standardize LoRA extraction with weight parsing across all parsers

### Changed

- **Enhanced LoRA Type Support**: Updated `BaseMetadata` interface to support both string and detailed LoRA info (`LoRAInfo`) with `name`, `model_name`, `weight`, `model_weight`, and `clip_weight` fields for comprehensive LoRA metadata handling
- **LoRA Weight Extraction**: All parsers (Automatic1111, Forge, SDNext, Fooocus, EasyDiffusion, DreamStudio, InvokeAI) now extract LoRA weights from `<lora:name:weight>` syntax and return structured `LoRAInfo` objects instead of plain strings
- **InvokeAI LoRA Weight Support**: InvokeAI parser now extracts weights from both prompt tags (`<lora:...>`, `<lyco:...>`) and InvokeAI's native metadata structure `{ model: { name }, weight }`
- **Preserve Original Prompts**: Removed automatic stripping of `<lora:...>` tags from prompts to preserve the user's original prompt text exactly as written. LoRAs are still extracted separately to the dedicated LoRAs field
- **ComfyUI Hybrid Parser Architecture**: Parser now uses a priority-based extraction system: (1) MetaHub chunk (instant, zero dependencies), (2) Graph traversal (fallback for standard ComfyUI exports), (3) Regex extraction (last resort). This eliminates the maintenance burden of updating nodeRegistry for new custom nodes
- **A1111 API Resource Fetching**: A1111 client now fetches and caches model and LoRA lists to power selection in the generation UI
- **Prioritized MetaHub Chunk Detection**: PNG parser now prioritizes MetaHub chunk detection for faster parsing of images saved with MetaHub Save Node
- **Async Parser Support**: Updated ParserModule interface to support asynchronous parsers for better performance

### Improved

- **ComfyUI Parsing Performance**: Images saved with MetaHub Save Node now parse instantly without graph traversal, reducing parsing time from ~50-100ms to <5ms per image (10-20x faster)
- **Future-Proof ComfyUI Support**: Parser works with ANY ComfyUI custom node when using MetaHub Save Node, no nodeRegistry updates required
- **Zero NodeRegistry Maintenance**: MetaHub chunk extraction bypasses the need to reverse-engineer `widget_order` for new custom nodes, solving the long-standing maintenance burden documented in DEVELOPMENT.md

### Technical Improvements

- Created `utils/metadataComparison.ts` with LCS-based word-level diff algorithm for intelligent prompt comparison
- Enhanced metadata display helpers: `formatGenerationTime()`, `formatVRAM()` with GPU percentage calculation
- Improved tag normalization and deduplication before import from MetaHub Save Node
- Fixed timing issues: tags now imported after images are added to store (flushPendingImages)
- Docker build improvements with LICENSE file inclusion and normalized image tags
- Updated CLI documentation with new output contracts and performance usage examples

## [0.10.5] - 2025-12-16

### Major Performance Improvements

- **3-5x Faster Loading**: Batch IPC operations reduce 1000+ individual calls to a single batch in cache loading and file operations
- **40-60% Fewer Re-renders**: Granular Zustand selectors optimize component updates across App.tsx, ComparisonModal.tsx, and ImageGrid.tsx
- **Phase B Optimizations**: Metadata enrichment now ~13ms per file (down from ~30ms) with header-based dimension reading, batch tuning, and optimized buffer reuse
- **Smoother Navigation**: Bounded thumbnail queue with stale request cancellation prevents outdated jobs from overwriting newer loads

### Added

- **Compare Modes: Slider & Hover**: New comparison modes alongside side-by-side: drag a divider to reveal each image or hover to flip between them, selectable via the mode toggle in the comparison header.
- **Mode-Aware Sync Controls**: Sync toggle is now clearly tied to side-by-side mode, with contextual hints per mode.

### Changed

- **Bounded Thumbnail Queue**: Thumbnail loading now uses a max-concurrency queue with cancellation of stale requests, preventing outdated jobs from overwriting newer loads during rapid navigation.
- **Debounced Full-Image Fallbacks**: Grid and table views delay heavy fallback reads by ~180ms when thumbnails aren't ready, reducing bursty I/O when paginating quickly.
- **Phase B Header Dimensions**: Metadata enrichment reads PNG/JPEG dimensions directly from file headers, skipping full image decode for width/height.
- **Phase B Batch Tuning**: Larger enrichment batches, timed dirty-chunk flushing, and parallel cache rewrites cut IPC/disk churn during metadata extraction.
- **Phase B Throughput Gains**: Optimized buffer reuse and looser flush thresholds dropped average Phase B time per file to ~13 ms on test sets

### Performance

- **Batch Path Joins**: Implemented batch IPC handler `join-paths-batch` for path joining operations, reducing 1000+ individual IPC calls to a single batch call in cache loading and file handle operations (3-5x faster).
- **Reduced JSON Operations**: Optimized `fileIndexer.ts` to skip `JSON.stringify` for empty rawMetadata objects, avoiding unnecessary serialization overhead.
- **Component Memoization**: Added `React.memo` to `Sidebar.tsx` and `ImagePreviewSidebar.tsx` components to prevent unnecessary re-renders when props haven't changed.
- **Granular Store Selectors**: Refactored `App.tsx`, `ComparisonModal.tsx`, and `ImageGrid.tsx` to use granular Zustand selectors instead of mass destructuring, reducing unnecessary re-renders by 40-60%.
- **Optimized ImageCard Memoization**: Replaced expensive `JSON.stringify()` tag comparison with efficient `join()` method in `ImageGrid.tsx`, improving grid rendering performance.
- **Memoized ImageTableRow**: Added `React.memo` with custom comparison to `ImageTableRow` component, preventing unnecessary re-renders in table view.
- **Optimized Table Sorting**: Wrapped `applySorting` function in `useCallback` to avoid recreation on every render, improving sorting performance for large datasets.
- **Throttled Drag-to-Select**: Implemented `requestAnimationFrame` throttling for drag-to-select intersection calculations, providing smoother UX without UI blocking.
- **Debounced Filter Inputs**: Added 300ms debounce to advanced filter inputs, reducing filter recalculations by ~70% during user input while maintaining responsive UI.

## [0.10.4] - 2025-12-10

### Added

- **GitHub Action: License Key Generator**: New workflow `Generate license key` that uses the repository secret `IMH_LICENSE_SECRET` to produce customer keys via Actions UI without exposing the secret locally.

### Changed

- **Build Guard for Licenses**: Builds now fail early if `IMH_LICENSE_SECRET` is missing or still the placeholder, preventing broken Pro activations in shipped binaries.

### Fixed

- **ComfyUI Compressed Workflow Parsing**: Fixed ComfyUI prompt parsing from compressed iTXt PNG chunks and added case-insensitive workflow detection for better compatibility.
- **PNG iTXt Decompression**: Ensure deflate chunks are copied into a real `ArrayBuffer` before piping through `DecompressionStream`, avoiding `SharedArrayBuffer`/Blob type errors in builds.
- **Zlib Fallback**: Use dynamic `import('zlib')` in the renderer fallback path to keep eslint happy and avoid `require` in ESM.

### Developer

- **WebCrypto License Validation**: License validation now runs in the renderer using WebCrypto, with Node fallback for CLI/scripts, removing the browser `crypto` externalization error.

## [0.10.3] - 2025-12-09

### Added

- **Opt-in Pro Trial Trigger**: Trial now starts only when the user opts in after attempting a Pro feature, preventing silent trial burn.
- **Pro Badges & Gating**: Added subtle PRO badges to Pro-only actions (including context menu A1111 actions and comparison) with tooltip cues when locked.
- **Persistent Status Indicator**: Header now shows Free / Pro Trial / Pro License / Expired with color cues and click-through to license settings.
- **License Deep-Link**: Header status opens Settings directly to the License section for quicker activation and purchases.

### Changed

- **Trial Reset for 0.10.x Users**: One-time migration resets previously auto-started trials to Free; users can start a fresh 7-day trial.

### Fixed

- **Thumbnail Flashing During Indexing**: Batching cached image inserts and debouncing filter updates to stop rapid re-renders while keeping the grid usable mid-indexing (notably improves Linux/AppImage experience).
- **ComfyUI Multiline Prompts**: Extract prompts when `PrimitiveStringMultiline`/`String (Multiline)` feeds `CLIP Text Encode`, so prompts from those workflows show up instead of “(there is no prompt)”.

## [0.10.2] - 2025-12-08

### Fixed

- **Analytics Blank Screen**: Prevented Analytics dashboard crash when metadata contains non-string model/LoRA/scheduler values by normalizing inputs and hardening string truncation.

### Added

- **Generate Variation from ImageCompare Panel**

## [0.10.1] - 2025-12-07

### Added

- **Offline License Activation**: Added support for offline license activation with manual key entry for users without internet access or firewall restrictions
- **Pro Purchase Links**: Added direct links to purchase Pro licenses in the header and licensing interface for easier access

### Fixed

- **Refresh Performance**: Fixed folder refresh to reuse Phase A catalog data, significantly improving refresh speed by skipping redundant file system scans

## [0.10.0] - 2025-12-04

### Added

- **A1111 Image Generation Integration**: Revolutionary new feature that enables direct image generation from Image MetaHub using Automatic1111 API:
  - "Generate Variation" button in ImageModal and ImagePreviewSidebar
  - Full-featured generation modal with editable prompts, negative prompts, CFG Scale, Steps, and Seed control
  - Support for both fixed and random seed generation
  - Real-time generation status feedback and progress tracking
  - Seamless workflow: browse images → customize parameters → generate variations directly within the app
  - Transforms Image MetaHub from a viewer/organizer into a complete AI image generation workflow tool
  - Real-time progress tracking in footer with polling of A1111's `/sdapi/v1/progress` endpoint every 500ms for live updates
  - Shows total batch progress (e.g., "2/3" for batch generations, "67%" for single images)
  - Green-themed progress indicator distinct from blue enrichment progress
  - Automatically clears 2 seconds after generation completes
  - Progress bar persistent across all app navigation
  - Resizable prompt fields: Generate Variation modal prompt textareas support vertical resizing by dragging the bottom-right corner for better handling of long prompts

- **Tags System**: Comprehensive tagging system for organizing and filtering images:
  - Add custom tags to images with lowercase normalization to prevent duplicates
  - Tag filtering with OR logic (matches ANY selected tag) consistent with model/LoRA filters
  - Tag autocomplete showing top 5 existing tags when typing in ImageModal
  - Tag search input (appears when folder has > 5 tags) to quickly find specific tags
  - Visual tag display on image cards (shows first 2 tags + counter for remaining)
  - Full tag management in ImageModal with add/remove capabilities
  - Bulk tag operations for adding/removing tags from multiple images at once
  - Tag counts showing number of images per tag in current folder
  - Selected tags counter with clear button to reset all tag filters

- **Favorites System**: Mark and filter favorite images with star icons:
  - Star button on image cards (visible on hover, always visible when favorited)
  - "Show Favorites Only" filter toggle in sidebar
  - Favorite count badge showing number of favorites in current folder
  - Yellow star icon with fill state for visual feedback
  - Bulk favorite operations for marking multiple images at once
  - Persistent favorite status across folder reloads

- **Side-by-Side Image Comparison**: Professional comparison tool for analyzing image quality differences:
  - Compare 2 images side-by-side with synchronized zoom and pan controls
  - Three entry points: Footer button (when 2+ images selected), Context menu ("Select for Comparison"), ImageModal ("Add to Compare")
  - Synchronized zoom with toggle control (press `S` to enable/disable sync)
  - Collapsible metadata panels that expand/collapse together for both images
  - Full-screen modal with responsive layout (side-by-side on desktop, stacked on mobile)
  - Keyboard shortcuts: `Escape` to close, `S` to toggle sync, `Space` to swap images
  - Visual indicator shows "Compare #1" badge when first image is selected via context menu
  - Built with `react-zoom-pan-pinch` for smooth zoom/pan gestures including mobile pinch-to-zoom
  - Perfect for comparing upscalers, checkpoints, samplers, or generation parameters

- **Enhanced Image Selection**: Multiple intuitive ways to select images without keyboard modifiers:
  - Clickable checkbox in top-left corner of each image (appears on hover, always visible when selected)
  - Drag-to-select: Click and drag on empty grid area to draw a selection box
  - Selection box shows semi-transparent blue overlay with all intersecting images selected
  - Shift+Drag to add to existing selection instead of replacing it
  - Maintains existing Ctrl+Click and Shift+Click selection methods
  - Visual feedback with blue checkmark icon when images are selected

- **Smart Conditional Rendering**: Tags & Favorites sidebar section only appears when current folder contains tagged or favorited images, keeping UI clean and relevant

- **IndexedDB Persistence**: Upgraded IndexedDB to v2 with new `imageAnnotations` store:
  - Separate storage for user annotations (favorites, tags) independent of metadata
  - Multi-entry index on tags for efficient tag-based queries
  - Index on `isFavorite` for fast favorite filtering
  - Auto-load annotations on app startup
  - Denormalization pattern: annotations stored separately but copied to `IndexedImage` for optimal read performance

- **Multiple Themes & Light Mode**: Comprehensive theming system with multiple color schemes:
  - Light mode for bright environments with optimized contrast and readability
  - Multiple dark themes including the original dark theme and alternative dark variants
  - Theme switcher in settings for easy switching between themes
  - Persistent theme preference stored locally
  - All UI components adapted to support multiple themes seamlessly

### Technical Improvements

- Created `services/imageAnnotationsStorage.ts` following established storage patterns from `folderSelectionStorage.ts`
- Enhanced `useImageStore` with annotations state management and filtering integration
- Implemented `applyAnnotationsToImages()` helper to ensure annotations persist across image state updates
- Added batch operations (`bulkSaveAnnotations`, `bulkToggleFavorite`, `bulkAddTag`, `bulkRemoveTag`) for performance
- Integrated favorites and tags filters into existing `filterAndSort()` pipeline
- Used `React.useMemo` for tag counting optimization in `TagsAndFavorites` component
- Maintained backward compatibility with existing IndexedDB v1 folderSelection store

## [0.9.6-rc] - 2025-11-29

### Fixed

- **Critical Search Crash**: Fixed application crash when searching with multiple folders due to non-string values in models/loras arrays. Added comprehensive type guards in search, filter, and enrichment logic to handle all edge cases robustly.
- **LoRA Categorization (Issue #45)**: Fixed LoRAs appearing incorrectly in the Models dropdown filter. InvokeAI parser now properly excludes LoRA fields during model detection, ensuring clean separation between Models and LoRAs.
- **Image Flickering During Indexing**: Fixed images reloading/flickering when viewing in modal during Phase B metadata enrichment. Implemented `React.memo` with custom prop comparator and memoized callbacks to prevent unnecessary component re-renders when other images are being indexed.
- **Cache Reset Crash**: Fixed blank screen with `ERR_CACHE_READ_FAILURE` after clearing cache. Now performs complete app restart using `app.relaunch()` instead of `window.reload()`, ensuring clean state recovery.
- **Console Warnings**: Fixed excessive PNG debug console messages and maximum update depth warning in `useImageStore`.
- **Thumbnail Performance**: Fixed slow thumbnail loading and misaligned header items during indexing.
- **Pagination Input**: Fixed pagination input field not responding to Enter key press.

### Added

- **Copy Prompt Button**: Added quick copy prompt button to image grid for faster workflow copying.
- **Copy Seed Button**: Added hover-activated copy button to Seed field in ImageModal for quick seed copying.
- **Open Cache Directory**: New option in Settings to open cache directory in system file explorer for manual cache inspection.
- **Analytics Dashboard Redesign**:
  - Vertical bar charts for Models, LoRAs, and Samplers with angled labels for better readability
  - Resolution distribution with side-by-side pie chart and percentage list with color indicators
  - Mobile-responsive design with stacked charts on small screens
- **Filenames in Grid**: New option in display settings to show filenames below thumbnails in grid view.
- **Cache Reset Functionality**: Comprehensive cache and storage reset tool that clears:
  - Electron disk caches (metadata, thumbnails)
  - IndexedDB databases
  - `localStorage` and `sessionStorage`
  - Zustand store state and persistence  
    Now triggers complete app restart for clean recovery.
- **ComfyUI Parser Enhancements**:
  - Added support for SDXL Loader and Unpacker nodes
  - Parser now skips muted nodes in terminal node search
  - Improved LoRA stack widget handling

### Improved

- **Simplified Search**: Removed search field dropdown – search now always queries across all fields (prompt, model, LoRA, seed, settings) by default. Search bar now occupies full sidebar width for better UX.
- **Case-Insensitive Sorting**: All filter dropdowns now sort naturally (alfa → Amarelo → Azul) regardless of case.
- **Phase B Progress Visibility**: Enhanced Phase B progress bar display with throttled updates (1000ms) and 2-second visibility after completion.
- **Indexing Concurrency**: Increased default Phase B concurrency from 4–8 to 8 workers with configurable maximum of 16 (previously 8) for faster metadata enrichment.
- **Fullscreen Handling**: Refactored fullscreen toggle functionality in ImageModal for better Electron integration and streamlined event listeners.

### Changed

- **Dependencies Cleanup**: Removed unused dependencies (`cbor-web`, `react-masonry-css`, `cross-env`, `react-virtualized`) reducing bundle size.

## [0.9.5] - 2025-11-08

### Added

- **Configurable Indexing Concurrency**: Added "Parallel workers" control in Settings to allow users to tune metadata enrichment throughput. Auto-detects optimal default based on CPU cores (up to 8, configurable to 16).
- **Refined Folder Tree**: Implemented tri-state folder checkboxes with inherited selection rules, making it easy to combine root folders with individual subfolders.
- **Persistent Folder Visibility**: Folder inclusion state now survives restarts through IndexedDB-backed storage, ensuring directory preferences stick between sessions.
- **Updated Branding**: Replaced the stock assets with the new `logo1.svg` splash illustration and matching application icon for Windows builds.

### Changed

- **Default Subfolder Scanning**: Recursive scanning is now enabled by default and enforced on first-run to provide a complete library immediately.
- **Simplified Folder Selector**: Removed the initial "Scan Subfolders" toggle—subfolder indexing is always on and folder visibility is now managed directly from the sidebar tree.
- **Unified Version Display**: Updated all visible version strings (header, welcome screen, Electron window title, CLI, and status bar) to `0.9.5`.

### Fixed

- Resolved folder selection inconsistencies that hid images when expanding directories by introducing tri-state hierarchy rules and persistent IndexedDB-backed folder selection state.
- Addressed directory selection regressions where newly expanded subfolders could hide their images until the view was refreshed.

### Performance Improvements

- **Optimized Indexing Phase B**:
  - Propagated file size, type, and birthtime details from Electron's directory listing through the entire indexing pipeline to eliminate per-file IPC calls for stat information during enrichment phase.
  - Increased enrichment batch size from 128 to 256 to reduce cache flushes while maintaining UI responsiveness.
  - Skip unnecessary Easy Diffusion sidecar reads when metadata is already detected from PNG chunks.
  - Muted verbose debug logs (`[PNG DEBUG]`, `[FILE DEBUG]`, `[SwarmUI DEBUG]`) in production builds to reduce console overhead.
  - These optimizations reduce Phase B overhead without affecting processing logic or making phase B optional.

## [0.9.4] - 2025-10-20

### Fixed

- **CRITICAL Linux Bug**: Fixed images not displaying on Linux systems when selecting root + subfolders. The issue was caused by hardcoded Windows path separators (`\`) that didn't match Linux paths (`/`). Now automatically detects and uses the correct path separator for each platform.
- **Auto-marking Aggressive Behavior**: Fixed subfolders being re-marked automatically every time the folder was expanded. Auto-marking now only happens once (first time the folder is loaded).

### Added

- **Select All / Clear Buttons**: Added bulk selection buttons for subfolders, making it easier to manage large directory trees.

### Improved

- **Compact UI**: Reduced vertical padding on status and action toolbars for better space utilization. (Thanks to [Taruvi](https://github.com/Taruvi) for the suggestion)
- **Integrated Status Display**: Moved image count display into the action toolbar to reduce vertical space usage and improve information density.

### Changed

- **Version Display**: Updated version number to 0.9.4 across all UI elements (Header, Window Title, About dialog).

## [0.9.3] - 2025-10-19

### Fixed

- **Critical Bug**: Fixed images not displaying when multiple folders/subfolders were selected. The filtering logic was too restrictive and failed to aggregate images from all selected directories.
- **Sidebar Scroll Issue**: Fixed DirectoryList occupying entire sidebar height when many subfolders were expanded, making filters inaccessible. DirectoryList now shares the sidebar's unified scroll with filters.

### Improved

- **Consistent UI Design**: DirectoryList now follows the same collapsible design pattern as filter sections (Models, LoRAs, Schedulers) with expand/collapse button and item counter.
- **Better Navigation**: Single unified scrollbar for the entire sidebar improves navigation between folders and filters.

## [0.9.2] - 2025-10-19

### Features

- **Redesigned User Interface**: The application has been rebuilt for a more modern, performant, and intuitive experience. The image grid is now faster and more stable, even with tens of thousands of images.
- **Advanced Metadata Filters**: Filter your images with precision. New filters include:
  - **CFG Scale**
  - **Steps**
  - **Image Dimensions** (width and height)
  - **Creation Date**
- **Indexing Control**: Added ability to use application during indexing, pause indexing operations, and cancel indexing processes.
- **Expanded AI Platform Support**: Added metadata parsers for a wide range of new tools:
  - Fooocus
  - SwarmUI
  - Midjourney
  - SD.Next
  - Forge
  - Niji Journey
  - Draw Things
- **Hotkeys and Productivity**: A comprehensive hotkey system has been implemented for power users. Right-click context menus are now available in the image grid, providing quick access to common actions.
- **Subfolder Scanning Control**: You can now toggle whether the application scans through subdirectories, giving you more control over which images are displayed.
- **List View Mode**: Added a new table/list view mode for browsing images, in addition to the standard grid view.
- **"What's New" Changelog**: A changelog modal now appears on the first startup after an update so you can easily see what's new.

### Fixes

- **Improved Performance**: Replaced the image grid rendering engine to fix numerous layout bugs and dramatically improve scrolling performance and stability, especially with large image collections.
- **Filter Persistence**: Fixed an issue where sidebar filters would disappear during a folder refresh.
- **UI Polish**: Corrected various UI issues, including context menus not closing properly.
- **Full Screen**: Fixed full screen mode to properly use the entire screen instead of being limited to the application window.

### Technical Improvements

- Migrated testing framework to Vitest for more robust unit testing.
- Implemented ESLint for improved code quality and consistency.
- Significantly enhanced the ComfyUI parser for more reliable and comprehensive metadata extraction.
- Refactored the parser architecture to be more modular and easily extensible.

## [0.9.1] - 2025-10-08

### Added

- **Right Sidebar Image Preview**: New collapsible sidebar that displays image preview and metadata when hovering over thumbnails in the grid
- **Enhanced Cache Management**: Added "Clear All Cache" button in Settings modal with confirmation dialog and automatic state reset
- **Improved ComfyUI Support**: Enhanced grouped workflow parsing with proper widget value extraction and custom node extractors

### Fixed

- **ComfyUI NaN Parsing**: Fixed "Unexpected token 'N', ...\"changed\": NaN..." JSON parsing errors for ComfyUI workflows with invalid numeric values
- **Cache Clearing**: Fixed cache clearing functionality to properly reset application state and reload the page
- **Grouped Workflows**: Fixed parsing of ComfyUI grouped workflow nodes (e.g., "workflow>Load Model - Flux") by using prompt.inputs data directly
- **Stack Overflow Fix**: Prevented infinite recursion in ImageModal when directory path is undefined
- **CLI Directory Loading**: Fixed command-line directory loading to properly initialize Directory objects

### Changed

- **Version Numbering**: Reset version to 0.9.x series, indicating pre-1.0 beta status

### Technical Improvements

- Enhanced ComfyUI traversal engine with better link following and custom extractors for complex nodes (ttN concat, CFGGuider)
- Improved error handling and validation in ImageModal to prevent crashes
- Better state management and cleanup for orphaned image references

## [1.9.0] - 2025-10-03

### Added

- Multiple Directory Support: Add and manage multiple image directories simultaneously
- New Settings Modal: Configure cache location and automatic update preferences
- Resizable Image Grid: Adjustable thumbnail sizes for better display on high-resolution screens
- Command-Line Directory Support: Specify startup directory via command-line arguments
- Exposed Development Server: Access dev server from local network devices

### Fixed

- Cross-platform path construction issues resolved
- Improved file operations reliability
- Fixed cached image loading problems

## [1.8.1] - 2025-09-30

### Added

- **Subfolder Scanning Control**: Added configurable subfolder scanning with checkbox in folder selector and toggle in header, allowing users to choose whether to scan subdirectories or limit to selected folder only

## [1.8.0] - 2025-09-30

### Major Architectural Changes

- **Complete Application Refactoring**: Migrated from monolithic App.tsx to modular architecture with Zustand state management, custom hooks, and component modularization for improved maintainability and LLM-friendliness
- **Parser Modularization**: Split monolithic fileIndexer.ts into modular parsers (InvokeAI, A1111, ComfyUI) with factory pattern for automatic format detection
- **State Management Migration**: All component state migrated to centralized Zustand store (useImageStore.ts) for better predictability and debugging

### New Features

- **Automatic1111 Support**: Full PNG and JPEG metadata parsing with model, LoRA, and generation parameter extraction
- **ComfyUI Support (Partial)**: Workflow detection and basic metadata parsing for ComfyUI-generated images
- **JPEG File Support**: Added support for .jpg/.jpeg files with EXIF metadata extraction using exifr library
- **Advanced Filters**: Range filters for Steps, CFG Scale, Dimensions, and Date with real-time UI updates
- **Right-Click Context Menu**: Copy Prompt, Copy Negative Prompt, Copy Seed, Copy Model options in ImageModal
- **Copy to Clipboard**: Copy actual image files to clipboard for use in other applications
- **File Operations**: "Show in Folder" and "Export Image" functionality with proper cross-platform path handling
- **Multi-Format Support**: Unified filtering system working seamlessly across InvokeAI, A1111, and ComfyUI formats

### Performance Improvements

- **🚀 Record Performance**: Successfully indexed 18,000 images in 3.5 minutes (~85 images/second)
- **Async Pool Concurrency**: 10 simultaneous file operations with memory safety controls
- **Throttled Progress Updates**: UI updates at 5Hz (200ms intervals) to prevent interface freezing
- **Optimized File Processing**: Eliminated duplicate file processing and improved batch reading
- **Memory Management**: File handles instead of blob storage for better memory efficiency

### Technical Improvements

- **Enhanced Metadata Parsing**: Intelligent detection prioritizing ComfyUI workflow > InvokeAI metadata > A1111 parameters
- **Cross-Platform Compatibility**: Improved Electron/browser environment detection and path handling
- **Date Sorting Accuracy**: Uses file creation date (birthtime) instead of modification date for AI-generated images
- **Error Handling**: Comprehensive error handling for malformed metadata and file system operations
- **Console Optimization**: Cleaned up excessive logging for better performance and debugging experience

### Fixed

- **Cache Collision Bug**: Fixed cache system incorrectly treating folders with same names as identical entries, causing unnecessary re-indexing when switching between different folders with similar names
- **Refresh Re-indexing Bug**: Fixed refresh functionality re-indexing entire folders instead of only changed files due to timestamp inconsistency between initial indexing (creation time) and refresh (modification time)
- **Show in Folder Button**: Fixed "Show in Folder" button in image modal interface that was failing due to incorrect async handling and parameter passing
- **Advanced Filters Bug**: Fixed disconnected state between App.tsx and useImageStore preventing filter application
- **Filter Data Extraction**: Corrected sidebar reading from raw metadata instead of normalized IndexedImage properties
- **Range Filter Logic**: Fixed images with undefined steps/cfg being incorrectly included in range filters
- **Export Functionality**: Fixed images being exported to source folder instead of selected destination
- **Image Duplication**: Resolved critical bug causing double processing of files (36k instead of 18k images)
- **Syntax Errors**: Fixed critical syntax errors in electron.mjs preventing app startup
- **Format Detection**: Fixed ComfyUI images with A1111 parameters being incorrectly detected as A1111 format
- **Model Filter Issues**: Enhanced InvokeAI model extraction to work across multiple field names and formats

### Dependencies Updated

- **Tailwind CSS v4**: Updated PostCSS configuration and styling system
- **Zustand v5**: Migrated to latest version with improved TypeScript support
- **exifr Library**: Added for professional JPEG EXIF metadata extraction

## [1.7.6] - 2025-09-28

### Fixed

- **Critical Performance Issue**: Eliminated console logging spam that was generating 40,000+ messages and severely impacting UI responsiveness
- **Image Duplication Bug**: Fixed critical bug where processDirectory was calling getFileHandlesRecursive redundantly, causing 36,884 images to be processed instead of the actual 18,452 files
- **Syntax Errors**: Resolved critical syntax errors in electron.mjs that were preventing the application from starting
- **File Processing**: Corrected image counting logic to prevent double-processing of files

### Technical Improvements

- **Automated Release Workflow**: Added complete automated release system with multi-platform builds (Windows, macOS, Linux)
- **GitHub Actions**: Enhanced CI/CD pipeline for automatic installer generation and release publishing
- **Error Handling**: Improved error handling in file operations and metadata extraction
- **Performance Optimization**: Reduced memory usage and improved startup time

## [1.7.5] - 2025-09-28

### Added

- **Automatic1111 Integration**: Parse PNG metadata from Automatic1111's "parameters" chunk with model, LoRA, and generation parameter extraction
- **Universal Metadata Parser**: Intelligent detection and parsing of different metadata formats based on PNG chunk keywords
- **Enhanced Model Filtering**: Improved model extraction and filtering that works across all supported AI image generation tools
- **Structured Metadata Display**: Redesigned ImageModal with organized fields for Models, LoRAs, Scheduler, Prompt, CFG Scale, Steps, Seed, and Dimensions
- **Export Functionality**: Added TXT and JSON export options for metadata with proper formatting
- **Context Menu**: Right-click image context menu for copy operations and file actions
- **Navigation Controls**: Keyboard shortcuts and UI controls for image navigation (arrow keys, fullscreen mode)
- **Improved File Operations**: Fixed "Show in Folder" functionality to use correct file paths instead of UUIDs

### Technical Improvements

- **Type-Safe Metadata Handling**: New TypeScript interfaces for Automatic1111Metadata and ComfyUIMetadata with proper type guards
- **Dynamic Metadata Extraction**: Re-extraction of models, LoRAs, and schedulers during cache reconstruction for data consistency
- **Backward Compatibility**: Maintained full compatibility with existing InvokeAI metadata and caching system
- **Cross-Format Filtering**: Unified filtering system that works seamlessly with images from different generation tools
- **Workflow Automation**: Improved GitHub Actions workflows with separate jobs for Windows, macOS, and Linux builds
- **Build System Optimization**: Cleaned up duplicate workflow configurations and ensured proper artifact generation

### Fixed

- **Model Filter Issues**: Resolved problem where InvokeAI model filters weren't working due to cache reconstruction using stale metadata
- **Cache Data Consistency**: Fixed cache loading to dynamically re-extract metadata fields instead of using potentially outdated cached values
- **File Path Handling**: Fixed "Show in Folder" and "Copy File Path" to use actual filenames instead of internal UUIDs
- **TypeScript Errors**: Added missing ImageModalProps interface definition
- **Workflow Conflicts**: Removed duplicate macOS and Linux build jobs from main workflow to prevent conflicts
- **UI Regression**: Restored enhanced ImageModal design with structured metadata fields and export functionality

## [1.7.4] - 2025-09-24

## [1.7.4] - 2025-09-24

### Fixed

- **Critical macOS Electron Bug**: Fixed "zero images found" issue on macOS by implementing robust Electron detection and cross-platform path joining
- **IPC Handler Bug**: Fixed critical bug where `listDirectoryFiles` handler wasn't returning success object, causing "Cannot read properties of undefined" errors
- **Excessive Console Logging**: Reduced thousands of repetitive "reading file" messages to essential diagnostic logs only
- **Cross-Platform Path Handling**: Fixed Windows-style path joining (`\`) that broke file access on macOS and Linux

### Added

- **macOS Auto-Updater Configuration**: Added proper entitlements, hardened runtime, and platform-specific error handling for macOS auto-updates
- **Robust Error Handling**: Enhanced validation in frontend to prevent crashes when IPC calls fail
- **Cross-Platform Build Verification**: Comprehensive testing and validation of build configuration for Windows, macOS, and Linux

### Technical Improvements

- **Electron Detection**: More robust detection using multiple checks (`window.electronAPI` + method existence)
- **Path Joining**: Cross-platform compatible path construction using `/` separator
- **Build System**: Verified and corrected electron-builder configuration for all 3 platforms
- **Code Quality**: Improved error handling and validation throughout the application

### Platforms

- **Windows**: NSIS installer with desktop/start menu shortcuts
- **macOS**: DMG packages for Intel and Apple Silicon with proper entitlements
- **Linux**: AppImage for portable distribution

## [1.7.3] - 2025-09-23

### Added

- **Click-to-Edit Pagination**: Click any page number to jump directly to that page for instant navigation
- **Smart Cache Cleanup**: Automatic removal of stale cache entries without full reindexing for faster refresh operations
- **Enhanced Refresh Folder**: Improved incremental indexing that detects new images reliably without performance degradation

### UI Improvements

- **Modern Pagination UI**: Redesigned pagination controls with better error feedback, accessibility, and user experience
- **Complete README Overhaul**: Restructured documentation to emphasize offline-first desktop application with clearer feature organization
- **Streamlined Installation**: Simplified installation instructions focusing on desktop app usage

### Technical Improvements

- **Intelligent Cache Management**: Smart cleanup system that preserves valid cache while removing stale entries for deleted files
- **Consistent PNG Filtering**: Standardized filtering logic across all file detection operations to prevent refresh issues
- **Enhanced User Experience**: Improved navigation and feedback throughout the application

### Fixed

- **Refresh Folder Reliability**: Fixed inconsistent behavior where new images weren't appearing after folder refresh
- **Cache Stale Entry Handling**: Resolved issues with cache containing references to deleted files causing performance problems

## [1.7.2] - 2025-09-23

### Fixed

- **Refresh Folder Bug**: Fixed critical issue where clicking "Refresh Folder" would return 0 results on first click due to stale cache data
- **Cache Validation**: Improved cache validation logic to detect when cached data doesn't match current folder contents
- **Cache Fallback**: Added automatic fallback to full reindexing when cache reconstruction fails but PNG files exist

### Technical Improvements

- Enhanced cache management to prevent showing empty results when folder contents change
- Improved error handling for cache reconstruction failures
- Better user feedback during folder refresh operations
- Optimized refresh logic to use incremental updates when possible instead of full reindexing

## [1.7.1] - 2025-09-20

### Added

- **Fullscreen Viewing**: Added fullscreen functionality to ImageModal with dedicated button, ESC key support, and hover controls
- **Refresh Folder**: Added incremental indexing capability with "Update" button for processing only new images without re-indexing entire collections
- **Enhanced Image Viewing**: Improved image viewing experience with fullscreen mode and clean UI controls

### Technical

- Implemented fullscreen state management in ImageModal component
- Added keyboard event handling for ESC key to exit fullscreen
- Enhanced UI with hover-based controls for better user experience
- Added handleUpdateIndexing function for incremental image processing
- Maintained responsive layout and sidebar visibility in fullscreen mode
- Preserved existing filters and pagination state during incremental updates

## [1.7.0] - 2025-09-20

### Fixed

- **Performance Issue**: Fixed infinite console logging loop that was generating thousands of log entries during file discovery
- **Electron Detection**: Corrected Electron environment detection in `getAllFileHandles` function to properly use Electron APIs instead of browser APIs
- **Caching System**: Added caching mechanism to prevent repeated file discovery calls and improve performance

### Technical

- Enhanced file discovery performance with useRef-based caching
- Reduced excessive console logging in file reading operations
- Improved Electron API detection and usage patterns
- Maintained backward compatibility with browser File System Access API

## [1.6.1] - 2025-09-19

### Added

- **Privacy-First Auto-Updates**: Enhanced auto-updater with user choice controls and manual update checks
- **User Control**: Better update notifications with skip options and user preferences

### Fixed

- **Electron Compatibility**: Fixed "UnknownError: Internal error" when selecting directories in Electron app
- **Cross-Platform File Access**: Implemented proper file system handling for both browser and desktop environments
- **IPC Communication**: Added missing preload.js functions for directory listing and file reading

### Technical

- Enhanced Electron environment detection in `getAllFileHandles` function
- Added `listDirectoryFiles` and `readFile` IPC handlers
- Improved error handling for file system operations
- Maintained backward compatibility with browser File System Access API

## [1.6.0] - 2025-09-19

### Added

- **Enhanced Auto-Updater**: Manual update check functionality with user prompts
- **Show in Folder**: Added ability to show selected images in system file explorer
- **File Explorer Integration**: Cross-platform file explorer opening functionality

### Technical

- Integrated `showItemInFolder` functionality in Electron
- Enhanced UI integration for file operations
- Improved user experience for file management

## [1.5.3] - 2025-09-18

### Added

- **Advanced Filtering**: Steps range slider for precise filtering by inference steps
- **Range Filtering**: CFG Scale and Steps range filtering components
- **Enhanced Filtering UI**: Improved filtering interface with range controls

### Fixed

- **Documentation**: Clarified privacy policies and removed duplicate content in README
- **Board Filtering**: Removed unreliable board filtering due to inconsistent metadata

### Technical

- Implemented `StepsRangeSlider` component for advanced filtering
- Enhanced filtering system with range-based controls
- Improved documentation clarity and organization

## [1.5.2] - 2025-09-17

### Added

- **Board Filtering**: Added filtering by board/workspace information
- **Navigation Controls**: Enhanced image navigation and browsing controls

### Fixed

- **Board Metadata**: Removed board filtering due to unreliable metadata availability
- **Package Dependencies**: Updated and cleaned up package dependencies

### Technical

- Enhanced image browsing functionality
- Improved metadata handling for board information
- Updated dependency management

## [1.5.1] - 2025-09-17

### Added

- **File System Access API**: Enhanced browser compatibility with File System Access API
- **Electron Integration**: Improved Electron app integration and scripts
- **Scheduler Filtering**: Added scheduler type filtering (DPMSolverMultistepScheduler, etc.)
- **Metadata Export**: TXT and JSON export functionality for image metadata

### Fixed

- **Selection Behavior**: Fixed image selection and interaction behavior
- **Documentation**: Updated documentation for new features

### Technical

- Enhanced Window interface for File System Access API support
- Updated package.json with new Electron scripts
- Improved metadata extraction and filtering systems
- Enhanced caching mechanisms and LoRA extraction

## [1.5.0] - 2025-09-17

### Added

- **Multi-Selection**: Added Ctrl+click support for selecting multiple images similar to Windows Explorer
- **Bulk Operations**: Added ability to delete multiple selected images at once from the main grid
- **Selection Toolbar**: Added selection counter and bulk action toolbar when images are selected
- **Visual Feedback**: Selected images now show blue ring and checkmark overlay

### UI Improvements

- **Simplified Modal Controls**: Redesigned image modal with cleaner interface
- **Inline File Actions**: Rename and delete buttons now appear as small icons next to filename
- **Export Dropdown**: Combined TXT and JSON export into a single dropdown menu
- **Better Visual Hierarchy**: Improved spacing and visual organization of modal elements
- **Keyboard Navigation**: Enhanced keyboard shortcuts and dropdown interactions

### User Experience

- **Windows-like Selection**: Familiar multi-selection behavior matching Windows file explorer
- **Quick Actions**: Faster access to common file operations with simplified UI
- **Bulk Management**: Efficient handling of multiple images for organization workflows
- **Cleaner Interface**: Reduced visual clutter while maintaining all functionality

## [1.4.0] - 2025-09-17

### Added

- **File Management**: Added rename and delete functionality for image files (Electron app only)
- **Rename Files**: Click rename button in image modal to change filename with validation
- **Delete Files**: Delete images with confirmation dialog, files are moved to system trash/recycle bin
- **File Operations**: Added secure IPC communication between renderer and main process for file operations

### UI Improvements

- Added rename and delete buttons in image detail modal with clear icons and colors
- Rename dialog with inline text input and validation feedback
- Confirmation dialogs for destructive operations
- Disabled state management during operations to prevent conflicts

### Technical

- Created fileOperations service for handling file management
- Enhanced Electron IPC handlers with proper file path resolution
- Added proper error handling and user feedback for file operations
- File operations are desktop-only for security reasons

## [1.3.0] - 2025-09-17

### Added

- **Metadata Export**: Added export buttons in image modal to save metadata as TXT or JSON files
- **TXT Export**: Readable text format with organized sections for models, LoRAs, scheduler, and complete metadata
- **JSON Export**: Structured JSON format with export info, extracted data, and raw metadata

### UI Improvements

- Added export buttons with distinctive icons and colors in image detail modal
- Enhanced modal layout to accommodate new export functionality

## [1.2.0] - 2025-09-17

### Added

- **Scheduler Filtering**: Added new filter option to search images by scheduler type (DPMSolverMultistepScheduler, EulerDiscreteScheduler, etc.)

### UI Improvements

- Added scheduler dropdown filter alongside model and LoRA filters
- Enhanced filter extraction system to parse scheduler metadata from images
- Improved filter layout and accessibility

## [1.1.0] - 2025-09-17

### Added

- **Intelligent Cache System**: Implemented proper incremental cache updates
- **Enhanced LoRA Extraction**: Robust parsing of complex LoRA object structures
- **Performance Optimization**: Subsequent directory loads now take ~10 seconds instead of 3-4 minutes

### Fixed

- **Cache Invalidation Bug**: Cache was being cleared on every directory selection
- **LoRA Filter Broken**: LoRAs were appearing as `[object Object]` instead of readable names
- **Unnecessary Reindexing**: Application now properly detects and processes only new images

### Changed

- **Cache Logic**: Restructured cache validation and update flow
- **Metadata Parsing**: Improved extraction of nested object properties in LoRA metadata
- **Error Handling**: Better validation of extracted metadata values

### Technical Improvements

- Incremental cache updates instead of full reindexing
- Enhanced object property traversal for complex metadata structures
- Optimized file handle management for large collections
- Improved memory efficiency during indexing

### Performance

- **Initial Load**: 3-4 minutes (unchanged)
- **Subsequent Loads**: ~10 seconds (previously 3-4 minutes)
- **New Image Detection**: Only processes new/changed files
- **Memory Usage**: Reduced memory footprint for large collections (17k+ images)

## [1.0.0] - 2025-09-17

### Added

- Initial release
- Local directory browsing with File System Access API
- PNG metadata extraction (InvokeAI format)
- Full-text search across image metadata
- Model and LoRA filtering
- Thumbnail support (WebP thumbnails)
- Responsive grid layout with pagination
- Image modal with detailed metadata view
- Basic caching system with IndexedDB
- Intermediate image filtering

### Features

- React 18 + TypeScript frontend
- Vite build system
- Browser-based file system access
- Client-side metadata parsing
- Responsive design for desktop
