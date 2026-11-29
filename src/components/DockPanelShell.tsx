/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React from 'react';
import { STOP_HUD_PROPS } from '../utils/theme';
import { Icon } from './Icons';

interface DockPanelShellProps {
  testId: string;
  kicker: string;
  title: string;
  widthClass?: string;
  panelClassName?: string;
  isOwnDrag?: boolean;
  isHiddenByOtherDrag?: boolean;
  fadeChrome?: boolean;
  headerActions?: React.ReactNode;
  onClose?: () => void;
  closeLabel: string;
  children: React.ReactNode;
}

/**
 * Shared Copperplate Folio dock panel wrapper providing `.fd-dock-panel-host.fd-panel-shell.fd-panel-scroll`,
 * mobile drag handle, double-hairline `.fd-panel-head`, and ghost-on-drag chrome dissolution.
 */
export const DockPanelShell: React.FC<DockPanelShellProps> = ({
  testId,
  kicker,
  title,
  widthClass = 'sm:w-[368px]',
  panelClassName,
  isOwnDrag = false,
  isHiddenByOtherDrag = false,
  fadeChrome = false,
  headerActions,
  onClose,
  closeLabel,
  children,
}) => {
  const chromeFadeClass = fadeChrome ? 'opacity-0 pointer-events-none' : 'opacity-100';

  return (
    <div
      data-testid={testId}
      {...STOP_HUD_PROPS}
      className={`fd-dock-panel-host fd-panel-shell fd-panel-scroll ${widthClass} ${panelClassName ?? ''} animate-in fade-in slide-in-from-bottom-4 ${
        isOwnDrag ? 'bg-transparent border-transparent fd-ghost-bg' : 'fd-surface-panel'
      } ${isHiddenByOtherDrag ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
    >
      <div aria-hidden="true" className={`fd-drag-handle sm:hidden ${chromeFadeClass}`} />

      <div className="flex flex-col gap-3">
        <div className={`fd-panel-head transition-opacity ${chromeFadeClass}`}>
          <div className="flex flex-col min-w-0">
            <span className="fd-kicker truncate">{kicker}</span>
            <span className="font-serif text-lg fd-ink leading-tight">{title}</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {headerActions}
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                aria-label={closeLabel}
                className="fd-focus fd-close-btn fd-close-sq"
              >
                <Icon name="close" size={14} />
              </button>
            )}
          </div>
        </div>

        {children}
      </div>
    </div>
  );
};
