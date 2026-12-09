import { AutoscaleInfo, CandlestickData, LineStyle, Time } from 'lightweight-charts';
import { useEffect, useMemo, useRef } from 'react';
import { createBaseChart } from '../lib/chart-rendering';
import type { Bar, Pair, Timeframe } from '../types';

/** createBaseChart に渡す高さ。styles.css の .recommendation-chart-area と揃えること。 */
export const recommendationChartHeight = 220;

/** カード内チャートの表示本数(全件だと潰れるため直近に絞る)。 */
export const recommendationChartBarLimit = 120;

export const recommendationPriceLineColors = {
  entry: '#8ab4ff',
  sl: '#ff5b78',
  tp: '#20c997',
} as const;

interface RecommendationChartProps {
  pair: Pair;
  timeframe: Timeframe;
  bars: Bar[];
  entryPrice?: number;
  slPrice?: number;
  tpPrice?: number;
}

const isFinitePrice = (value: number | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);

export function RecommendationChart({
  pair,
  timeframe,
  bars,
  entryPrice,
  slPrice,
  tpPrice,
}: RecommendationChartProps) {
  const chartRef = useRef<HTMLDivElement | null>(null);
  const visibleBars = useMemo(() => bars.slice(-recommendationChartBarLimit), [bars]);

  useEffect(() => {
    if (!chartRef.current || visibleBars.length === 0) {
      return;
    }

    const chart = createBaseChart(chartRef.current, recommendationChartHeight);
    const resizeObserver = new ResizeObserver((entries) => {
      const width = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (width > 0) {
        chart.applyOptions({ width });
      }
    });
    resizeObserver.observe(chartRef.current);

    const isJpyPair = pair.endsWith('JPY');
    const linePrices = [entryPrice, slPrice, tpPrice].filter(isFinitePrice);
    const candleSeries = chart.addCandlestickSeries({
      // SL/TP が直近レンジの外にあっても水平線が画面内に入るよう、価格線も自動スケールに含める。
      autoscaleInfoProvider: (original: () => AutoscaleInfo | null): AutoscaleInfo | null => {
        const info = original();
        if (!info?.priceRange || linePrices.length === 0) {
          return info;
        }
        return {
          ...info,
          priceRange: {
            minValue: Math.min(info.priceRange.minValue, ...linePrices),
            maxValue: Math.max(info.priceRange.maxValue, ...linePrices),
          },
        };
      },
      upColor: '#20c997',
      downColor: '#ff5b78',
      borderUpColor: '#20c997',
      borderDownColor: '#ff5b78',
      wickUpColor: '#20c997',
      wickDownColor: '#ff5b78',
      priceFormat: {
        type: 'price',
        precision: isJpyPair ? 3 : 5,
        minMove: isJpyPair ? 0.001 : 0.00001,
      },
    });
    candleSeries.setData(
      visibleBars.map<CandlestickData>((bar) => ({
        time: bar.t as Time,
        open: bar.o,
        high: bar.h,
        low: bar.l,
        close: bar.c,
      })),
    );

    const priceLines: Array<{ price: number | undefined; color: string; title: string; style: LineStyle }> = [
      { price: entryPrice, color: recommendationPriceLineColors.entry, title: 'Entry', style: LineStyle.Solid },
      { price: slPrice, color: recommendationPriceLineColors.sl, title: 'SL', style: LineStyle.Dashed },
      { price: tpPrice, color: recommendationPriceLineColors.tp, title: 'TP', style: LineStyle.Dashed },
    ];
    priceLines.forEach(({ price, color, title, style }) => {
      if (!isFinitePrice(price)) {
        return;
      }
      candleSeries.createPriceLine({
        price,
        color,
        lineWidth: 1,
        lineStyle: style,
        axisLabelVisible: true,
        lineVisible: true,
        title,
      });
    });

    chart.timeScale().fitContent();

    return () => {
      resizeObserver.disconnect();
      chart.remove();
    };
  }, [visibleBars, pair, timeframe, entryPrice, slPrice, tpPrice]);

  if (visibleBars.length === 0) {
    return null;
  }

  return (
    <div
      ref={chartRef}
      className="recommendation-chart-area"
      aria-label={`${pair} ${timeframe.toUpperCase()} 価格チャート`}
      role="img"
    />
  );
}
