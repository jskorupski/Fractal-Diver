/**
 * @license
 * SPDX-License-Identifier: MIT
 */

export type ClassValue = string | number | boolean | null | undefined;

/**
 * Joins conditional class names into a single space-delimited string.
 */
export function cn(...inputs: ClassValue[]): string {
  return inputs.filter((v) => typeof v === 'string' && v.length > 0).join(' ');
}
