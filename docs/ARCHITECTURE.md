# Architecture Documentation

## Project Overview

**SilkStack Image Browser** is a React + Electron desktop application for browsing large collections of AI generated images. The app focuses on fast indexing, rich metadata filters, and fully local processing so that libraries remain private.

### Current Version

- **Version:** 2.7.0
- **Frontend:** React 18 + TypeScript with Vanilla CSS
- **Desktop Shell:** Electron 38 with auto-update hooks and CLI entry point
- **State Management:** Zustand stores for both image data and application settings
- **Build Tooling:** Vite 8 for development and bundling (Unified Rolldown bundler), Vitest 4 for unit tests, ESLint 9 for linting

### Release Highlights (v0.13.0)

- **Video & GIF Support**: Full indexing and playback support for MP4, WEBM, and GIF files.
- **Image Stacking Navigation**: Drill-down navigation for prompt-based stacks with maintaining context.
- **Subfolder Management**: Ability to exclude specific subfolders and partial folder refresh.
- **Shadow Metadata**: Non-destructive metadata editing with "View Original" and "Revert" capabilities.
- **Indexing Performance**: Switch to synchronous I/O for header reads, reducing disk contention and improving speed by ~98%.
- **Random Sort**: New sorting option with reshuffle capability.

## Runtime Architecture

### UI Layer

- **App Shell (`App.tsx`)** orchestrates data loading, sidebar layout, and modal visibility. It wires store selectors into presentation components and passes directory visibility callbacks into `DirectoryList`.
- **Sidebar (`components/Sidebar.tsx`)** hosts the directory tree, metadata filters, and provides a scroll container shared across both areas.
- **Directory Tree (`components/DirectoryList.tsx`)** renders folders with tri-state checkboxes. Each node lazily requests subfolders through the Electron preload bridge and applies inherited selection state to descendants.
- **Folder Selector (`components/FolderSelector.tsx`)** is shown before any directory is loaded. It enables recursive scanning on mount and introduces the refreshed logo artwork during onboarding.
- **Status surfaces** such as `components/Header.tsx` and `components/StatusBar.tsx` expose the unified `v3.6.0` version information for quick sanity checks.
- **Performance Patterns (v0.10.5)**: Critical components like `ImageCard` and `ImageTableRow` use `React.memo` with custom comparison functions to prevent unnecessary re-renders. Expensive operations like drag-to-select use `requestAnimationFrame` throttling, and filter inputs are debounced (300ms) to reduce computational overhead.
- **Shadow Metadata Editor (v0.13.0)**: The `ImageModal` now supports a "Shadow Metadata" mode, allowing users to edit metadata without modifying the actual file. It uses a `shadowMetadata` property on the image object to store overrides, with UI controls to view original vs. edited values and revert changes.

### State Management

- **Image Store (`store/useImageStore.ts`)** keeps the indexed image catalog, filter options, and folder visibility map. A `Map<string, 'checked' | 'unchecked'>` tracks which directories contribute images. Helper utilities normalize paths so the selection logic works across Windows and POSIX separators.
- **Performance Optimizations (v0.10.5)**: Components use granular Zustand selectors (e.g., `useImageStore(state => state.filteredImages)`) instead of mass destructuring to minimize unnecessary re-renders. This pattern reduces re-render cascades by 40-60% when unrelated store state changes.
- **Selection Rules:** `setFolderSelectionState` applies tri-state behaviour. When a folder is unchecked with `applyToDescendants`, the action propagates to every descendant path. Conversely, `clearDescendantOverrides` marks a branch as fully included. `getFolderSelectionState` falls back to treating root folders as included when no explicit preference exists.
- **Persistence:** `initializeFolderSelection` loads stored visibility preferences, while every mutation schedules `saveFolderSelection` so that IndexedDB remains in sync across restarts.
- **Settings Store (`store/useSettingsStore.ts`)** keeps secondary preferences such as image size, view mode, cache location, and auto update toggles.

### Persistence & Local Storage

