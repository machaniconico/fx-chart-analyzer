import { describe, expect, it, vi } from 'vitest';
import {
  evaluateDatasetFreshness,
  evaluateDerivedFreshness,
  evaluateSourceHealth,
  runFreshnessGate,
  verifyDataPr,
} from './check-data-freshness.mjs';

const HOUR_MS = 3_600_000;
const NOW = Date.UTC(2026, 6, 10, 21, 0, 0); // fixed "now" for age assertions
const HEAD = 'a'.repeat(40);

const basePr = (overrides = {}) => ({
  number: 42,
  url: 'https://github.com/x/y/pull/42',
  state: 'OPEN',
  autoMergeRequest: { enabledAt: '2026-07-10T20:00:00Z' },
  headRefOid: HEAD,
  createdAt: new Date(NOW - HOUR_MS).toISOString(),
  ...overrides,
});

const baseHealth = (overrides = {}) => ({
  updatedAt: new Date(NOW).toISOString(),
  sources: { dukascopy: 14, 'yahoo-fallback': 10 },
  primaryOkThisRun: true,
  lastPrimarySuccessAt: new Date(NOW - HOUR_MS).toISOString(),
  ...overrides,
});

const baseDataset = (overrides = {}) => ({
  name: 'EURUSD/m15.json',
  pair: 'EURUSD',
  tf: 'm15',
  latestMs: NOW - HOUR_MS,
  ...overrides,
});

