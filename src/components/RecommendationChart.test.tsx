import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RecommendationChart, recommendationChartBarLimit } from './RecommendationChart';
import type { Bar } from '../types';

const makeBars = (count: number): Bar[] =>
  Array.from({ length: count }, (_, index) => ({
    t: 1_700_000_000 + index * 1800,
    o: 150 + index * 0.01,
    h: 150.05 + index * 0.01,
    l: 149.95 + index * 0.01,
    c: 150.02 + index * 0.01,
    v: 100,
  }));

describe('RecommendationChart', () => {
  it('renders nothing when bars are empty', () => {
    expect(renderToStaticMarkup(<RecommendationChart pair="USDJPY" timeframe="m30" bars={[]} />)).toBe('');
  });

  it('renders the chart container labelled with pair and timeframe', () => {
    const html = renderToStaticMarkup(
      <RecommendationChart
        pair="EURUSD"
        timeframe="h4"
        bars={makeBars(10)}
        entryPrice={1.08}
        slPrice={1.07}
        tpPrice={1.1}
      />,
    );
    expect(html).toContain('recommendation-chart-area');
    expect(html).toContain('EURUSD H4');
  });

  it('limits the displayed bars to a recent window', () => {
    expect(recommendationChartBarLimit).toBe(120);
  });
});
