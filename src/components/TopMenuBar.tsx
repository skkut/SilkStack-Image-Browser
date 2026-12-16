import React from 'react';
import CustomMenuBar from './CustomMenuBar';
import SearchBar from './SearchBar';
import { FolderSync, FolderX, Settings, Sparkles, Ban, ChevronDown, RefreshCw } from 'lucide-react';
import { useAiFeaturesEnabled, useAiMasterEnabled, useAiModelFeaturesEnabled } from '../services/aiFeatureAccess';
import { useImageStore } from '../store/useImageStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { SortOrder, type SettingsTab, type LibraryView } from '../types';

interface TopMenuBarProps {
    onOpenSettings: (tab?: SettingsTab) => void;
    onAddFolder: () => void;
    onToggleView: () => void;
    onUndo?: () => void;
    hasUndo?: boolean;
    activeView?: LibraryView;
    onLibraryViewChange?: (view: LibraryView) => void;
    searchQuery: string;
    setSearchQuery: (query: string) => void;
    isSidebarCollapsed?: boolean;
    hasDirectories?: boolean;
    // Sort Order control — moved here from the sidebar; App.tsx wires the
    // same store values/actions the sidebar used, so behavior is unchanged.
    sortOrder?: SortOrder;
    onSortOrderChange?: (value: string) => void;
    onReshuffle?: () => void;
    /** True while semantic hits are on screen — shows the "Relevance" option. */
    semanticActive?: boolean;
    /**
     * True while a Lens detail is open. Relevance is meaningful only there —
     * each matched photo carries a similarity score, like semantic results.
     */
    lensDetailOpen?: boolean;
}

/** The main views, in display order. `premium` tabs (Stacks, Albums, Lenses)
 *  are filtered out at render time unless a valid license is active. */
const VIEW_TABS = [
    { id: 'library', label: 'Library', premium: false },
    { id: 'smart', label: 'Stacks', premium: true },
    { id: 'albums', label: 'Albums', premium: true },
    { id: 'lenses', label: 'Lenses', premium: true },
    { id: 'model', label: 'Models', premium: false },
] as const;

/** One tab button. Deliberately colourless: the active tab is a raised gray
 *  surface with brighter text, not a brand fill, so the header stays calm and
 *  the three views never compete with the actual signals (AI badge, semantic
 *  glow). Gray tokens are theme-inverted, so this reads correctly in both
 *  themes — never pair these with a fixed `text-white`. */
const tabButtonClass = (isActive: boolean): string =>
    `h-7 px-3 text-[13px] font-medium rounded-md border transition-colors duration-150 focus:outline-none focus-visible:ring-1 focus-visible:ring-gray-400/40 ${
        isActive
            ? 'bg-gray-700/80 border-gray-600/60 text-gray-100 shadow-sm'
            : 'border-gray-700/50 text-gray-400 hover:bg-gray-800/60 hover:border-gray-600/50 hover:text-gray-200'
    }`;

