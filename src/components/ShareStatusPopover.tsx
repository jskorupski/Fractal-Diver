/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React from 'react';
import { Icon } from './Icons';

interface ShareStatusPopoverProps {
  copyAnnouncement: string;
  shareState: 'idle' | 'copied' | 'shared' | 'failed';
  fallbackShareUrl: string | null;
  fallbackShareInputRef: React.RefObject<HTMLInputElement | null>;
  onCloseFallbackShare: () => void;
}

/** Accessible live status bubble and manual copy fallback URL popover for view sharing. */
export const ShareStatusPopover: React.FC<ShareStatusPopoverProps> = ({
  copyAnnouncement,
  shareState,
  fallbackShareUrl,
  fallbackShareInputRef,
  onCloseFallbackShare,
}) => (
  <>
    <span role="status" className="sr-only">
      {copyAnnouncement}
    </span>
    {(copyAnnouncement || shareState !== 'idle') && (
      <span
        aria-hidden="true"
        data-testid="share-status-bubble"
        className={`fd-toast fd-surface-dock absolute top-full right-0 mt-2 ${
          copyAnnouncement ? 'opacity-100' : 'opacity-0'
        }`}
      >
        {copyAnnouncement}
      </span>
    )}

    {fallbackShareUrl && (
      <div
        data-testid="share-fallback-popover"
        className="absolute top-full right-0 mt-12 w-72 max-w-[calc(100vw-2rem)] p-2.5 fd-surface-panel flex items-center gap-2 z-40"
      >
        <input
          ref={fallbackShareInputRef}
          type="text"
          readOnly
          aria-label="Shareable view URL"
          value={fallbackShareUrl}
          onFocus={(e) => e.currentTarget.select()}
          className="fd-focus flex-1 min-w-0 fd-share-input border rounded-xs px-2 py-1.5 text-[11px] font-mono fd-accent-text"
        />
        <button
          type="button"
          onClick={onCloseFallbackShare}
          aria-label="Close share link"
          className="fd-focus fd-icon-btn w-11 h-11 sm:w-9 sm:h-9"
        >
          <Icon name="close" size={14} />
        </button>
      </div>
    )}
  </>
);
