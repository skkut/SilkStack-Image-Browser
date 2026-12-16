import React from 'react';
import { useImageStore } from '../store/useImageStore';
import { useHasActiveFilters } from '../hooks/useHasActiveFilters';
import { MEGAPIXEL_MAX_LABEL, MIN_MEGAPIXELS, formatMegapixels } from '../utils/megapixels';
import { X, Calendar, Settings, Sparkles } from 'lucide-react';

const ActiveFilters: React.FC = () => {
    const selectedModels = useImageStore((state) => state.selectedModels);
    const selectedBaseModels = useImageStore((state) => state.selectedBaseModels);
    const selectedLoras = useImageStore((state) => state.selectedLoras);
    const selectedSchedulers = useImageStore((state) => state.selectedSchedulers);
    const selectedTags = useImageStore((state) => state.selectedTags);
    const searchQuery = useImageStore((state) => state.searchQuery);
    const semanticHits = useImageStore((state) => state.semanticHits);
    const showFavoritesOnly = useImageStore((state) => state.showFavoritesOnly);
    const advancedFilters = useImageStore((state) => state.advancedFilters);

    const setSelectedFilters = useImageStore((state) => state.setSelectedFilters);
    const setSelectedTags = useImageStore((state) => state.setSelectedTags);
    const setSearchQuery = useImageStore((state) => state.setSearchQuery);
    const setShowFavoritesOnly = useImageStore((state) => state.setShowFavoritesOnly);
    const setAdvancedFilters = useImageStore((state) => state.setAdvancedFilters);
    const clearSemanticSearch = useImageStore((state) => state.clearSemanticSearch);
    const setSemanticMode = useImageStore((state) => state.setSemanticMode);

    // Shared with GridToolbar's render gate — the two must agree, since that
    // gate unmounts this component along with the toolbar that hosts it.
    const hasActiveFilters = useHasActiveFilters();

    if (!hasActiveFilters) {
        return null;
    }

    const removeModel = (model: string) => {
        setSelectedFilters({
            models: selectedModels.filter((m) => m !== model),
        });
    };

    const removeBaseModel = (baseModel: string) => {
        setSelectedFilters({
            baseModels: selectedBaseModels.filter((m) => m !== baseModel),
        });
    };

    const removeLora = (lora: string) => {
        setSelectedFilters({
            loras: selectedLoras.filter((l) => l !== lora),
        });
    };

    const removeScheduler = (scheduler: string) => {
        setSelectedFilters({
            schedulers: selectedSchedulers.filter((s) => s !== scheduler),
        });
    };

    const removeTag = (tag: string) => {
        setSelectedTags(selectedTags.filter((t) => t !== tag));
    };

    const clearSearch = () => {
        setSearchQuery('');
    };

    const clearSemanticChip = () => {
        // The footer X exits semantic search mode entirely: hits go away AND
        // the sparkle turns off. The query survives — re-activating the
        // sparkle re-runs the search, so the results come back.
        clearSemanticSearch();
        setSemanticMode('off');
    };

    const clearFavorites = () => {
        setShowFavoritesOnly(false);
    };

    const removeAdvancedFilter = (key: string) => {
        const newFilters = { ...advancedFilters };
        delete newFilters[key];
        setAdvancedFilters(newFilters);
    };

    return (
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1 px-2 flex-nowrap mask-linear-fade">
            {/* Search Query Tag */}
            {searchQuery && (
                <div className="flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-gray-700 text-gray-200 border border-gray-600 flex-shrink-0 animate-fade-in group">
                    <span className="opacity-70 group-hover:opacity-100 transition-opacity">Search:</span>
                    <span className="max-w-[150px] truncate">"{searchQuery}"</span>
                    <button
                        onClick={clearSearch}
                        className="ml-1 hover:text-gray-50 rounded-full hover:bg-gray-600 p-0.5 transition-colors"
                    >
                        <X size={12} />
                    </button>
                </div>
            )}

            {/* Semantic Search Tag (Phase 6) — exits semantic mode entirely
                (hits cleared + sparkle off); the query survives, and the
                search chip's setSearchQuery('') remains the full reset. */}
            {semanticHits !== null && (
                <div className="flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-purple-500/10 dark:bg-purple-900/40 text-purple-700 dark:text-purple-200 border border-purple-500/20 dark:border-purple-700/50 flex-shrink-0 animate-fade-in group">
                    <Sparkles size={10} />
                    <span className="opacity-70 group-hover:opacity-100 transition-opacity">Semantic</span>
                    <button
                        onClick={clearSemanticChip}
                        aria-label="Clear semantic search"
                        className="ml-1 hover:text-purple-900 dark:hover:text-purple-100 rounded-full hover:bg-purple-500/20 dark:hover:bg-purple-800/50 p-0.5 transition-colors"
                    >
                        <X size={12} />
                    </button>
                </div>
            )}

            {/* Favorites Tag */}
            {showFavoritesOnly && (
                <div className="flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-yellow-500/10 dark:bg-yellow-900/40 text-yellow-700 dark:text-yellow-200 border border-yellow-500/20 dark:border-yellow-700/50 flex-shrink-0 animate-fade-in">
                     <span>★ Favorites</span>
                    <button
                        onClick={clearFavorites}
                        className="ml-1 hover:text-yellow-900 dark:hover:text-yellow-100 rounded-full hover:bg-yellow-500/20 dark:hover:bg-yellow-800/50 p-0.5 transition-colors"
                    >
                        <X size={12} />
                    </button>
                </div>
            )}


            {/* Dimensions Tag */}
            {advancedFilters?.dimension && (
                <div className="flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-indigo-500/10 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-200 border border-indigo-500/20 dark:border-indigo-700/50 flex-shrink-0 animate-fade-in">
                    <Settings size={10} />
                    <span>{advancedFilters.dimension}</span>
                    <button
                        onClick={() => removeAdvancedFilter('dimension')}
                        className="ml-1 hover:text-indigo-900 dark:hover:text-indigo-100 rounded-full hover:bg-indigo-500/20 dark:hover:bg-indigo-800/50 p-0.5 transition-colors"
                    >
                        <X size={12} />
                    </button>
                </div>
            )}

            {/* Aspect Ratio Tag */}
            {advancedFilters?.aspectRatio && (
                <div className="flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-indigo-500/10 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-200 border border-indigo-500/20 dark:border-indigo-700/50 flex-shrink-0 animate-fade-in">
                    <Settings size={10} />
                    <span>Aspect: {advancedFilters.aspectRatio.charAt(0).toUpperCase() + advancedFilters.aspectRatio.slice(1)}</span>
                    <button
                        onClick={() => removeAdvancedFilter('aspectRatio')}
                        className="ml-1 hover:text-indigo-900 dark:hover:text-indigo-100 rounded-full hover:bg-indigo-500/20 dark:hover:bg-indigo-800/50 p-0.5 transition-colors"
                    >
                        <X size={12} />
                    </button>
                </div>
            )}

            {/* Megapixels Tag */}
            {advancedFilters?.megapixels && (
                <div className="flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-indigo-500/10 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-200 border border-indigo-500/20 dark:border-indigo-700/50 flex-shrink-0 animate-fade-in">
                    <Settings size={10} />
                    <span>MP: {formatMegapixels(advancedFilters.megapixels.min ?? MIN_MEGAPIXELS)}-{typeof advancedFilters.megapixels.max === 'number' ? formatMegapixels(advancedFilters.megapixels.max) : MEGAPIXEL_MAX_LABEL}</span>
                    <button
                        onClick={() => removeAdvancedFilter('megapixels')}
                        className="ml-1 hover:text-indigo-900 dark:hover:text-indigo-100 rounded-full hover:bg-indigo-500/20 dark:hover:bg-indigo-800/50 p-0.5 transition-colors"
                    >
                        <X size={12} />
                    </button>
                </div>
            )}

            {/* Steps Tag */}
            {advancedFilters?.steps && (
                <div className="flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-indigo-500/10 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-200 border border-indigo-500/20 dark:border-indigo-700/50 flex-shrink-0 animate-fade-in">
                    <Settings size={10} />
                    <span>Steps: {advancedFilters.steps.min}-{advancedFilters.steps.max}</span>
                    <button
                        onClick={() => removeAdvancedFilter('steps')}
                        className="ml-1 hover:text-indigo-900 dark:hover:text-indigo-100 rounded-full hover:bg-indigo-500/20 dark:hover:bg-indigo-800/50 p-0.5 transition-colors"
                    >
                        <X size={12} />
                    </button>
                </div>
            )}

            {/* CFG Tag */}
            {advancedFilters?.cfg && (
                <div className="flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-indigo-500/10 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-200 border border-indigo-500/20 dark:border-indigo-700/50 flex-shrink-0 animate-fade-in">
                    <Settings size={10} />
                    <span>CFG: {advancedFilters.cfg.min}-{advancedFilters.cfg.max}</span>
                    <button
                        onClick={() => removeAdvancedFilter('cfg')}
                        className="ml-1 hover:text-indigo-900 dark:hover:text-indigo-100 rounded-full hover:bg-indigo-500/20 dark:hover:bg-indigo-800/50 p-0.5 transition-colors"
                    >
                        <X size={12} />
                    </button>
                </div>
            )}

            {/* Date Tag */}
            {advancedFilters?.date && (
                 <div className="flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-indigo-500/10 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-200 border border-indigo-500/20 dark:border-indigo-700/50 flex-shrink-0 animate-fade-in">
                    <Calendar size={10} />
                    <span>
                        {advancedFilters.date.from || '...'} - {advancedFilters.date.to || '...'}
                    </span>
                    <button
                        onClick={() => removeAdvancedFilter('date')}
                        className="ml-1 hover:text-indigo-900 dark:hover:text-indigo-100 rounded-full hover:bg-indigo-500/20 dark:hover:bg-indigo-800/50 p-0.5 transition-colors"
                    >
                        <X size={12} />
                    </button>
                </div>
            )}

            {/* Model Tags - Blue */}
            {selectedModels.map((model) => (
                <div
                    key={`model-${model}`}
                    className="flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-blue-500/10 dark:bg-blue-900/40 text-blue-700 dark:text-blue-200 border border-blue-500/20 dark:border-blue-700/50 flex-shrink-0 animate-fade-in"
                    title="Model"
                >
                    <span className="truncate max-w-[150px]">{model || '(no model)'}</span>
                    <button
                        onClick={() => removeModel(model)}
                        className="ml-1 hover:text-blue-900 dark:hover:text-blue-100 rounded-full hover:bg-blue-500/20 dark:hover:bg-blue-800/50 p-0.5 transition-colors"
                    >
                        <X size={12} />
                    </button>
                </div>
            ))}

            {/* Base Model Tags — indigo, alongside Model's blue. The blank
                entry is the "not resolved" sentinel and says so. */}
            {selectedBaseModels.map((baseModel) => (
                <div
                    key={`base-model-${baseModel}`}
                    className="flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-indigo-500/10 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-200 border border-indigo-500/20 dark:border-indigo-700/50 flex-shrink-0 animate-fade-in"
                    title="Base model"
                >
                    <span className="truncate max-w-[150px]">{baseModel || 'Base model not resolved'}</span>
                    <button
                        onClick={() => removeBaseModel(baseModel)}
                        className="ml-1 hover:text-indigo-900 dark:hover:text-indigo-100 rounded-full hover:bg-indigo-500/20 dark:hover:bg-indigo-800/50 p-0.5 transition-colors"
                    >
                        <X size={12} />
                    </button>
                </div>
            ))}

            {/* LoRA Tags - Purple */}
            {selectedLoras.map((lora) => (
                <div
                    key={`lora-${lora}`}
                    className="flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-purple-500/10 dark:bg-purple-900/40 text-purple-700 dark:text-purple-200 border border-purple-500/20 dark:border-purple-700/50 flex-shrink-0 animate-fade-in"
                    title="LoRA"
                >
                    <span className="truncate max-w-[150px]">{lora}</span>
                    <button
                        onClick={() => removeLora(lora)}
                        className="ml-1 hover:text-purple-900 dark:hover:text-purple-100 rounded-full hover:bg-purple-500/20 dark:hover:bg-purple-800/50 p-0.5 transition-colors"
                    >
                        <X size={12} />
                    </button>
                </div>
            ))}

            {/* Scheduler Tags - Cyan/Teal */}
            {selectedSchedulers.map((scheduler) => (
                <div
                    key={`scheduler-${scheduler}`}
                    className="flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-teal-500/10 dark:bg-teal-900/40 text-teal-700 dark:text-teal-200 border border-teal-500/20 dark:border-teal-700/50 flex-shrink-0 animate-fade-in"
                    title="Scheduler"
                >
                    <span className="truncate max-w-[150px]">{scheduler}</span>
                    <button
                        onClick={() => removeScheduler(scheduler)}
                        className="ml-1 hover:text-teal-900 dark:hover:text-teal-100 rounded-full hover:bg-teal-500/20 dark:hover:bg-teal-800/50 p-0.5 transition-colors"
                    >
                        <X size={12} />
                    </button>
                </div>
            ))}

            {/* General Tags - Gray */}
            {selectedTags.map((tag) => (
                <div
                    key={`tag-${tag}`}
                    className="flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-gray-700/60 text-gray-300 border border-gray-600 flex-shrink-0 animate-fade-in"
                >
                    <span className="opacity-70">#</span>
                    <span className="truncate max-w-[150px]">{tag}</span>
                    <button
                        onClick={() => removeTag(tag)}
                        className="ml-1 hover:text-gray-50 rounded-full hover:bg-gray-600 p-0.5 transition-colors"
                    >
                        <X size={12} />
                    </button>
                </div>
            ))}
        </div>
    );
};

export default ActiveFilters;