const TopMenuBar: React.FC<TopMenuBarProps> = ({
    onOpenSettings,
    onAddFolder,
    onToggleView,
    onUndo,
    hasUndo = false,
    activeView,
    onLibraryViewChange,
    searchQuery,
    setSearchQuery,
    isSidebarCollapsed = false,
    hasDirectories = false,
    sortOrder = 'date-desc',
    onSortOrderChange,
    onReshuffle,
    semanticActive = false,
    lensDetailOpen = false
}) => {
    // Runtime gate: the Stacks view tab requires premium license
    const aiFeaturesEnabled = useAiFeaturesEnabled();
    // Semantic search (§9): the sparkles button is the feature's ONLY
    // switch. Availability therefore needs just the premium gate (master ∧
    // license ∧ module) — NOT the pref, or a switched-off feature could
    // never be switched back on. 'semantic' (purple glow) ranks results by
    // embedding similarity; 'off' (gray) is pure keyword search. Store
    // state flows down — SearchBar stays presentational.
    const semanticAvailable = useAiModelFeaturesEnabled();
    const semanticMode = useImageStore((state) => state.semanticMode);
    const semanticSearchStatus = useImageStore((state) => state.semanticSearchStatus);
    const setSemanticMode = useImageStore((state) => state.setSemanticMode);
    const setSemanticSearchEnabled = useSettingsStore((state) => state.setSemanticSearchEnabled);

    // Real-time folder monitoring: global on/off, persisted in settings.
    // App.tsx watches this value and starts/stops the OS watchers on change.
    const globalAutoWatch = useSettingsStore((state) => state.globalAutoWatch);
    const toggleGlobalAutoWatch = useSettingsStore((state) => state.toggleGlobalAutoWatch);

    // The library's list view sorts from its column headers (ImageTable owns
    // that order), so the header sort box is disabled while it is on screen.
    // Only the library view has a list mode — SmartLibrary/ModelView render
    // their own layouts whatever viewMode says, and keep the header control.
    const viewMode = useSettingsStore((state) => state.viewMode);
    const sortDisabled = activeView === 'library' && viewMode === 'list';
    // Albums and Lenses are curated collections: the library's semantic
    // ranking does not apply inside them, and their own Relevance sort (Lens
    // detail only) is driven by stored match scores instead.
    const isCollectionView = activeView === 'albums' || activeView === 'lenses';

    // Master AI-features toggle: when off, no model may load into VRAM.
    // The button is premium-only chrome (license-gated below); the raw pref
    // stays independent and persisted so it keeps the user's last choice
    // across license lapses. The Stacks tab above is unaffected by this pref.
    const aiMasterEnabled = useAiMasterEnabled();
    const setAiFeaturesEnabled = useSettingsStore((state) => state.setAiFeaturesEnabled);

    const handleToggleSemantic = () => {
        if (semanticMode === 'semantic') {
            // OFF: switch RANKING off. Semantic INDEXING is unconditional
            // under the AI model-feature gate (it feeds search, vector
            // stacking and Lenses), so this must not stop background work.
            setSemanticSearchEnabled(false);
            setSemanticMode('off');
        } else {
            // ON: the persisted pref records the user's ranking choice; the
            // mode flip re-runs the current query against the index.
            setSemanticSearchEnabled(true);
            setSemanticMode('semantic');
        }
    };

    const [isDev, setIsDev] = React.useState<boolean>(false);

    React.useEffect(() => {
        const fetchInfo = async () => {
            try {
                if (typeof window !== 'undefined' && window.electronAPI?.isDev) {
                    const devStatus = await window.electronAPI.isDev();
                    setIsDev(devStatus);
                }
            } catch (error) {
                console.error('Failed to fetch dev status:', error);
            }
        };
        fetchInfo();
    }, []);

    // Only show in Electron (desktop app)
    const isDesktop = !!window.electronAPI;
    
    if (!isDesktop) return null;

    const offset = hasDirectories 
        ? (isSidebarCollapsed ? 'var(--sidebar-collapsed-width)' : 'var(--sidebar-width)') 
        : '0px';

    return (
        <div 
            className="bg-gray-900/40 backdrop-blur-md border-b border-gray-800/60 fixed top-0 right-0 z-[100] select-none shadow-sm flex items-center pt-0.5 pb-0.5 transition-all duration-300"
            style={{ 
                height: 'var(--header-height, 44px)',
                left: offset,
                width: `calc(100% - ${offset})`,
                WebkitAppRegion: 'drag'
            } as any}
        >
            {/* Menu Items */}
            <div className="flex items-center h-full shrink-0 px-1" style={{ WebkitAppRegion: 'no-drag' } as any}>
                <CustomMenuBar
                    onOpenSettings={onOpenSettings}
                    onAddFolder={onAddFolder}
                    onToggleView={onToggleView}
                    onUndo={onUndo}
                    hasUndo={hasUndo}
                />
            </div>

            {/* View tabs — left-aligned beside the menu so the three main
                views read as primary navigation, not a floating switcher.
                Each tab is its own rounded rectangle; no shared pill. */}
            {activeView && onLibraryViewChange && (
                <div
                    className="flex items-center gap-1.5 shrink-0 ml-2 pl-3 border-l border-gray-700/40"
                    style={{ WebkitAppRegion: 'no-drag' } as any}
                >
                    {VIEW_TABS.filter((tab) => !tab.premium || aiFeaturesEnabled).map((tab) => {
                        const isActive = activeView === tab.id;
                        return (
                            <button
                                key={tab.id}
                                onClick={() => onLibraryViewChange(tab.id)}
                                className={tabButtonClass(isActive)}
                                aria-pressed={isActive}
                            >
                                {tab.label}
                            </button>
                        );
                    })}
                </div>
            )}

            {/* Right Side - Actions (Search & Settings) */}
            <div className="flex items-center gap-2 min-w-0 pr-1 ml-auto">
                {/* Search Bar — available in every view. In Albums the same
                    query filters album names on the overview and photo
                    metadata inside an open album (the host shares the
                    library's matcher); semantic ranking does not apply there,
                    so its sparkles toggle is hidden. */}
                {activeView && (
                    <div className="flex items-center h-full mr-1 min-w-0 flex-1 justify-end" style={{ WebkitAppRegion: 'no-drag' } as any}>
                        <SearchBar
                            value={searchQuery}
                            onChange={setSearchQuery}
                            semanticAvailable={semanticAvailable && !isCollectionView}
                            semanticMode={isCollectionView ? 'off' : semanticMode}
                            semanticStatus={semanticSearchStatus}
                            onToggleSemantic={handleToggleSemantic}
                        />
                    </div>
                )}

                {/* Sort Order — was in the sidebar; lives here so it stays
                    visible even when the sidebar is collapsed. Rendered only
                    when App wires the handlers (kept optional for tests).
                    Albums follows this control too: it sorts the album cards
                    and the open album's photos. */}
                {activeView && onSortOrderChange && (
                    <div className="flex items-center gap-1.5 h-full shrink-0" style={{ WebkitAppRegion: 'no-drag' } as any}>
                        <label
                            htmlFor="topbar-sort"
                            className={`text-xs text-gray-400 whitespace-nowrap ${sortDisabled ? 'opacity-50' : ''}`}
                        >Sort:</label>
                        {/* The tooltip sits on the wrapper: a disabled control
                            doesn't reliably receive the hover it needs. */}
                        <div
                            className="relative"
                            title={sortDisabled ? 'List view sorts from the column headers' : undefined}
                        >
                            <select
                                id="topbar-sort"
                                value={
                                    (activeView === 'albums' ||
                                        (activeView === 'lenses' && !lensDetailOpen)) &&
                                    sortOrder === 'relevance'
                                        ? 'date-desc'
                                        : sortOrder
                                }
                                onChange={(e) => onSortOrderChange(e.target.value)}
                                disabled={sortDisabled}
                                className={`h-8 appearance-none bg-gray-800/50 text-gray-200 text-sm border border-gray-700/50 rounded-full pl-3 pr-8 focus:outline-none focus:border-blue-500/50 focus:ring-1 focus:ring-blue-500/30 transition-all duration-300 ${
                                    sortDisabled
                                        ? 'opacity-50 cursor-not-allowed'
                                        : 'cursor-pointer hover:bg-gray-800/70'
                                }`}
                            >
                                {((semanticActive && !isCollectionView) ||
                                    (activeView === 'lenses' && lensDetailOpen)) && (
                                    <option value="relevance">Relevance</option>
                                )}
                                <option value="date-desc">Newest First</option>
                                <option value="date-asc">Oldest First</option>
                                <option value="asc">A-Z</option>
                                <option value="desc">Z-A</option>
                                <option value="random">Random</option>
                                {/* Stack-size sorts: only meaningful in the Stacks view,
                                    where the list is made of stacks. Kept last so the
                                    option order of the other views is unchanged. */}
                                {activeView === 'smart' && (
                                    <>
                                        <option value="stack-desc">Most Images</option>
                                        <option value="stack-asc">Fewest Images</option>
                                    </>
                                )}
                            </select>
                            <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400 pointer-events-none" />
                        </div>
                        {sortOrder === 'random' && onReshuffle && (
                            <button
                                onClick={onReshuffle}
                                className="p-1.5 rounded-full text-gray-400 hover:text-gray-200 hover:bg-gray-700/80 transition-all duration-200"
                                title="Reshuffle Random Order"
                                aria-label="Reshuffle random order"
                            >
                                <RefreshCw className="h-4 w-4" />
                            </button>
                        )}
                    </div>
                )}

                {/* Settings + Real-time Monitoring Toggle */}
                <div className="flex items-center gap-2" style={{ WebkitAppRegion: 'no-drag' } as any}>
                    {isDev && (
                        <span className="text-[9px] font-bold px-1.5 py-0.5 bg-amber-500/20 text-amber-700 dark:text-amber-500 border border-amber-500/30 rounded uppercase tracking-tighter shadow-[0_0_10px_rgba(245,158,11,0.1)]">
                            Dev
                        </span>
                    )}
                    {/* Master AI-features toggle: off = no model loads (auto-tag,
                        semantic search). Independent persisted pref — stacking is
                        rule-based and unaffected. Premium-only chrome, like the
                        Stacks tab above: renders only under an active license.
                        License-gated, NOT master-gated — while off, the button
                        must stay visible so the user can re-enable. */}
                    {aiFeaturesEnabled && (
                    <button
                        onClick={() => setAiFeaturesEnabled(!aiMasterEnabled)}
                        className={`p-1.5 rounded-full transition-all duration-200 ${
                            aiMasterEnabled
                                ? 'text-purple-700 dark:text-purple-400 bg-purple-500/10 shadow-[0_0_10px_rgba(168,85,247,0.4)]'
                                : 'text-gray-400 hover:text-gray-200 hover:bg-gray-700/80'
                        }`}
                        title={aiMasterEnabled
                            ? 'AI features on — click to disable all model loading'
                            : 'AI features off — click to enable auto-tag & semantic search'}
                        aria-label="Toggle all AI features"
                        aria-pressed={aiMasterEnabled}
                        data-testid="ai-features-toggle-button"
                    >
                        {aiMasterEnabled ? <Sparkles size={20} /> : <Ban size={20} />}
                    </button>
                    )}
                    <button
                        onClick={toggleGlobalAutoWatch}
                        className={`p-1.5 rounded-full transition-all duration-200 ${
                            globalAutoWatch
                                ? 'text-blue-700 dark:text-blue-400 bg-blue-500/10 shadow-[0_0_10px_rgba(59,130,246,0.4)]'
                                : 'text-gray-400 hover:text-gray-200 hover:bg-gray-700/80'
                        }`}
                        title={globalAutoWatch
                            ? 'Monitoring folders in real-time — click to pause'
                            : 'Real-time monitoring paused — click to resume'}
                        aria-label="Toggle real-time folder monitoring"
                        aria-pressed={globalAutoWatch}
                        data-testid="auto-watch-toggle-button"
                    >
                        {globalAutoWatch ? <FolderSync size={20} /> : <FolderX size={20} />}
                    </button>
                    <button
                        onClick={() => onOpenSettings()}
                        className="p-1.5 rounded-full hover:bg-gray-700/80 text-gray-400 hover:text-gray-100 transition-all hover:rotate-45"
                        title="Open Settings"
                    >
                        <Settings size={20} />
                    </button>
                </div>
            </div>

            {/* Right Side - Reserved for Windows Native Controls (approx 140px) */}
            <div className="w-[140px] flex-shrink-0 h-full" />
        </div>
    );
};

export default TopMenuBar;