describe('evaluateDatasetFreshness per-dataset gate', () => {
  it('passes when every dataset is fresh and aligned with its peers', () => {
    const result = evaluateDatasetFreshness({
      datasets: [
        baseDataset(),
        baseDataset({ name: 'USDJPY/m15.json', pair: 'USDJPY' }),
      ],
      nowMs: NOW,
    });

    expect(result.failures).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('fails the one stale dataset even when another dataset is fresh', () => {
    const result = evaluateDatasetFreshness({
      datasets: [
        baseDataset(),
        baseDataset({
          name: 'USDJPY/m15.json',
          pair: 'USDJPY',
          latestMs: NOW - 100 * HOUR_MS,
        }),
      ],
      nowMs: NOW,
    });

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatch(/USDJPY\/m15\.json/);
  });

  it('fails every dataset when all datasets are stale', () => {
    const result = evaluateDatasetFreshness({
      datasets: [
        baseDataset({ latestMs: NOW - 100 * HOUR_MS }),
        baseDataset({
          name: 'USDJPY/m15.json',
          pair: 'USDJPY',
          latestMs: NOW - 100 * HOUR_MS,
        }),
      ],
      nowMs: NOW,
    });

    expect(result.failures).toHaveLength(2);
  });

  it('fails a dataset without a finite latest candle timestamp', () => {
    const result = evaluateDatasetFreshness({
      datasets: [baseDataset({ latestMs: null })],
      nowMs: NOW,
    });

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatch(/EURUSD\/m15\.json/);
  });

  it('fails when no datasets were found', () => {
    const result = evaluateDatasetFreshness({ datasets: [], nowMs: NOW });

    expect(result.failures).toHaveLength(1);
  });

  it('warns when one dataset trails a peer in the same timeframe by five hours', () => {
    const result = evaluateDatasetFreshness({
      datasets: [
        baseDataset(),
        baseDataset({
          name: 'USDJPY/m15.json',
          pair: 'USDJPY',
          latestMs: NOW - 6 * HOUR_MS,
        }),
      ],
      nowMs: NOW,
    });

    expect(result.failures).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/USDJPY\/m15\.json/);
  });

  it('compares peers only within the same timeframe', () => {
    const result = evaluateDatasetFreshness({
      datasets: [
        baseDataset({ latestMs: NOW - 0.2 * HOUR_MS }),
        baseDataset({
          name: 'USDJPY/m15.json',
          pair: 'USDJPY',
          latestMs: NOW - 0.2 * HOUR_MS,
        }),
        baseDataset({
          name: 'EURUSD/d1.json',
          tf: 'd1',
          latestMs: NOW - 47 * HOUR_MS,
        }),
        baseDataset({
          name: 'USDJPY/d1.json',
          pair: 'USDJPY',
          tf: 'd1',
          latestMs: NOW - 47 * HOUR_MS,
        }),
      ],
      nowMs: NOW,
    });

    expect(result.failures).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('warns for the ten lagging minute datasets from the production incident', () => {
    const pairs = ['EURUSD', 'USDJPY', 'GBPUSD', 'EURJPY', 'AUDJPY', 'GBPJPY'];
    const timeframes = ['m15', 'm30', 'h1', 'h4', 'd1'];
    const laggingPairs = new Set(pairs.slice(0, 5));
    const datasets = pairs.flatMap((pair) =>
      timeframes.map((tf) =>
        baseDataset({
          name: `${pair}/${tf}.json`,
          pair,
          tf,
          latestMs:
            laggingPairs.has(pair) && (tf === 'm15' || tf === 'm30')
              ? NOW - 23 * HOUR_MS
              : NOW - HOUR_MS,
        }),
      ),
    );

    const result = evaluateDatasetFreshness({ datasets, nowMs: NOW });

    expect(result.failures).toEqual([]);
    expect(result.warnings).toHaveLength(10);
    expect(result.warnings.every((warning) => /\/m(15|30)\.json/.test(warning))).toBe(true);
  });
});

describe('evaluateSourceHealth primary-source gate', () => {
  it('warns when health.json does not exist because fetch did not write it', () => {
    const result = evaluateSourceHealth({ health: null, nowMs: NOW });

    expect(result.level).toBe('warn');
    expect(result.message).toMatch(/not found.*fetch/i);
  });

  it('warns when health.json could not be parsed and includes the actual error', () => {
    const result = evaluateSourceHealth({
      health: null,
      healthReadError: 'Unexpected end of JSON input',
      nowMs: NOW,
    });

    expect(result.level).toBe('warn');
    expect(result.message).toMatch(/invalid.*Unexpected end of JSON input/i);
  });

  it('warns accurately when health.json contains the JSON literal null', () => {
    const result = evaluateSourceHealth({
      health: null,
      healthFileExists: true,
      nowMs: NOW,
    });

    expect(result.level).toBe('warn');
    expect(result.message).toMatch(/contains.*null/i);
  });

  it('passes when Dukascopy succeeded recently and in this run', () => {
    const result = evaluateSourceHealth({ health: baseHealth(), nowMs: NOW });

    expect(result.level).toBe('ok');
  });

  it('does not fail an old health.json without per-timeframe success history', () => {
    const result = evaluateSourceHealth({ health: baseHealth(), nowMs: NOW });

    expect(result.level).toBe('ok');
  });

  it('fails when one timeframe has no Dukascopy success for over 120 hours', () => {
    const result = evaluateSourceHealth({
      health: baseHealth({
        lastPrimarySuccessByTimeframe: {
          m15: new Date(NOW - 121 * HOUR_MS).toISOString(),
          m30: new Date(NOW - HOUR_MS).toISOString(),
          h1: new Date(NOW - HOUR_MS).toISOString(),
          h4: new Date(NOW - HOUR_MS).toISOString(),
          d1: new Date(NOW - HOUR_MS).toISOString(),
        },
      }),
      nowMs: NOW,
    });

    expect(result.level).toBe('fail');
    expect(result.message).toMatch(/m15/);
    expect(result.message).toMatch(/121\.0h/);
  });

  it('reports every stale timeframe while ignoring null and unknown values', () => {
    const result = evaluateSourceHealth({
      health: baseHealth({
        lastPrimarySuccessByTimeframe: {
          m15: new Date(NOW - 121 * HOUR_MS).toISOString(),
          m30: null,
          h1: 'not-a-date',
          h4: new Date(NOW - HOUR_MS).toISOString(),
          d1: new Date(NOW - 122 * HOUR_MS).toISOString(),
        },
      }),
      nowMs: NOW,
    });

    expect(result.level).toBe('fail');
    expect(result.message).toMatch(/m15/);
    expect(result.message).toMatch(/d1/);
  });

  it('allows a timeframe with no success during the first 120 tracking hours', () => {
    const result = evaluateSourceHealth({
      health: baseHealth({
        timeframeTrackingSince: new Date(NOW - 120 * HOUR_MS).toISOString(),
        lastPrimarySuccessByTimeframe: {
          m15: null,
          m30: new Date(NOW - HOUR_MS).toISOString(),
          h1: new Date(NOW - HOUR_MS).toISOString(),
          h4: new Date(NOW - HOUR_MS).toISOString(),
          d1: new Date(NOW - HOUR_MS).toISOString(),
        },
      }),
      nowMs: NOW,
    });

    expect(result.level).toBe('ok');
  });

  it('fails when a timeframe has never succeeded after over 120 tracking hours', () => {
    const result = evaluateSourceHealth({
      health: baseHealth({
        timeframeTrackingSince: new Date(NOW - 121 * HOUR_MS).toISOString(),
        lastPrimarySuccessByTimeframe: {
          m15: null,
          m30: new Date(NOW - HOUR_MS).toISOString(),
          h1: new Date(NOW - HOUR_MS).toISOString(),
          h4: new Date(NOW - HOUR_MS).toISOString(),
          d1: new Date(NOW - HOUR_MS).toISOString(),
        },
      }),
      nowMs: NOW,
    });

    expect(result.level).toBe('fail');
    expect(result.message).toMatch(/m15/);
    expect(result.message).toMatch(/never succeeded/i);
    expect(result.message).toMatch(/121\.0h/);
  });

  it('keeps skipping an unknown timeframe success in old health without tracking history', () => {
    const result = evaluateSourceHealth({
      health: baseHealth({
        lastPrimarySuccessByTimeframe: {
          m15: null,
          m30: new Date(NOW - HOUR_MS).toISOString(),
          h1: new Date(NOW - HOUR_MS).toISOString(),
          h4: new Date(NOW - HOUR_MS).toISOString(),
          d1: new Date(NOW - HOUR_MS).toISOString(),
        },
      }),
      nowMs: NOW,
    });

    expect(result.level).toBe('ok');
  });

  it('warns instead of failing when this run has no Dukascopy data but the last success is within the limit', () => {
    const result = evaluateSourceHealth({
      health: baseHealth({
        primaryOkThisRun: false,
        lastPrimarySuccessAt: new Date(NOW - 48 * HOUR_MS).toISOString(),
      }),
      nowMs: NOW,
    });

    expect(result.level).toBe('warn');
  });

  it('warns when health.json predates this run, before evaluating the 120-hour failure threshold', () => {
    const result = evaluateSourceHealth({
      health: baseHealth({
        updatedAt: new Date(NOW - 6 * HOUR_MS - 1).toISOString(),
        primaryOkThisRun: false,
        lastPrimarySuccessAt: new Date(NOW - 121 * HOUR_MS).toISOString(),
      }),
      nowMs: NOW,
    });

    expect(result.level).toBe('warn');
    expect(result.message).toMatch(/not.*this run/i);
  });

  // The gate must not fire on the gap a healthy run actually has: fetch writes health.json and the
  // gate reads it minutes later in the same job (0.1h observed in production).
  it('does not treat a health file written earlier in the same job as stale', () => {
    const result = evaluateSourceHealth({
      health: baseHealth({ updatedAt: new Date(NOW - 6 * HOUR_MS).toISOString() }),
      nowMs: NOW,
    });

    expect(result.level).toBe('ok');
  });

  it.each([
    ['missing', undefined],
    ['invalid', 'not-a-date'],
  ])('warns when updatedAt is %s', (_label, updatedAt) => {
    const health = baseHealth();
    if (updatedAt === undefined) {
      delete health.updatedAt;
    } else {
      health.updatedAt = updatedAt;
    }

    const result = evaluateSourceHealth({ health, nowMs: NOW });

    expect(result.level).toBe('warn');
    expect(result.message).toMatch(/updatedAt/i);
  });

  it.each([
    ['missing', undefined],
    ['a string', 'false'],
  ])('warns when primaryOkThisRun is %s instead of boolean', (_label, primaryOkThisRun) => {
    const health = baseHealth();
    if (primaryOkThisRun === undefined) {
      delete health.primaryOkThisRun;
    } else {
      health.primaryOkThisRun = primaryOkThisRun;
    }

    const result = evaluateSourceHealth({ health, nowMs: NOW });

    expect(result.level).toBe('warn');
    expect(result.message).toMatch(/primaryOkThisRun.*boolean/i);
  });

  it('fails when the last Dukascopy success is older than 120 hours and reports its age', () => {
    const result = evaluateSourceHealth({
      health: baseHealth({
        primaryOkThisRun: false,
        lastPrimarySuccessAt: new Date(NOW - 120.1 * HOUR_MS).toISOString(),
      }),
      nowMs: NOW,
    });

    expect(result.level).toBe('fail');
    expect(result.message).toMatch(/120\.1h/);
    expect(result.message).toMatch(/120h/);
  });

  it('warns when the last Dukascopy success is unknown', () => {
    const result = evaluateSourceHealth({
      health: baseHealth({ primaryOkThisRun: false, lastPrimarySuccessAt: null }),
      nowMs: NOW,
    });

    expect(result.level).toBe('warn');
  });

  it('warns when the last Dukascopy success cannot be parsed', () => {
    const result = evaluateSourceHealth({
      health: baseHealth({ primaryOkThisRun: false, lastPrimarySuccessAt: 'not-a-date' }),
      nowMs: NOW,
    });

    expect(result.level).toBe('warn');
  });

  it('does not fail exactly at the 120-hour boundary', () => {
    const result = evaluateSourceHealth({
      health: baseHealth({
        primaryOkThisRun: false,
        lastPrimarySuccessAt: new Date(NOW - 120 * HOUR_MS).toISOString(),
      }),
      nowMs: NOW,
    });

    expect(result.level).toBe('warn');
  });

  it('fails immediately after the 120-hour boundary', () => {
    const result = evaluateSourceHealth({
      health: baseHealth({
        primaryOkThisRun: false,
        lastPrimarySuccessAt: new Date(NOW - 120 * HOUR_MS - 1).toISOString(),
      }),
      nowMs: NOW,
    });

    expect(result.level).toBe('fail');
    expect(result.message).toMatch(/120\.0000003h/);
  });

  it('does not fail on Sunday after the last Dukascopy success on Friday', () => {
    const friday = Date.UTC(2026, 6, 10, 21, 0, 0);
    const sunday = Date.UTC(2026, 6, 12, 21, 0, 0);
    const result = evaluateSourceHealth({
      health: baseHealth({
        updatedAt: new Date(sunday).toISOString(),
        primaryOkThisRun: false,
        lastPrimarySuccessAt: new Date(friday).toISOString(),
      }),
      nowMs: sunday,
    });

    expect(result.level).toBe('warn');
  });
});

describe('verifyDataPr head-SHA + freshness gate', () => {
  it('passes an OPEN auto-merge PR whose head matches this run and is fresh', () => {
    const result = verifyDataPr({ pr: basePr(), headSha: HEAD, nowMs: NOW });
    expect(result.ok).toBe(true);
  });

  it('passes a MERGED PR whose head matches this run', () => {
    const result = verifyDataPr({ pr: basePr({ state: 'MERGED' }), headSha: HEAD, nowMs: NOW });
    expect(result.ok).toBe(true);
  });

  it('fails a MERGED PR from a prior run (head SHA does not match)', () => {
    // gh pr view falls back to yesterday's merged PR when nothing is open today.
    const result = verifyDataPr({
      pr: basePr({ state: 'MERGED', headRefOid: 'b'.repeat(40) }),
      headSha: HEAD,
      nowMs: NOW,
    });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/does not match this run/);
  });

  it('fails an OPEN PR whose head does not match this run', () => {
    const result = verifyDataPr({
      pr: basePr({ headRefOid: 'c'.repeat(40) }),
      headSha: HEAD,
      nowMs: NOW,
    });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/does not match this run/);
  });

  it('fails an OPEN PR matching this run but with auto-merge disabled', () => {
    const result = verifyDataPr({
      pr: basePr({ autoMergeRequest: null }),
      headSha: HEAD,
      nowMs: NOW,
    });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/auto-merge is NOT enabled/);
  });

  it('fails an OPEN auto-merge PR older than the age limit (stuck required check)', () => {
    const result = verifyDataPr({
      pr: basePr({ createdAt: new Date(NOW - 40 * HOUR_MS).toISOString() }),
      headSha: HEAD,
      nowMs: NOW,
    });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/stuck/);
  });

  it('accepts an OPEN auto-merge PR right at the age boundary', () => {
    const result = verifyDataPr({
      pr: basePr({ createdAt: new Date(NOW - 26 * HOUR_MS).toISOString() }),
      headSha: HEAD,
      nowMs: NOW,
    });
    expect(result.ok).toBe(true);
  });

  it('fails when the current HEAD sha cannot be determined', () => {
    const result = verifyDataPr({ pr: basePr(), headSha: null, nowMs: NOW });
    expect(result.ok).toBe(false);
  });

  it('fails when no PR was found for the branch', () => {
    const result = verifyDataPr({ pr: null, headSha: HEAD, nowMs: NOW });
    expect(result.ok).toBe(false);
  });
});

