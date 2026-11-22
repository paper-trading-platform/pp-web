import { InjectionToken } from '@angular/core';
import { createLightweightChart } from './lightweight-chart';

/** One candle for the chart library: UTC seconds and numbers. Numbers exist for drawing only (format.ts). */
export interface ChartBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface ChartHandlers {
  /** The user scrolled to the oldest bar that is loaded: older ones should be fetched. May be called many times in a row. */
  onReachLeftEdge(): void;
}

/** What the page needs from a chart. The real one wraps TradingView Lightweight Charts; tests use a fake. */
export interface ChartPort {
  /** Replaces all bars (oldest first). */
  setBars(bars: ChartBar[]): void;
  /** Adds older bars before the loaded ones, keeping what the user is looking at where it is. */
  prependBars(bars: ChartBar[]): void;
  /** Changes the newest bar (same time) or appends a newer one. */
  updateLast(bar: ChartBar): void;
  destroy(): void;
}

export type ChartFactory = (container: HTMLElement, handlers: ChartHandlers) => ChartPort;

export const CHART_FACTORY = new InjectionToken<ChartFactory>('CHART_FACTORY', {
  providedIn: 'root',
  factory: () => createLightweightChart,
});
