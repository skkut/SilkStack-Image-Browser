
import React, { useState, useEffect, useRef } from 'react';
import SearchBar from './SearchBar';
import AdvancedFilters from './AdvancedFilters';
import MegapixelFilter from './MegapixelFilter';
import TagsAndFavorites from './TagsAndFavorites';
import { ChevronLeft, X, ChevronDown, Plus } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { ALBUMS_FILTERS_DISABLED_HINT } from '../utils/albumsFilterHint';
import {
  FILTERS_PANEL_STORAGE_KEYS,
  usePersistedExpansionMap,
} from '../hooks/usePersistedExpansion';

interface SidebarProps {
  availableModels: string[];
  /** Base models of the visible images (SD 1.5, SDXL 1.0, Pony, …). */
  availableBaseModels: string[];
  availableLoras: string[];
  availableSchedulers: string[];
  availableDimensions: string[];
  availableAspectRatios: string[];
  selectedModels: string[];
  selectedBaseModels: string[];
  selectedLoras: string[];
  selectedSchedulers: string[];
  onModelChange: (models: string[]) => void;
  onBaseModelChange: (baseModels: string[]) => void;
  onLoraChange: (loras: string[]) => void;
  onSchedulerChange: (schedulers: string[]) => void;
  onClearAllFilters: () => void;
  advancedFilters: any;
  onAdvancedFiltersChange: (filters: any) => void;
  onClearAdvancedFilters: () => void;
  children?: React.ReactNode;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  isIndexing: boolean;
  scanSubfolders: boolean;
  excludedFolders: Set<string>;
  onManageFolders: () => void;
  /**
   * True while the Albums tab is active. Albums deliberately ignores the
   * library filters, so every filter control is made inert instead of
   * silently changing a view that does not react to it. Folder management
   * (add/remove/exclude/refresh) stays available.
   */
  filtersDisabled?: boolean;
}

/**
 * A present-but-inert filter region for the Albums tab.
 *
 * `inert` (rather than only pointer-events) also takes the subtree out of the
 * tab order and the accessibility tree — a keyboard user must not be able to
 * change filter state that the current tab ignores. Opacity is the visual
 * half of the same message. The attribute is set imperatively because React
 * 18's typings predate `inert`.
 */
const InertRegion: React.FC<{
  disabled: boolean;
  children: React.ReactNode;
}> = ({ disabled, children }) => {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (disabled) node.setAttribute('inert', '');
    else node.removeAttribute('inert');
  }, [disabled]);

  return (
    // The outer div stays hoverable so the tooltip can explain WHY the region
    // is inert; the inner div carries `inert` itself.
    <div
      data-filters-inert={disabled ? 'true' : undefined}
      title={disabled ? ALBUMS_FILTERS_DISABLED_HINT : undefined}
      className={disabled ? 'opacity-50 transition-opacity' : 'transition-opacity'}
    >
      <div ref={ref}>{children}</div>
    </div>
  );
};

/** The four metadata facets, closed until the user opens one. */
type SidebarSection = 'models' | 'baseModels' | 'loras' | 'schedulers';

const DEFAULT_EXPANDED_SECTIONS: Record<SidebarSection, boolean> = {
  models: false,
  baseModels: false,
  loras: false,
  schedulers: false,
};