describe('evaluateDerivedFreshness continue-on-error gate', () => {
  const baseArtifact = (overrides = {}) => ({
    name: 'forward/results.json',
    timestampKey: 'computedAt',
    generatedMs: NOW - HOUR_MS,
    raw: new Date(NOW - HOUR_MS).toISOString(),
    readError: null,
    ...overrides,
  });

  it('passes when every artifact was regenerated by this run', () => {
    const result = evaluateDerivedFreshness({
      artifacts: [
        baseArtifact(),
        baseArtifact({ name: 'stats/scanner.json', timestampKey: 'generatedAt' }),
      ],
      nowMs: NOW,
    });

    expect(result.failures).toEqual([]);
    expect(result.summary).toContain('forward/results.json');
    expect(result.summary).toContain('stats/scanner.json');
  });

  it('fails when a generator step silently failed and left a stale artifact', () => {
    const result = evaluateDerivedFreshness({
      artifacts: [baseArtifact({ generatedMs: NOW - 30 * HOUR_MS })],
      nowMs: NOW,
    });

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toContain('forward/results.json');
    expect(result.failures[0]).toContain('was not regenerated this run');
    expect(result.failures[0]).toContain('continue-on-error');
  });

  it('fails when the artifact is missing entirely', () => {
    const result = evaluateDerivedFreshness({
      artifacts: [baseArtifact({ readError: 'file is missing', generatedMs: NaN, raw: null })],
      nowMs: NOW,
    });

    expect(result.failures).toEqual([
      'Derived artifact forward/results.json could not be read: file is missing.',
    ]);
  });

  it('fails when the timestamp field is absent or unparseable', () => {
    const result = evaluateDerivedFreshness({
      artifacts: [baseArtifact({ generatedMs: NaN, raw: undefined })],
      nowMs: NOW,
    });

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toContain('has no parseable computedAt');
  });

  it('honours the boundary exactly at the limit', () => {
    const atLimit = evaluateDerivedFreshness({
      artifacts: [baseArtifact({ generatedMs: NOW - 6 * HOUR_MS })],
      nowMs: NOW,
      limitHours: 6,
    });
    const pastLimit = evaluateDerivedFreshness({
      artifacts: [baseArtifact({ generatedMs: NOW - 6.1 * HOUR_MS })],
      nowMs: NOW,
      limitHours: 6,
    });

    expect(atLimit.failures).toEqual([]);
    expect(pastLimit.failures).toHaveLength(1);
  });
});

