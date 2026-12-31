/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React from 'react';

interface ErrorBoundaryProps {
  variant?: 'canvas' | 'overlay';
  onDismiss?: () => void;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  isChunkError: boolean;
}

function isDynamicChunkError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    /chunk|dynamically imported module|importing a module script failed/i.test(msg)
  );
}

/**
 * Lightweight recovery boundary for `<FractalCanvas>` WebGPU initialization throws
 * and `React.lazy` post-deploy stale-chunk failures. Reuses existing Folio classes
 * so it adds zero custom CSS rules.
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, isChunkError: false };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { hasError: true, isChunkError: isDynamicChunkError(error) };
  }

  componentDidCatch(error: unknown): void {
    console.error('UI ErrorBoundary caught error:', error);
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleDismiss = () => {
    this.setState({ hasError: false, isChunkError: false });
    this.props.onDismiss?.();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const isOverlay = this.props.variant === 'overlay';
    const heading = this.state.isChunkError
      ? 'Update Available'
      : isOverlay
        ? 'Panel Unavailable'
        : 'Renderer Interrupted';
    const detail = this.state.isChunkError
      ? isOverlay
        ? 'A new version was deployed. Reload to load the latest panel.'
        : 'A new version was deployed. Reload to load the latest app.'
      : isOverlay
        ? 'This panel encountered an error. Close it or reload the page.'
        : 'Reload the page to restore WebGPU rendering.';

    if (isOverlay) {
      return (
        <div
          role="alert"
          data-testid="error-boundary-overlay"
          data-nosnippet=""
          className="fixed top-20 left-1/2 -translate-x-1/2 z-[60] max-w-[calc(100vw-2rem)] flex items-center gap-3 px-4 py-2.5 fd-surface-panel text-xs fd-ink"
        >
          <span>{detail}</span>
          <button
            type="button"
            onClick={this.handleReload}
            className="fd-focus fd-close-btn min-h-8 px-3 text-[11px] font-medium"
          >
            Reload
          </button>
          <button
            type="button"
            onClick={this.handleDismiss}
            aria-label="Dismiss error"
            className="fd-focus fd-close-btn min-h-8 px-2.5 text-[11px] fd-muted"
          >
            Close
          </button>
        </div>
      );
    }

    return (
      <div
        role="alertdialog"
        aria-modal="true"
        data-testid="error-boundary-canvas"
        data-nosnippet=""
        className="fixed inset-0 z-[60] flex items-center justify-center fd-backdrop p-4"
      >
        <div className="fd-surface-dialog px-8 py-7 flex flex-col items-center text-center max-w-sm w-full gap-3">
          <h2 className="font-serif text-2xl font-normal fd-ink">{heading}</h2>
          <p className="text-xs fd-muted">{detail}</p>
          <button
            type="button"
            onClick={this.handleReload}
            className="fd-focus fd-close-btn min-h-10 px-4 text-xs font-medium"
          >
            Reload Page
          </button>
        </div>
      </div>
    );
  }
}
