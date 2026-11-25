/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { InteractionInstructions } from './InteractionInstructions';

describe('InteractionInstructions', () => {
  it('renders bare editorial serif header, specimen index caption, sliced badge, and drag fade', () => {
    const { rerender } = render(
      <InteractionInstructions isDragging={false} fractalType={0} slicerEnabled={false} />,
    );

    const h1 = screen.getByRole('heading', { level: 1, name: /Fractal Diver/i });
    expect(h1.className).toContain('font-serif');
    expect(h1.querySelector('em')?.textContent).toBe('Diver');
    // Logo emblem always lives inline in the same row alongside the Fractal Diver wordmark
    expect(h1.parentElement?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    const caption = screen.getByText('Mandelbulb').closest('p');
    expect(caption?.className).toContain('font-sans');
    expect(caption?.className).not.toContain('font-mono');
    expect(screen.getByText('01')).toBeInTheDocument();
    expect(screen.getByText('Mandelbulb')).toBeInTheDocument();
    expect(screen.queryByText('Sliced')).not.toBeInTheDocument();
    expect(h1.closest('header')?.className).toContain('opacity-100');

    rerender(
      <InteractionInstructions isDragging={true} fractalType={2} slicerEnabled={true} />,
    );

    expect(screen.getByText('03')).toBeInTheDocument();
    expect(screen.getByText('Julia Set')).toBeInTheDocument();
    expect(screen.getByText('Sliced')).toBeInTheDocument();
    expect(h1.closest('header')?.className).toContain('opacity-0');

    // Finite interior shows Inside; Apollonian shows Lattice (unsliced) or Sliced (never Inside)
    rerender(
      <InteractionInstructions isDragging={false} fractalType={0} slicerEnabled={false} isInside={true} />,
    );
    expect(screen.getByText('Inside')).toBeInTheDocument();

    rerender(
      <InteractionInstructions isDragging={false} fractalType={5} slicerEnabled={false} isInside={true} />,
    );
    expect(screen.getByText('06')).toBeInTheDocument();
    expect(screen.getByText('Apollonian')).toBeInTheDocument();
    expect(screen.getByText('Lattice')).toBeInTheDocument();
    expect(screen.queryByText('Inside')).not.toBeInTheDocument();

    rerender(
      <InteractionInstructions isDragging={false} fractalType={5} slicerEnabled={true} slicerAxis={2} isInside={true} />,
    );
    expect(screen.getByText('Sliced')).toBeInTheDocument();
    expect(screen.queryByText('Lattice')).not.toBeInTheDocument();

    // Camera-aligned View Peel (`slicerAxis === 3`) renders Peel badge, and Fly mode appends Fly badge
    rerender(
      <InteractionInstructions isDragging={false} fractalType={0} slicerEnabled={true} slicerAxis={3} flyMode={true} />,
    );
    expect(screen.getByText('Peel')).toBeInTheDocument();
    expect(screen.getByText('Fly')).toBeInTheDocument();
    expect(screen.queryByText('Sliced')).not.toBeInTheDocument();
  });
});
