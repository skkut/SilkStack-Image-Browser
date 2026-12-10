import React, { useEffect } from 'react';
import { CheckCircle2, X, XCircle, type LucideIcon } from 'lucide-react';

export type ToastTone = 'success' | 'danger';

interface ToastProps {
  message: string;
  onDismiss: () => void;
  duration?: number;
  /**
   * Colour and default icon. Success is the main window's library notice; the
   * viewer's action feedback also needs a red "removed" state.
   */
  tone?: ToastTone;
  /**
   * Overrides the tone's default icon when the message is about a specific
   * action — a star for a favourite toggle, a bin for a deletion.
   */
  icon?: LucideIcon;
}

/**
 * One card per tone. These are fixed dark surfaces (they sit over the viewer's
 * picture, not over the app's remapped grays), so the literals are the same
 * pair the main window's notification has always used.
 */
const TONE_STYLES = {
  success: {
    Icon: CheckCircle2,
    iconColor: 'text-green-400',
    card: 'bg-green-900/90 text-green-100 border-green-700/50',
    dismiss: 'hover:bg-green-800/50',
  },
  danger: {
    Icon: XCircle,
    iconColor: 'text-red-400',
    card: 'bg-red-900/90 text-red-100 border-red-700/50',
    dismiss: 'hover:bg-red-800/50',
  },
} as const;

const Toast: React.FC<ToastProps> = ({
  message,
  onDismiss,
  duration = 3000,
  tone = 'success',
  icon,
}) => {
  useEffect(() => {
    if (duration > 0) {
      const timer = setTimeout(() => {
        onDismiss();
      }, duration);

      return () => clearTimeout(timer);
    }
  }, [duration, onDismiss]);

  const toneStyle = TONE_STYLES[tone];
  const NoticeIcon = icon ?? toneStyle.Icon;

  return (
    <div className="fixed top-[calc(var(--header-height,44px)+12px)] right-4 z-50 animate-slide-in-right">
      <div
        role="status"
        aria-live="polite"
        data-tone={tone}
        className={`${toneStyle.card} backdrop-blur-sm px-4 py-3 rounded-lg shadow-lg flex items-center gap-3 min-w-[min(300px,calc(100vw_-_2rem))] max-w-[min(500px,calc(100vw_-_2rem))] border`}
      >
        <NoticeIcon
          className={`h-5 w-5 flex-shrink-0 ${toneStyle.iconColor}`}
          aria-hidden="true"
        />
        <span className="flex-1 text-sm">{message}</span>
        <button
          onClick={onDismiss}
          className={`p-1 ${toneStyle.dismiss} rounded transition-colors flex-shrink-0`}
          title="Dismiss"
          aria-label="Dismiss notification"
        >
          <X size={16} />
        </button>
      </div>
    </div>
  );
};

export default Toast;
