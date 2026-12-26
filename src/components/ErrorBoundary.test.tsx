/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './ErrorBoundary';

function Thrower({ message }: { message: string }): never {
  throw new Error(message);
}

describe('ErrorBoundary', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders full-stage recovery dialog for canvas renderer errors', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ErrorBoundary variant="canvas">
        <Thrower message="WebGPU init boom" />
      </ErrorBoundary>,
    );

    const dialog = screen.getByTestId('error-boundary-canvas');
    expect(dialog).toHaveAttribute('role', 'alertdialog');
    expect(screen.getByText('Renderer Interrupted')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /reload page/i })).toBeInTheDocument();
  });

  it('renders dismissible update alert for stale dynamic chunk failures in overlay variant', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const onDismiss = vi.fn();
    render(
      <ErrorBoundary variant="overlay" onDismiss={onDismiss}>
        <Thrower message="Failed to fetch dynamically imported module: /assets/DebugPanel-old.js" />
      </ErrorBoundary>,
    );

    const alert = screen.getByTestId('error-boundary-overlay');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(screen.getByText(/A new version was deployed/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /dismiss error/i }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