describe('freshness gate stages', () => {
  const makeChecks = () => ({
    readSourceHealthFn: vi.fn().mockResolvedValue({
      health: baseHealth(),
      healthFileExists: true,
      healthReadError: null,
    }),
    collectDatasetLatestFn: vi.fn().mockResolvedValue({
      datasets: [baseDataset({ name: 'EURUSD/h1.json', tf: 'h1' })],
      pairCount: 1,
    }),
    evaluateSourceHealthFn: vi.fn().mockReturnValue({ level: 'ok', message: 'health ok' }),
    evaluateDatasetFreshnessFn: vi.fn().mockReturnValue({
      failures: [],
      warnings: [],
      summary: 'datasets ok',
    }),
    collectDerivedArtifactsFn: vi.fn().mockResolvedValue([]),
    evaluateDerivedFreshnessFn: vi.fn().mockReturnValue({
      failures: [],
      summary: 'derived artifacts ok',
    }),
    checkDataPrFn: vi.fn().mockReturnValue({ ok: true, message: 'PR ok' }),
    log: vi.fn(),
    error: vi.fn(),
  });

  it('--stage=pre-commit runs only dataset and primary-source health checks', async () => {
    const checks = makeChecks();

    const exitCode = await runFreshnessGate({
      args: ['--stage=pre-commit'],
      env: { DATA_CHANGED: 'true' },
      nowMs: NOW,
      ...checks,
    });

    expect(exitCode).toBe(0);
    expect(checks.readSourceHealthFn).toHaveBeenCalledOnce();
    expect(checks.evaluateSourceHealthFn).toHaveBeenCalledOnce();
    expect(checks.collectDatasetLatestFn).toHaveBeenCalledWith({
      timeframes: ['m15', 'm30', 'h1', 'h4', 'd1'],
    });
    expect(checks.evaluateDatasetFreshnessFn).toHaveBeenCalledOnce();
    expect(checks.collectDerivedArtifactsFn).not.toHaveBeenCalled();
    expect(checks.evaluateDerivedFreshnessFn).not.toHaveBeenCalled();
    expect(checks.checkDataPrFn).not.toHaveBeenCalled();
  });

  it.each(['m15', 'm30'])('blocks stale %s before commit with the unchanged 96h limit', async (tf) => {
    const checks = makeChecks();
    const datasets = [
      baseDataset({ name: 'EURUSD/h1.json', tf: 'h1' }),
      baseDataset({ name: `EURUSD/${tf}.json`, tf, latestMs: NOW - 96.1 * HOUR_MS }),
    ];
    checks.collectDatasetLatestFn.mockImplementation(async ({ timeframes }) => ({
      datasets: datasets.filter((dataset) => timeframes.includes(dataset.tf)),
      pairCount: 1,
    }));
    const exitCode = await runFreshnessGate({
      args: ['--stage=pre-commit'],
      nowMs: NOW,
      ...checks,
      evaluateDatasetFreshnessFn: evaluateDatasetFreshness,
    });

    expect(exitCode).toBe(1);
    expect(checks.error).toHaveBeenCalledWith(expect.stringContaining(`Stale dataset EURUSD/${tf}.json`));
    expect(checks.error).toHaveBeenCalledWith(expect.stringContaining('96h freshness limit'));
    expect(checks.collectDerivedArtifactsFn).not.toHaveBeenCalled();
    expect(checks.checkDataPrFn).not.toHaveBeenCalled();
  });

  it('runs every legacy check when --stage is omitted', async () => {
    const checks = makeChecks();

    const exitCode = await runFreshnessGate({
      args: ['--data-changed'],
      env: {},
      nowMs: NOW,
      ...checks,
    });

    expect(exitCode).toBe(0);
    expect(checks.readSourceHealthFn).toHaveBeenCalledOnce();
    expect(checks.evaluateSourceHealthFn).toHaveBeenCalledOnce();
    expect(checks.collectDatasetLatestFn).toHaveBeenCalledWith();
    expect(checks.evaluateDatasetFreshnessFn).toHaveBeenCalledOnce();
    expect(checks.collectDerivedArtifactsFn).toHaveBeenCalledOnce();
    expect(checks.evaluateDerivedFreshnessFn).toHaveBeenCalledOnce();
    expect(checks.checkDataPrFn).toHaveBeenCalledOnce();
  });

  it('reports Twelve Data counts in source breakdown and passes primary-source health', async () => {
    const checks = makeChecks();
    const health = baseHealth({
      sources: { twelvedata: 30, dukascopy: 0, 'yahoo-fallback': 0 },
      primaryOkThisRun: true,
    });
    checks.readSourceHealthFn.mockResolvedValue({
      health,
      healthFileExists: true,
      healthReadError: null,
    });

    const exitCode = await runFreshnessGate({
      args: ['--stage=pre-commit'],
      nowMs: NOW,
      ...checks,
      evaluateSourceHealthFn: evaluateSourceHealth,
    });

    expect(exitCode).toBe(0);
    expect(checks.log).toHaveBeenCalledWith(expect.stringContaining('twelvedata=30'));
    expect(checks.log).toHaveBeenCalledWith(expect.stringContaining('Twelve Data last succeeded'));
  });
});