- **Folder Selection Storage (`services/folderSelectionStorage.ts`)** wraps IndexedDB access with graceful fallbacks. If IndexedDB is unavailable or corrupted the module disables persistence and relies on in-memory storage to avoid blocking the UI.
- **Schema & Migrations** — all stores live in one database (`image-metahub-preferences`, currently v8) opened through `services/indexedDb.ts`. Migration instructions and version history: [`DATABASE-MIGRATION.md`](DATABASE-MIGRATION.md).
- **Legacy identifiers are deliberate.** The IndexedDB database name (`image-metahub-preferences`), the `image-metahub-*` localStorage keys, the internal drag MIME type and the `IMH_*` environment variables still carry the project's historical name. They are compatibility contracts — renaming them would orphan existing tags, folders, settings, caches and release builds — so they are intentionally not migrated. New stores and features use the `silkstack-*` prefix (for example `silkstack-albums`).
- **Cache Manager (`services/cacheManager.ts`)** writes indexed metadata and thumbnails to disk for Electron builds. Cache keys incorporate the directory path plus the recursive/flat flag to prevent stale cross-contamination when folder depth preferences change.
- **Local Storage** is used for lightweight preferences (e.g., last known `scanSubfolders` value) to bootstrap Zustand state before IndexedDB hydration finishes.

### Directory Visibility Flow

1. **Onboarding** – `FolderSelector` forces `scanSubfolders` to `true`, ensuring the first indexing pass includes every nested folder.
2. **Initialization** – `initializeFolderSelection` hydrates the folder-selection map before images are filtered so that visibility settings apply immediately when directories load.
3. **Interaction** – `DirectoryList` renders each root directory and its lazily loaded descendants. The `FolderCheckbox` component computes the partial state by inspecting descendant selections and sets the HTML `indeterminate` flag for tri-state visuals.
4. **Persistence** – Calling `setFolderSelectionState` updates the in-memory map, re-filters images, and saves the map through `saveFolderSelection`.

### File Indexing Pipeline

- **Discovery (`services/fileIndexer.ts`)** walks directories either recursively or flat based on the `scanSubfolders` flag. It extracts metadata through parser modules that understand InvokeAI, Automatic1111, ComfyUI, DreamStudio, Fooocus, SD.Next, SwarmUI, Midjourney, Draw Things, and more. It now supports video files (MP4, WEBM) and animations (GIF), extracting duration and dimensions where applicable.
- **Caching (`services/cacheManager.ts`)** persists intermediate results so subsequent launches only process new or changed files.
- **Enrichment (`hooks/useImageLoader.ts`)** coordinates indexing jobs, respects user-controlled concurrency, and updates progress indicators exposed through `useImageStore`.

### Smart Library & Clustering

- **Clustering Engine (`services/clusteringEngine.ts`)** computes similarity-based stacks using Jaccard/Levenshtein hybrid scoring with prompt normalization in `utils/similarityMetrics.ts`.
- **Clustering Worker (`services/workers/clusteringWorker.ts`)** runs clustering off the main thread and streams progress updates for large datasets.
- **Cluster Cache (`services/clusterCacheManager.ts`)** persists stack results with atomic writes and Electron `userData` fallbacks for crash-safe storage.

### Albums (premium)