const Sidebar: React.FC<SidebarProps> = ({
  availableModels,
  availableBaseModels,
  availableLoras,
  availableSchedulers,
  availableDimensions,
  availableAspectRatios,
  selectedModels,
  selectedBaseModels,
  selectedLoras,
  selectedSchedulers,
  onModelChange,
  onBaseModelChange,
  onLoraChange,
  onSchedulerChange,
  onClearAllFilters,
  advancedFilters,
  onAdvancedFiltersChange,
  onClearAdvancedFilters,
  children,
  isCollapsed,
  onToggleCollapse,
  isIndexing = false,
  scanSubfolders,
  excludedFolders,
  onManageFolders,
  filtersDisabled = false,
}) => {

  // Kept in localStorage, not just state: the sidebar's own flags survive a
  // collapse (this component stays mounted) but not a restart, and every other
  // filters-pane panel persists now — one panel reopening at its default is
  // exactly the inconsistency this is here to remove.
  const [expandedSections, setExpandedSections] = usePersistedExpansionMap(
    FILTERS_PANEL_STORAGE_KEYS.sections,
    DEFAULT_EXPANDED_SECTIONS,
  );

  const toggleSection = (section: SidebarSection) => {
    setExpandedSections({
      ...expandedSections,
      [section]: !expandedSections[section],
    });
  };

  const handleModelToggle = (model: string, checked: boolean) => {
    if (checked) {
      onModelChange([...selectedModels, model]);
    } else {
      onModelChange(selectedModels.filter(m => m !== model));
    }
  };

  const handleBaseModelToggle = (baseModel: string, checked: boolean) => {
    if (checked) {
      onBaseModelChange([...selectedBaseModels, baseModel]);
    } else {
      onBaseModelChange(selectedBaseModels.filter(m => m !== baseModel));
    }
  };

  const handleLoraToggle = (lora: string, checked: boolean) => {
    if (checked) {
      onLoraChange([...selectedLoras, lora]);
    } else {
      onLoraChange(selectedLoras.filter(l => l !== lora));
    }
  };

  const handleSchedulerToggle = (scheduler: string, checked: boolean) => {
    if (checked) {
      onSchedulerChange([...selectedSchedulers, scheduler]);
    } else {
      onSchedulerChange(selectedSchedulers.filter(s => s !== scheduler));
    }
  };

  const clearSection = (section: 'models' | 'baseModels' | 'loras' | 'schedulers') => {
    switch (section) {
      case 'models':
        onModelChange([]);
        break;
      case 'baseModels':
        onBaseModelChange([]);
        break;
      case 'loras':
        onLoraChange([]);
        break;
      case 'schedulers':
        onSchedulerChange([]);
        break;
    }
  };

  const [appVersion, setAppVersion] = useState<string>('v0.0.0');
  const [isDev, setIsDev] = useState<boolean>(false);

  useEffect(() => {
    const fetchInfo = async () => {
      try {
        if (typeof window !== 'undefined' && window.electronAPI) {
          if (window.electronAPI.getAppVersion) {
            const version = await window.electronAPI.getAppVersion();
            setAppVersion(`v${version}`);
          }
          if (window.electronAPI.isDev) {
            const devStatus = await window.electronAPI.isDev();
            setIsDev(devStatus);
          }
        }
      } catch (error) {
        console.error('Failed to fetch app info:', error);
      }
    };
    fetchInfo();
  }, []);

  if (isCollapsed) {
    return (
      <div
        data-area="sidebar"
        tabIndex={-1}
        className="fixed left-0 top-0 h-full bg-gray-900/90 backdrop-blur-md border-r border-gray-800/60 z-40 flex flex-col transition-all duration-300 ease-in-out shadow-lg shadow-black/20"
        style={{ width: 'var(--sidebar-collapsed-width)' }}
      >
        
        {/* Header section for the logo/toggle button - structure exactly matches expanded sidebar height and vertical padding */}
        <div className="flex flex-col border-b border-gray-800/60 bg-gray-900/40">
          <div className="flex flex-col items-center pt-6 pb-4 px-2" style={{ WebkitAppRegion: 'drag' } as any}>
            <button
              onClick={onToggleCollapse}
              className="relative group"
              title="Expand sidebar"
              style={{ WebkitAppRegion: 'no-drag' } as any}
            >
                <div className={`absolute inset-0 bg-blue-500/20 blur-md rounded-full opacity-0 group-hover:opacity-100 transition-opacity duration-300 ${isDev ? 'ring-2 ring-amber-500/30' : ''}`} />
                <img src="logo1.png" alt="Expand" className="h-9 w-9 rounded-xl shadow-lg relative z-10 transition-transform duration-200 group-hover:scale-105" />
                {isDev && (
                    <div className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-amber-500 rounded-full border-2 border-gray-900 z-20 shadow-[0_0_8px_rgba(245,158,11,0.6)]" title="Development Mode" />
                )}
            </button>
          </div>
          {/* Row matching the 'Filters' label row height in expanded sidebar using relative classes */}
          <div className="flex items-center justify-center pt-1 pb-3 px-2">
             <div className="h-4 flex items-center justify-center">
                 <div className="w-4 h-0.5 bg-gray-700/50 rounded-full" />
             </div>
          </div>
        </div>

        <div className="flex flex-col items-center pt-4 space-y-3 mb-4">
          {(selectedModels.length > 0 || selectedBaseModels.length > 0 || selectedLoras.length > 0 || selectedSchedulers.length > 0 || Boolean(advancedFilters?.megapixels)) && (
            <div className="w-2 h-2 bg-blue-500 rounded-full shadow-[0_0_8px_rgba(59,130,246,0.6)] animate-pulse" title="Active filters"></div>
          )}
        </div>
        <div className="flex-1 w-full overflow-y-auto no-scrollbar pb-10">
          {children && React.isValidElement(children) ? (
            React.cloneElement(children as React.ReactElement<any>, {
              isIndexing,
              scanSubfolders,
              excludedFolders,
              onManageFolders,
              isCollapsed: true,
              selectionDisabled: filtersDisabled,
            })
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div
      data-area="sidebar"
      tabIndex={-1}
      className="fixed left-0 top-0 h-full bg-gray-900/90 backdrop-blur-md border-r border-gray-800/60 z-40 flex flex-col transition-all duration-300 ease-in-out shadow-2xl shadow-black/40"
      style={{ width: 'var(--sidebar-width)' }}
    >
      {/* Header with collapse button */}
      <div className="flex flex-col border-b border-gray-800/60 bg-gray-900/40" style={{ WebkitAppRegion: 'drag' } as any}>
        <div className="flex items-center gap-3 p-4 pb-2">
            <button
              onClick={onToggleCollapse}
              className="relative flex-shrink-0 group focus:outline-none"
              title="Collapse sidebar"
              style={{ WebkitAppRegion: 'no-drag' } as any}
            >
                <div className="absolute inset-0 bg-blue-500/20 blur-xl rounded-full opacity-50 group-hover:opacity-80 transition-opacity duration-300" />
                <img src="logo1.png" alt="SilkStack Image Browser" className="h-10 w-10 rounded-xl shadow-2xl relative z-10 transition-transform duration-200 group-hover:scale-105" />
            </button>
            <div className="flex flex-col overflow-hidden">
                <h1 className="text-lg font-bold tracking-tight text-gray-100 truncate">SilkStack Image Browser</h1>
                <div className="flex items-center gap-2">
                    <span className="text-[10px] font-mono font-normal text-gray-500">{appVersion}</span>
                    {isDev && (
                        <span className="text-[9px] font-bold px-1.5 py-0.25 bg-amber-500/20 text-amber-700 dark:text-amber-500 border border-amber-500/30 rounded uppercase tracking-tighter shadow-[0_0_10px_rgba(245,158,11,0.1)]">
                            Dev
                        </span>
                    )}
                </div>
            </div>
        </div>

        <div className="flex items-center justify-between px-4 pb-3 pt-1">
            <h2
              className="text-xs font-bold text-gray-400 uppercase tracking-wider"
              title={filtersDisabled ? ALBUMS_FILTERS_DISABLED_HINT : undefined}
            >
              Filters
            </h2>
            <button
            onClick={onToggleCollapse}
            className="text-gray-400 hover:text-gray-100 transition-all duration-200 hover:shadow-lg hover:shadow-purple-500/20 bg-gray-800/40 hover:bg-gray-700/60 rounded-lg p-1.5"
            title="Collapse sidebar"
            style={{ WebkitAppRegion: 'no-drag' } as any}
            >
            <ChevronLeft className="w-4 h-4" />
            </button>
        </div>
      </div>

      {/* Scrollable Content - includes DirectoryList AND Filters */}
      <div className="flex-1 overflow-y-auto scrollbar-sidebar">
        {/* Render children, which will be the DirectoryList */}
        {children && React.isValidElement(children) ? (
          React.cloneElement(children as React.ReactElement<any>, {
            isIndexing,
            scanSubfolders,
            excludedFolders,
            onManageFolders,
            selectionDisabled: filtersDisabled,
          })
        ) : (
          children
        )}

        {/* Megapixels — directly below Folders. Image size is a primary way
            to slice a library, so it is not tucked inside Advanced Filters. */}
        <InertRegion disabled={filtersDisabled}>
          <MegapixelFilter
            advancedFilters={advancedFilters}
            onAdvancedFiltersChange={onAdvancedFiltersChange}
          />
        </InertRegion>

        {/* Tags and Favorites Section */}
        <InertRegion disabled={filtersDisabled}>
          <TagsAndFavorites />
        </InertRegion>

        {/* Models Section */}
        {availableModels.length > 0 && (
          <InertRegion disabled={filtersDisabled}>
            <div className="border-b border-gray-700">
            <button
              onClick={() => toggleSection('models')}
              className="w-full flex items-center justify-between p-4 hover:bg-gray-700/50 transition-colors"
            >
              <div className="flex items-center space-x-2">
                <span className="text-gray-300 font-medium">Models</span>
                <span className="text-xs bg-gray-700 text-gray-400 px-2 py-0.5 rounded border border-gray-600">
                  {availableModels.length}
                </span>
                {selectedModels.length > 0 && (
                  <span className="text-xs bg-blue-500/10 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 px-2 py-0.5 rounded border border-blue-500/20 dark:border-blue-700/50">
                    {selectedModels.length} selected
                  </span>
                )}
              </div>
              <div className="flex items-center space-x-2">
                {selectedModels.length > 0 && (
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      clearSection('models');
                    }}
                    className="text-xs text-gray-400 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                    title="Clear model filters"
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        clearSection('models');
                      }
                    }}
                  >
                    <X size={16} />
                  </span>
                )}
                <ChevronDown
                  className={`w-4 h-4 transform transition-transform ${expandedSections.models ? 'rotate-180' : ''}`}
                />
              </div>
            </button>
            <AnimatePresence>
              {expandedSections.models && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  className="overflow-hidden"
                >
                  <div className="px-4 pb-4 max-h-64 overflow-y-auto scrollbar-thin">
                    {availableModels
                      .filter(model => typeof model === 'string' && model.trim() !== '')
                      .map((model, index) => (
                      <label key={`model-${index}-${model}`} className="flex items-center space-x-2 py-2 hover:bg-gray-700/30 px-2 rounded-lg cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selectedModels.includes(model)}
                          onChange={(e) => handleModelToggle(model, e.target.checked)}
                          className="w-4 h-4 text-accent bg-gray-700 border-gray-600 rounded-md focus:ring-accent focus:ring-2"
                        />
                        <span className="text-gray-200 text-sm flex-1 truncate" title={model}>{model}</span>
                      </label>
                    ))}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
            </div>
          </InertRegion>
        )}

        {/* Base Models Section — derived from the offline checkpoint table, so
            it appears once the lookup has answered (and only then: an empty
            section would offer nothing but its "Not resolved" row). */}
        {availableBaseModels.length > 0 && (
          <InertRegion disabled={filtersDisabled}>
            <div className="border-b border-gray-700">
            <button
              onClick={() => toggleSection('baseModels')}
              className="w-full flex items-center justify-between p-4 hover:bg-gray-700/50 transition-colors"
            >
              <div className="flex items-center space-x-2">
                <span className="text-gray-300 font-medium">Base Models</span>
                <span className="text-xs bg-gray-700 text-gray-400 px-2 py-0.5 rounded border border-gray-600">
                  {availableBaseModels.length}
                </span>
                {selectedBaseModels.length > 0 && (
                  <span className="text-xs bg-blue-500/10 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 px-2 py-0.5 rounded border border-blue-500/20 dark:border-blue-700/50">
                    {selectedBaseModels.length} selected
                  </span>
                )}
              </div>
              <div className="flex items-center space-x-2">
                {selectedBaseModels.length > 0 && (
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      clearSection('baseModels');
                    }}
                    className="text-xs text-gray-400 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                    title="Clear base model filters"
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        clearSection('baseModels');
                      }
                    }}
                  >
                    <X size={16} />
                  </span>
                )}
                <ChevronDown
                  className={`w-4 h-4 transform transition-transform ${expandedSections.baseModels ? 'rotate-180' : ''}`}
                />
              </div>
            </button>
            <AnimatePresence>
              {expandedSections.baseModels && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  className="overflow-hidden"
                >
                  <div className="px-4 pb-4 max-h-64 overflow-y-auto scrollbar-thin">
                    {availableBaseModels
                      .filter(baseModel => typeof baseModel === 'string' && baseModel.trim() !== '')
                      .map((baseModel, index) => (
                      <label key={`base-model-${index}-${baseModel}`} className="flex items-center space-x-2 py-2 hover:bg-gray-700/30 px-2 rounded-lg cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selectedBaseModels.includes(baseModel)}
                          onChange={(e) => handleBaseModelToggle(baseModel, e.target.checked)}
                          className="w-4 h-4 text-accent bg-gray-700 border-gray-600 rounded-md focus:ring-accent focus:ring-2"
                        />
                        <span className="text-gray-200 text-sm flex-1 truncate" title={baseModel}>{baseModel}</span>
                      </label>
                    ))}
                    {/* The '' sentinel: images whose checkpoint isn't in the
                        table (or that carry no checkpoint metadata at all).
                        Offered as its own row because that bucket is how you
                        see the lookup's coverage gaps. */}
                    <label className="flex items-center space-x-2 py-2 hover:bg-gray-700/30 px-2 rounded-lg cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedBaseModels.includes('')}
                        onChange={(e) => handleBaseModelToggle('', e.target.checked)}
                        className="w-4 h-4 text-accent bg-gray-700 border-gray-600 rounded-md focus:ring-accent focus:ring-2"
                      />
                      <span className="text-gray-400 text-sm flex-1 truncate italic" title="Images whose base model is not known">
                        Not resolved
                      </span>
                    </label>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
            </div>
          </InertRegion>
        )}

        {/* LoRAs Section */}
        {availableLoras.length > 0 && (
          <InertRegion disabled={filtersDisabled}>
            <div className="border-b border-gray-700">
            <button
              onClick={() => toggleSection('loras')}
              className="w-full flex items-center justify-between p-4 hover:bg-gray-700/50 transition-colors"
            >
              <div className="flex items-center space-x-2">
                <span className="text-gray-300 font-medium">LoRAs</span>
                <span className="text-xs bg-gray-700 text-gray-400 px-2 py-0.5 rounded border border-gray-600">
                  {availableLoras.length}
                </span>
                {selectedLoras.length > 0 && (
                  <span className="text-xs bg-blue-500/10 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 px-2 py-0.5 rounded border border-blue-500/20 dark:border-blue-700/50">
                    {selectedLoras.length} selected
                  </span>
                )}
              </div>
              <div className="flex items-center space-x-2">
                {selectedLoras.length > 0 && (
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      clearSection('loras');
                    }}
                    className="text-xs text-gray-400 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                    title="Clear LoRA filters"
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        clearSection('loras');
                      }
                    }}
                  >
                    <X size={16} />
                  </span>
                )}
                <ChevronDown
                  className={`w-4 h-4 transform transition-transform ${expandedSections.loras ? 'rotate-180' : ''}`}
                />
              </div>
            </button>
            <AnimatePresence>
              {expandedSections.loras && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  className="overflow-hidden"
                >
                  <div className="px-4 pb-4 max-h-64 overflow-y-auto scrollbar-thin">
                    {availableLoras
                      .filter(lora => typeof lora === 'string' && lora.trim() !== '')
                      .map((lora, index) => (
                      <label key={`lora-${index}-${lora}`} className="flex items-center space-x-2 py-2 hover:bg-gray-700/30 px-2 rounded-lg cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selectedLoras.includes(lora)}
                          onChange={(e) => handleLoraToggle(lora, e.target.checked)}
                          className="w-4 h-4 text-blue-500 bg-gray-700 border-gray-600 rounded-md focus:ring-blue-500 focus:ring-2"
                        />
                        <span className="text-gray-200 text-sm flex-1 truncate" title={lora}>{lora}</span>
                      </label>
                    ))}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
            </div>
          </InertRegion>
        )}

        {/* Schedulers Section */}
        {availableSchedulers.length > 0 && (
          <InertRegion disabled={filtersDisabled}>
            <div className="border-b border-gray-700">
            <button
              onClick={() => toggleSection('schedulers')}
              className="w-full flex items-center justify-between p-4 hover:bg-gray-700/50 transition-colors"
            >
              <div className="flex items-center space-x-2">
                <span className="text-gray-300 font-medium">Schedulers</span>
                <span className="text-xs bg-gray-700 text-gray-400 px-2 py-0.5 rounded border border-gray-600">
                  {availableSchedulers.length}
                </span>
                {selectedSchedulers.length > 0 && (
                  <span className="text-xs bg-blue-500/10 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 px-2 py-0.5 rounded border border-blue-500/20 dark:border-blue-700/50">
                    {selectedSchedulers.length} selected
                  </span>
                )}
              </div>
              <div className="flex items-center space-x-2">
                {selectedSchedulers.length > 0 && (
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      clearSection('schedulers');
                    }}
                    className="text-xs text-gray-400 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                    title="Clear scheduler filters"
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        clearSection('schedulers');
                      }
                    }}
                  >
                    <X size={16} />
                  </span>
                )}
                <ChevronDown
                  className={`w-4 h-4 transform transition-transform ${expandedSections.schedulers ? 'rotate-180' : ''}`}
                />
              </div>
            </button>
            <AnimatePresence>
              {expandedSections.schedulers && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  className="overflow-hidden"
                >
                  <div className="px-4 pb-4 max-h-64 overflow-y-auto scrollbar-thin">
                    {availableSchedulers
                      .filter(scheduler => typeof scheduler === 'string' && scheduler.trim() !== '')
                      .map((scheduler, index) => (
                      <label key={`scheduler-${index}-${scheduler}`} className="flex items-center space-x-2 py-2 hover:bg-gray-700/30 px-2 rounded-lg cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selectedSchedulers.includes(scheduler)}
                          onChange={(e) => handleSchedulerToggle(scheduler, e.target.checked)}
                          className="w-4 h-4 text-blue-500 bg-gray-700 border-gray-600 rounded-md focus:ring-blue-500 focus:ring-2"
                        />
                        <span className="text-gray-200 text-sm flex-1 truncate" title={scheduler}>{scheduler}</span>
                      </label>
                    ))}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
            </div>
          </InertRegion>
        )}

        {/* Advanced Filters */}
        <InertRegion disabled={filtersDisabled}>
          <AdvancedFilters
            advancedFilters={advancedFilters}
            onAdvancedFiltersChange={onAdvancedFiltersChange}
            onClearAdvancedFilters={onClearAdvancedFilters}
            availableDimensions={availableDimensions}
            availableAspectRatios={availableAspectRatios}
          />
        </InertRegion>
      </div>

      {/* Clear All Filters */}
      {(selectedModels.length > 0 || selectedLoras.length > 0 || selectedSchedulers.length > 0 || Object.keys(advancedFilters || {}).length > 0) && (
        <div className="p-4 border-t border-gray-700">
          <button
            onClick={onClearAllFilters}
            disabled={filtersDisabled}
            title={filtersDisabled ? ALBUMS_FILTERS_DISABLED_HINT : undefined}
            className={`w-full border px-4 py-2 rounded-lg text-sm transition-all duration-200 ${
              filtersDisabled
                ? 'text-gray-500 border-gray-700/50 cursor-not-allowed opacity-50'
                : 'text-red-700 dark:text-red-400 hover:text-gray-100 hover:bg-red-500/10 dark:hover:bg-red-900/30 border-red-500/20 dark:border-red-900/30 hover:border-red-500/50'
            }`}
          >
            Clear All Filters
          </button>
        </div>
      )}
    </div>
  );
};

// Memoize to prevent unnecessary re-renders
export default React.memo(Sidebar);
