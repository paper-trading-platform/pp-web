import { CandlestickData, CandlestickSeries, createChart, UTCTimestamp } from 'lightweight-charts';
import type { ChartBar, ChartHandlers, ChartPort } from './chart';

// TradingView Lightweight Charts (Apache-2.0) behind the ChartPort. It draws on a canvas, so it is not run by the unit tests (jsdom
// has none); they use a fake ChartPort. This file only translates calls.

const LEFT_EDGE_BARS = 10; // ask for older bars when fewer than this many bars are to the left of the view

const candle = (b: ChartBar): CandlestickData<UTCTimestamp> => ({
  time: b.time as UTCTimestamp,
  open: b.open,
  high: b.high,
  low: b.low,
  close: b.close,
});

export function createLightweightChart(container: HTMLElement, handlers: ChartHandlers): ChartPort {
  const chart = createChart(container, {
    autoSize: true,
    timeScale: { timeVisible: true, secondsVisible: false },
  });
  const series = chart.addSeries(CandlestickSeries, {
    upColor: '#2e9e5b',
    downColor: '#d64545',
    wickUpColor: '#2e9e5b',
    wickDownColor: '#d64545',
    borderVisible: false,
  });
  let loaded: ChartBar[] = [];

  chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
    if (range && range.from < LEFT_EDGE_BARS) handlers.onReachLeftEdge();
  });

  return {
    setBars(bars) {
      loaded = [...bars];
      series.setData(loaded.map(candle));
      chart.timeScale().fitContent();
    },
    prependBars(bars) {
      if (bars.length === 0) return;
      const range = chart.timeScale().getVisibleLogicalRange();
      loaded = [...bars, ...loaded];
      series.setData(loaded.map(candle));
      // The new bars shift every logical index: move the view by the same amount so it stays on the same bars.
      if (range)
        chart
          .timeScale()
          .setVisibleLogicalRange({ from: range.from + bars.length, to: range.to + bars.length });
    },
    updateLast(bar) {
      const last = loaded[loaded.length - 1];
      if (last && last.time === bar.time) loaded[loaded.length - 1] = bar;
      else loaded.push(bar);
      series.update(candle(bar));
    },
    destroy() {
      chart.remove();
    },
  };
}