- **Own database (`silkstack-albums`, v1)** — deliberately NOT a store in `image-metahub-preferences`: the open-source DB migration is a version-locked contract, and a premium feature must not force it to change. Albums are also immune to app-side cache resets, which is what lets a collection survive a re-index or a temporarily disconnected folder.
- **Membership is a reference, not a copy** — `albumItems` rows hold `imageId` plus a small snapshot (`imageName`, `directoryId`). The files are never moved, copied or deleted. Missing images render as *unavailable* rather than being pruned, so a detached drive or a folder removed and re-added does not silently destroy a curated collection.
- **Relocation-aware** — `relocateImages` calls the module's `rekeyAlbumItems` (fire-and-forget dynamic import) so in-app moves/renames carry membership and the stored name snapshot to the new path-derived id. Counts and the cover are recomputed in the same write; a move onto an id the album already contained merges instead of double-counting.
- **UI in the module** — `ai-intelligence/src/components/AlbumsView.tsx` owns the tab surface, album CRUD, the in-album photo picker and local multi-select; `ai-intelligence/src/components/ImageAlbumsSection.tsx` owns the viewer's **Tags & Albums** half (membership list + add/remove menu). The open tree supplies only the full (unfiltered) library list, thumbnail generation, the viewer's navigation list (so prev/next stay inside the album) and the shared context menu (`src/components/AlbumsViewWrapper.tsx`, `AddToAlbumDialogWrapper.tsx`, `ImageAlbumsSectionWrapper.tsx`). The **Albums** tab, the library's **Add to Album** action and the viewer section are gated on the premium license (`useAiFeaturesEnabled`), not the master AI-model toggle — no model is loaded.
- **Disconnected drives** — the wrapper passes `directories.filter(d => d.isConnected === false)` as `unavailableDirectoryIds`. The picker excludes those images entirely, and album entries from them render no thumbnail and cannot be opened; the membership rows are kept, so reconnecting the drive restores the photos in place. This mirrors the library's folder-visibility rule without applying the sidebar's selection/exclusion filters (albums are library-wide collections).
- **Storage API** — `ai-intelligence/src/albums/albumsStorage.ts`: album CRUD (`listAlbums`, `createAlbum`, `updateAlbum`, `deleteAlbum`, `setAlbumCover`), membership (`listAlbumItems`, `listAlbumsForImage`, `addImagesToAlbum`, `removeImagesFromAlbum`) and the relocation re-key (`rekeyAlbumItems`). All writes recount membership inside the transaction; album overview counts are denormalised on the album record.
- **Stacking** — the album grid is the Library's own `ImageGrid` with `disableStacking` removed, so `useStackingEnabled()` (the global setting) decides whether photos collapse into stack cards. Clicking a stack card sets the global `libraryStackContext`; the wrapper renders `SimilarityStackExpandedView` with the stack members intersected with the album's current ordered grid images, so the drill-down never leaves the album. Back clears the context and re-enables stacking (the same contract as the Library drill-down).

### Lenses (premium)

- **Own database (`silkstack-lenses`, v1)** — Lenses are derived concept collections and must never disturb manually curated Albums. The DB owns `lenses` (name, concept, strength, revision, persisted query-space concept vector, match state) and `lensItems` (membership + match score + name snapshot). There is no shared store, version bump or write path with `silkstack-albums`.
- **Matching is part of the semantic index pipeline** — `runSemanticIndexNow` calls the module after each `indexImages(chunk)` (vectors are already persisted) to re-evaluate **only that chunk** against every ready Lens: a match is upserted, a non-match deleted. Lens creation, concept/strength edits and the manual **Recompute** action run a full match over the persisted index. Cache-served chunks match without loading the model because both the chunk vectors and the Lens concept vectors are already stored.
- **Search parity** — the matcher scores with the SAME exported helpers the semantic engine uses (`prepareQueryText`, `scoreSemanticVector`, `resolveSemanticThreshold`, `semanticDocTokens`), so a Lens's members are exactly what a semantic search for its concept would return at the same threshold. Concept vectors are embedded in query space through the app's ONE coordinator (`embedQueryTexts` — same expansion/Qwen3 instruction/budget cap), not a second worker.
- **Strength** — Precise +0.05, Balanced 0, Broad −0.05, applied AFTER the model/cross-lingual base threshold and clamped to `[0.30, 0.95]`.
- **Presence marker** — `silkstack-lenses-exist` in localStorage lets the indexing/relocation paths skip the premium module entirely until a Lens exists. `listLenses()` sets it when rows are found, so a cleared marker self-heals.
- **Revision guard** — concept/strength edits bump `revision`; every full/per-chunk write carries the revision it started with and is discarded if the Lens changed, so an in-flight match cannot overwrite a newer edit.
- **Removal is a per-Lens exclusion** — removing a photo writes a `lensExclusions` row and deletes its `lensItems` row. Every membership write (full replace AND per-chunk apply) re-reads exclusions INSIDE its transaction, so neither an in-flight match nor a later re-index/Recompute/concept edit can re-add it. Restoring deletes the exclusion and immediately re-evaluates those image ids against the stored concept vector (model-free). Exclusions re-key with moves/renames and are deleted with the image or the Lens. There is no manual ADD API.
- **UI** — `ai-intelligence/src/components/LensesView.tsx` + `src/components/LensesViewWrapper.tsx`; tab id `lenses`; the app's ephemeral `openLensId` drives the top bar's Relevance option; `viewZoomLevels.lenses` is its own zoom bucket. Stacking follows the same global setting as the Library: the hosted `ImageGrid` gets no `disableStacking`, and a stack card opens the global drill-down narrowed to the Lens's current grid images. Albums and Lenses share only display-only primitives (`AlbumThumb`, `AlbumModal`, mosaic layout), never storage.

### Popped-out collection windows (Albums / Lenses)

- **IPC triad** — `open-collection-window`, `collection-window-ready` / `-update` / `-close` / `-action`, and `get-open-collection-windows` live in `electron/main.mjs`, mirrored in `electron/preload.js` and `ElectronAPI` in `src/types.ts`. `CollectionWindow` is routed by `?collectionWindow=true` in `src/index.tsx`. Each window parks its latest payload and identity (`kind`, `collectionId`) in main, so a reloading window gets the current snapshot and updates can never target the wrong collection. Window bounds persist under `collectionWindowState` (separate from the stack window's). Both the detail header button and Ctrl/Cmd+click on an overview card call the host's `onOpenInNewWindow({ id, name, imageIds })`; the card path reads membership with `listAlbumItems` / `listLensItems` without entering the detail view, and falls through to a normal open when the host passes no handler (browser builds).
- **Payload** — `services/collectionWindowService.ts` builds `{ kind, collectionId, name, imageList, directoryPaths }` from the collection's member ids resolved against the library store, sorted newest-first. Images are serialized with `serializeStackImages` (handles/thumbnails stripped, absolute path carried as `handlePath`).
- **Child shell** — `components/CollectionWindow.tsx` reconstructs the images into a fetch-capable handle (so `ImageGrid`'s thumbnail manager works) and populates **this window's own image store** with the snapshot, `directories` derived from `directoryPaths`, empty filters and `selectedFolders`. That makes the real `ImageGrid` work unchanged: justified layout, stacking (global `libraryStackContext` drill-down with Back labelled Album/Lens), drag-select, keyboard navigation, drag-out, and the shared context menu. The context menu's file actions (copy image/prompt/seed/model/path/raw metadata, show in folder, open in native viewer) run from the payload paths.
- **File functions** — delete moves files to trash in the child via `FileOperations.deleteFile` and forwards `{ type: 'delete', imageIds }`; favourites flip the local snapshot and forward `toggleFavorite` / `toggleFavorites`. The main window's `applyChildWindowAction` performs the store writes (`toggleFavorite`, `removeImages`, selection/cache cleanup). `removeImagesFromAlbum` / `removeImagesFromLens` are called directly against the shared collection databases (Lens removals record exclusions). `ImageGrid` accepts an optional `onToggleFavorite` override so the child's store star does not run the library-only `toggleFavorite` action.
- **Live sync** — `hooks/useCollectionWindowSync.ts` tracks open collection windows, subscribes to `subscribeAlbums` / `subscribeLenses`, and on the 400 ms debounce re-reads membership via `listAlbumItems`/`listLensItems` (+ `getAlbum`/`getLens` for the name), narrows to folder-visible library images, and pushes a fresh payload through `updateCollectionWindow`. `subscribeAlbums` notifications must fire after every write path (including `addImagesToAlbum`, whose early return sits inside the `try`); `AlbumsView` subscribes too, with its own-write notifications suppressed to avoid duplicate refreshes.

### Auto-Tagging

- **Auto-Tagging Engine (`services/autoTaggingEngine.ts`)** builds a TF-IDF model and emits suggested tags, persisted alongside indexed images.
- **AI Worker (ai-intelligence module, since 2026-08-12)** — the consolidated AI worker (`ai-intelligence/src/worker/aiWorker.ts`) handles long-running LLM tag generation, embeddings, and semantic queries on the shared WebLLM engine, with cancellation support. `useImageStore.startAutoTagging` constructs it via the module's guarded `createAiWorker()` factory (dynamic import, null-safe when the module is absent); the app ships no worker file. Workers are **role-scoped since 2026-09-13**: the app's auto-tag worker is created `{ role: 'chat' }` and the module coordinator's worker `{ role: 'embed' }`, so each engine loads only the record it serves (the other model no longer occupies GPU memory in either worker). Auto-tagging is premium-only — the free built-in fallback was dropped (2026-08-12), so no-module builds get no auto-tagging at all.
- **GPU preference (contract in `services/gpuPreference.ts`, patch in the module)** — one setting for all AI-Intelligence: `aiDevicePreference` (auto / high-performance / low-power / software) steers which GPU Chromium uses for the shared WebLLM engine. WebLLM has no device API, so the bridge's four engine factories call the module's `applyGpuPreference` (ai-intelligence/src/gpu/gpuPreference.ts) before construction — the preference is merged into `navigator.gpu.requestAdapter` options (`powerPreference` for discrete/integrated, `forceFallbackAdapter` for software/SwiftShader). The app keeps only the open-source CONTRACT (`AiDevicePreference` type + `AI_DEVICE_PREFERENCES` const for the settings dropdown); the patch implementation is deliberately closed. The preference is read at message-send time (`useImageStore` 'start' payload, coordinator init/restore/query) and rides every worker payload; the worker reports the adapter it actually requested (`adapter.info`) via a `gpu-info` message → `useImageStore.detectedGpuInfo`, shown as "Detected GPU" in Settings → AI Intelligence. On dual-GPU Windows machines the request-time hint alone can still land on the display-connected adapter, so `electron/main.mjs` also reads the pref at startup and passes the matching Chromium GPU-process switch (`--force_high_performance_gpu` / `--force_low_power_gpu`) before the first window — best-effort (drivers/Windows power plans may override), takes full effect after an app restart.

### Semantic Search (Phases 4–6 — coordinator + store wiring + UI)

- **Coordinator (thin boundary in `services/semanticSearchEngine.ts`, implementation in the module)** — the app file is a ~170-line boundary with the same public surface (positional `(onProgress?, onGpuInfo?)` ctor + `ensureInitialized/indexImages/search/clearIndex/getStatus/dispose`) that lazily loads the module's `SemanticSearchCoordinator` (ai-intelligence/src/coordinator/semanticSearchEngine.ts). The module coordinator owns the AI worker lifecycle, chunked restore of persisted vectors (2,000 records/message), Δ indexing by `textHash` (embed → persist → restore), single-shot `search()` that preempts indexing worker-side (§5.1), `clearIndex()`, and progress reporting. Holds **no vectors** itself — the index lives on the worker heap. The boundary injects `isPremium` (the app's license gate — init rejects without a valid license) and `devicePreference` (Settings → AI Intelligence) callbacks read at send time, and forwards the worker's `gpu-info` message to `setDetectedGpuInfo`.
- **Vector persistence (module: `ai-intelligence/src/storage/semanticVectorsStorage.ts`)** — IndexedDB CRUD over the `semanticVectors` store, hardcoded to the app's `image-metahub-preferences` DB **v8** (the app's `indexedDb.ts` migration creates the store first; the module only opens the existing DB and must never replicate the app's `deleteDatabase` reset — a version bump is a manual coupling check). The renderer touches records only transiently during indexing.
- **Text builder** — the module coordinator uses the module's own `buildSearchableText`/`buildTextHash` internally (never null; empty text is skipped, not errored). The app's premium-gated `createSemanticTextBuilder()` mirror remains exported from `services/aiBridge.ts` (tests only; the Δ detection it used to feed now happens module-side).
- **Store wiring (Phase 5)** — `useImageStore` gains `semanticMode`/`semanticHits`/`semanticSearchStatus`/`semanticIndexProgress`, `runSemanticSearch` (300 ms debounce + latest-query-wins), `clearSemanticSearch`, `setSemanticMode`, and `semanticIndexImages()`; `filterAndSort` overlays hits via the pure `applySemanticMerge` (auto = keyword matches + semantic relatives, semantic = hits ∩ curation-visible; curation = folder visibility/selection/exclusions, favorites, safe mode, tags); the post-indexing pipeline always runs it (Phase 4) whenever the AI model features are available — the search-bar sparkles preference now controls only result ranking, not indexing, though it still selects the vector-clustering branch; the bridge factories return `null` without a license, so no premium phase scans in dev; a settings subscription starts Δ-indexing when the feature becomes usable and clears hits when premium is lost. `useSettingsStore` persists `isSemanticSearchEnabled` (default off; mirrored by the sparkles) + `semanticRerankEnabled`; `aiFeatureAccess.isSemanticSearchEnabled()` — the imperative twin of the `useSemanticSearchEnabled()` hook, used by store/pipeline code that runs outside React render — gates on user pref ∧ module ∧ license ∧ stamp.
- **Devtools window (`Ctrl+Y`, or `?devtools=<tool>` in a browser)** — `DevToolsShell` hosts every tester behind a tab switcher (lazy-mounted, kept alive across switches); `?devtools=semantic-search` opens straight to the fixture library with natural-language query presets and a preemption demo for manual verification of the packaged build.
- Design, phases, and deviation log: `ai-intelligence/docs/semantic-search.md`. UI (Phase 6) is implemented; rerank (Phase 7) is pending.

### ComfyUI Parser Architecture (Recent Refactoring)

The ComfyUI parser (`services/parsers/comfyui/`) underwent major architectural improvements to separate data extraction from presentation logic:

**Core Components:**

- **traversalEngine.ts**: Graph traversal with generic accumulation system
  - `resolveFacts()`: Returns type-safe `WorkflowFacts` object with structured metadata
  - `checkIfParamNeedsAccumulation()`: Generic accumulation detection based on `accumulate: boolean` flag
  - Replaced hardcoded LoRA collection with declarative parameter rules
- **nodeRegistry.ts**: Declarative node definitions with enhanced parameter mapping
  - `WorkflowFacts` interface: Structured type for prompts, model, loras, sampling params, dimensions
  - `accumulate` flag: Mark parameters for multi-node collection (e.g., LoRAs)
- **extractors.ts**: Reusable extraction functions
  - `concatTextExtractor`, `extractLorasFromText`, `removeLoraTagsFromText`, `cleanWildcardText`, `extractLorasFromStack`, `getWildcardOrPopulatedText`
  - Reduces code duplication by 80-90% across node definitions (ttN concat: 45→5 lines, CR LoRA Stack: 40→3 lines)

**Benefits:**

- Type-safe metadata access with autocomplete and compile-time checks
- Easier addition of new nodes (just mark `accumulate: true` in registry)
- Better testability with structured outputs
- Reduced technical debt through reusable extraction patterns

### Desktop Integration

- **Electron Main Process (`electron.mjs`)** configures the BrowserWindow title (`SilkStack Image Browser v3.6.0`), wires IPC handlers for file operations, and manages auto-update prompts.
- **Preload Bridge (`preload.js`)** exposes a sandboxed `electronAPI` with directory listing, file stats, and shell helpers used by the directory tree.
- **CLI (`cli.ts`)** provides command-line indexing utilities with the same version stamp (`v3.6.0`) displayed in the desktop UI.

### A1111 Integration

The application provides bidirectional workflow with Automatic1111 WebUI, enabling users to send image metadata back to A1111 for editing or quick regeneration.

**Architecture:**

- **API Client (`services/a1111ApiClient.ts`)** handles REST communication with A1111's `/sdapi/v1` endpoints (options, samplers, txt2img)
- **Formatter (`utils/a1111Formatter.ts`)** converts normalized metadata to A1111's three-line format compatible with "Read generation parameters" feature
- **React Hooks** provide two workflows:
  - `useCopyToA1111.ts`: Clipboard-based workflow for manual editing
  - `useGenerateWithA1111.ts`: Direct API generation (always autoStart)

**UI Surface:**

- Split button in `ImagePreviewSidebar.tsx` and `ImageModal.tsx` (Copy primary, Generate in dropdown)
- Context menu items in `ImageGrid.tsx` via `useContextMenu.ts`
- Settings panel in `SettingsModal.tsx` for server URL configuration and connection testing

**Configuration:**

- Settings stored in `useSettingsStore.ts`: server URL (default: `http://127.0.0.1:7860`), connection status
- User must launch A1111 with `--api` and `--cors-allow-origins` flags
- 3-minute timeout for generation requests to accommodate slower models

### Project Structure

```
.
├── App.tsx
├── components/
│   ├── DirectoryList.tsx
│   ├── FolderSelector.tsx
│   ├── Header.tsx
│   ├── Sidebar.tsx
│   └── ...
├── hooks/
│   ├── useImageLoader.ts
│   ├── useHotkeys.ts
│   └── ...
├── scripts/
│   ├── release-workflow.js
│   ├── generate-release.js
│   └── ...
├── services/
│   ├── cacheManager.ts
│   ├── fileIndexer.ts
│   ├── folderSelectionStorage.ts
│   └── parsers/
├── store/
│   ├── useImageStore.ts
│   └── useSettingsStore.ts
├── public/
│   ├── SilkStack 64.png
│   ├── SilkStack 128.png
│   ├── SilkStack 256.png
│   ├── SilkStack 512.png
│   ├── SilkStack 1024.png
│   ├── logo1.png
│   └── icon.ico
└── ...
```

### Testing & Tooling

- **Vitest** powers unit tests for the parser suite and utility layers.
- **ESLint** enforces consistent code style, especially across the large parser surface.
- **Pre-release scripts** (`generate-release.js`, `auto-release.js`, etc.) automate release notes generation and release packaging.

## Version Update Guide

When updating the application version, the following files must be updated to ensure consistency across all components:

### Required Version Updates

1. **package.json** (line 6)
   - Update the `"version"` field to the new version number
   - This is the canonical version used by Vite (`import.meta.env.VITE_APP_VERSION`), Electron (`app.getVersion()`), and CLI.

2. **docs/CHANGELOG.md**
   - Add or update the version section header: `## [{VERSION}] - YYYY-MM-DD`
   - Document all changes in appropriate sections (Added, Changed, Fixed, etc.)

3. **docs/ARCHITECTURE.md** (line 9)
   - Update "Current Version" section to reflect new version

### Version Update Checklist

- [ ] Update `docs/CHANGELOG.md` with release notes for the new version
- [ ] Run automated script: `npm run update-version <VERSION>`
- [ ] Verify `package.json` and `docs/ARCHITECTURE.md` are updated
- [ ] Check `npm run dev` to ensure UI version reflects the change
- [ ] Verify all changes with search: `grep -r "OLD_VERSION" .`

### Automated Search Command

To find all occurrences of a version number:

```bash
grep -r "0\.10\.5" . --include="*.ts" --include="*.tsx" --include="*.html" --include="*.json" --include="*.md" --include="*.mjs"
```

### Release Workflow

After updating all version references:

1. Commit changes with message: `chore: bump version to {VERSION}`
2. Create release using GitHub workflow or `npm run auto-release`
3. GitHub Actions will build binaries and create release with docs/CHANGELOG.md content
