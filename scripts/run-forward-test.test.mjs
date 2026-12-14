import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildCandidateMatrix,
  candidateMagicNumber,
  ENTRY_TYPE_PROFILES,
  TUNING_ENTRY_TYPES,
  TUNING_PAIRS,
} from './tune-virtual-strategies.mjs';
import {
  buildMonthlySummary,
  buildConfirmedHistoryDays,
  buildForwardArtifacts,
  buildObservationForwardArtifacts,
  buildStrategyReport,
  main,
  fingerprintStrategyDefinition,
  FORWARD_HISTORY_SCHEMA_VERSION,
  FORWARD_RESULTS_SCHEMA_VERSION,
  loadObservationStrategies,
  loadVirtualStrategies,
  SAR_MIN_STEP as FORWARD_SAR_MIN_STEP,
  knownEntryConditionTypes,
  mergeForwardHistory,
  observationHistoryPath,
  observationOutputPath,
  splitBarsByRegistration,
  TWO_YEARS_SECONDS,
} from './run-forward-test.mjs';
import { retiredStrategyLedgerKey, retireStrategy } from './retire-strategy.mjs';
import { SAR_MIN_STEP as INDICATOR_SAR_MIN_STEP } from '../src/lib/indicators';

// 採用EA数と観察候補数は「登録の正典」から導出する。生成物(results.json /
// observation-results.json)側でこれを決め打ちすると、淘汰・新規登録のたびに
// update-data.yml のインライン npm test が落ち、日次データ更新が止まる。
const countAdoptedStrategyFiles = async () => (await readdir(
  new URL('../strategies/virtual/', import.meta.url),
)).filter((filename) => filename.endsWith('.json')).length;

// 観察レーンの退役は台帳が正典。正典33件から台帳分を差し引いた集合が
// strategies/observation/ の現物と一致するはずで、退役のたびに件数を
// 書き換えなくても済むようにここから導出する。
const readRetiredObservationIds = async () => {
  const ledger = JSON.parse(await readFile(
    new URL('../public/data/forward/observation-retired.json', import.meta.url),
    'utf8',
  ));
  return new Set(Object.values(ledger.strategies).map((entry) => entry.strategyId));
};

const observationExpectationId = ([entryType, pair, timeframe]) =>
  `obs-${entryType.toLowerCase()}-${pair.toLowerCase()}-${timeframe}-v1`;

const registeredAt = 1782996300;
const UTC_DAY_SECONDS = 24 * 60 * 60;

const bar = (time) => ({
  t: time,
  o: 100,
  h: 101,
  l: 99,
  c: 100,
  v: 1000,
});

const strategy = {
  meta: {
    id: 'virtual-test-v1',
    name: '仮想テスト',
    version: 1,
    pair: 'USDJPY',
    timeframe: 'h1',
    registeredAt,
  },
  id: 'virtual-test-v1',
  name: '仮想テスト',
  direction: 'long',
  entryDirections: ['long', 'short'],
  entryConditions: [
    {
      type: 'maCross',
      fastType: 'ema',
      fastPeriod: 10,
      slowType: 'ema',
      slowPeriod: 20,
    },
  ],
  exit: {
    stopLossPips: 10,
    takeProfitPips: 20,
    trailingStopPips: null,
    closeOnOppositeSignal: false,
  },
  sessionFilter: {
    enabled: false,
    start: '00:00',
    end: '23:59',
    serverUtcOffsetMinutes: 0,
  },
  newsFilter: {
    enabled: false,
    blockMinutes: 30,
  },
  lotSize: 0.1,
  moneyManagement: {
    initialBalanceYen: 1_000_000,
    lotSizingMode: 'fixedRisk',
    fixedLot: 0.1,
    riskPercent: 1,
    maxLot: 100,
  },
  magicNumber: 1,
};

const selectionEvidence = {
  adoptedAt: '2026-08-18',
  reportId: 'selection-report-v1',
  candidatePool: 108,
  passedCount: 27,
  inSampleRank: 2,
  optimization: {
    netProfitYen: 269980,
    profitFactor: 1.2,
    tradeCount: 171,
  },
  validation: {
    netProfitYen: 117940,
    profitFactor: 1.24,
  },
  quarterlyStability: {
    positive: 4,
    total: 4,
  },
  reservations: ['採用時点の留保'],
};

const observationExpectations = [
  ['envelope', 'USDJPY', 'h1', 170, 40, null, 20],
  ['envelope', 'GBPUSD', 'h1', 80, 120, null, 20],
  ['envelope', 'AUDJPY', 'h4', 20, 80, null, 20],
  ['stochCross', 'EURJPY', 'h1', 80, 80, null, 20],
  ['ao', 'USDJPY', 'h1', 35, 220, null, 20],
  ['ao', 'USDJPY', 'h4', 35, 200, null, 20],
  ['ao', 'EURUSD', 'h1', 65, 280, null, 20],
  ['ao', 'EURUSD', 'h4', 35, 180, null, 20],
  ['ao', 'GBPJPY', 'h4', 170, 40, null, 20],
  ['ao', 'EURJPY', 'h4', 110, 160, null, 20],
  ['cciBreak', 'GBPUSD', 'h1', 75, 105, null, 20],
  ['adxTrend', 'EURUSD', 'h4', 95, 220, null, 20],
  ['adxTrend', 'GBPJPY', 'h1', 50, 200, null, 20],
  ['adxTrend', 'EURJPY', 'h1', 65, 200, null, 20],
  ['adxTrend', 'AUDJPY', 'h4', 35, 220, null, 20],
  ['parabolicSar', 'USDJPY', 'h4', 50, 220, null, 20],
  ['parabolicSar', 'GBPUSD', 'h1', 20, 140, null, 20],
  ['parabolicSar', 'GBPUSD', 'h4', 110, 220, null, 20],
  ['parabolicSar', 'AUDJPY', 'h4', 50, 180, null, 20],
  ['momentum', 'USDJPY', 'h1', 50, 120, null, 20],
  ['momentum', 'EURUSD', 'h4', 80, 180, null, 20],
  ['momentum', 'EURJPY', 'h4', 35, 120, null, 20],
  ['momentum', 'AUDJPY', 'h4', 95, 40, null, 20],
  ['rvi', 'GBPJPY', 'h4', 65, 80, null, 20],
  ['rvi', 'GBPUSD', 'h4', 35, 160, null, 20],
  ['demarker', 'USDJPY', 'h1', 65, 140, null, 20],
  ['demarker', 'USDJPY', 'h4', 50, 220, null, 20],
  ['maCross', 'AUDJPY', 'h1', 32, 78, null, 20],
  ['alligator', 'USDJPY', 'h4', 20, 100, null, 19],
  ['alligator', 'EURUSD', 'h1', 35, 160, null, 19],
  ['alligator', 'GBPJPY', 'h1', 20, 160, null, 19],
  ['alligator', 'GBPUSD', 'h1', 20, 100, 25, 19],
  ['alligator', 'GBPUSD', 'h4', 20, 100, 25, 19],
];

// state型(parabolicSarState / alligatorState)は正典レポートに存在しない別ランの
// 出典なので、正典33件の表とは分けて固定する。id は型名の綴りが正典系と異なるため
// 導出せず逐語で書く。列は [id, entryType, pair, timeframe, SL, TP, TR, cooldown, reportId]。
const STATE_ENTRY_SAR_REPORT_ID = 'tune-virtual-strategies-2026-09-14T06-03-31-827Z';
const STATE_ENTRY_ALLIGATOR_REPORT_ID = 'tune-virtual-strategies-2026-09-14T06-03-32-877Z';
const stateEntryObservationExpectations = [
  ['obs-sarstate-usdjpy-h4-v1', 'parabolicSarState', 'USDJPY', 'h4', 35, 140, null, 0, STATE_ENTRY_SAR_REPORT_ID],
  ['obs-sarstate-eurusd-h4-v1', 'parabolicSarState', 'EURUSD', 'h4', 20, 160, null, 3, STATE_ENTRY_SAR_REPORT_ID],
  ['obs-sarstate-gbpusd-h4-v1', 'parabolicSarState', 'GBPUSD', 'h4', 20, 220, null, 3, STATE_ENTRY_SAR_REPORT_ID],
  ['obs-sarstate-audjpy-h4-v1', 'parabolicSarState', 'AUDJPY', 'h4', 20, 60, null, 3, STATE_ENTRY_SAR_REPORT_ID],
  ['obs-alligatorstate-eurusd-h4-v1', 'alligatorState', 'EURUSD', 'h4', 50, 220, 25, 3, STATE_ENTRY_ALLIGATOR_REPORT_ID],
  ['obs-alligatorstate-audjpy-h1-v1', 'alligatorState', 'AUDJPY', 'h1', 35, 60, null, 3, STATE_ENTRY_ALLIGATOR_REPORT_ID],
];

// 補充Phase1(2026-12-12登録4件)。出典レポートは
// tune-virtual-strategies-2026-12-12T10-32-18-742Z、証拠は evidence/ に固定。
const REPLENISHMENT_PHASE1_REPORT_ID = 'tune-virtual-strategies-2026-12-12T10-32-18-742Z';
const replenishmentPhase1Expectations = [
  ['obs-alligatorstate-audjpy-h4-v1', 'alligatorState', 'AUDJPY', 'h4', 110, 220, null, 0, REPLENISHMENT_PHASE1_REPORT_ID],
  ['obs-macross-eurjpy-h1-v1', 'maCross', 'EURJPY', 'h1', 32, 126, null, 0, REPLENISHMENT_PHASE1_REPORT_ID],
  ['obs-donchianbreak-eurjpy-h1-v1', 'donchianBreak', 'EURJPY', 'h1', 32, 150, null, 0, REPLENISHMENT_PHASE1_REPORT_ID],
  ['obs-keltnerbreak-eurusd-h1-v1', 'keltnerBreak', 'EURUSD', 'h1', 75, 105, null, 0, REPLENISHMENT_PHASE1_REPORT_ID],
];

const emptyBacktestResult = (bars) => ({
  pair: 'USDJPY',
  spreadPips: 0.9,
  moneyManagement: strategy.moneyManagement,
  conversionNote: '',
  winRate: 0,
  profitFactor: 0,
  maxDrawdownPips: 0,
  maxDrawdownYen: 0,
  maxDrawdownPct: 0,
  tradeCount: 0,
  netPips: 0,
  netProfitYen: 0,
  grossProfitPips: 0,
  grossLossPips: 0,
  grossProfitYen: 0,
  grossLossYen: 0,
  riskRewardRatio: 0,
  averageWinYen: 0,
  averageLossYen: 0,
  maxConsecutiveWins: 0,
  maxConsecutiveLosses: 0,
  trades: [],
  equityCurve: bars.map((item) => ({
    time: item.t,
    equityPips: 0,
    drawdownPips: 0,
    equityYen: 1_000_000,
    netProfitYen: 0,
    drawdownYen: 0,
    drawdownPct: 0,
  })),
});

describe('forward test runner', () => {
  it('registers the canonical 33 observation candidates minus retirees without changing the seven-EA lane', async () => {
    const observations = await loadObservationStrategies();
    const retiredObservationIds = await readRetiredObservationIds();
    const activeExpectations = observationExpectations.filter(
      (expectation) => !retiredObservationIds.has(observationExpectationId(expectation)),
    );
    const virtual = await loadVirtualStrategies(new URL('../strategies/virtual/', import.meta.url).pathname);
    // reports/ is gitignored, so the canonical tuning report only exists on
    // machines that ran the tuning locally — it is absent in CI. The verbatim
    // report reconciliation below is a local-only deepening; every assertion
    // against committed assets runs unconditionally in all environments.
    let report = null;
    try {
      report = JSON.parse(await readFile(
        new URL('../reports/tune-virtual-strategies-2026-08-18T22-32-23-991Z.json', import.meta.url),
        'utf8',
      ));
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        throw error;
      }
    }

    // 正典33件+state型6件は不変。現物はそれぞれ退役台帳分を差し引いた件数になる。
    expect(observationExpectations).toHaveLength(33);
    expect(stateEntryObservationExpectations).toHaveLength(6);
    const activeStateEntryExpectations = stateEntryObservationExpectations.filter(
      ([id]) => !retiredObservationIds.has(id),
    );
    const activeReplenishmentPhase1Expectations = replenishmentPhase1Expectations.filter(
      ([id]) => !retiredObservationIds.has(id),
    );
    const expectedObservationCount = activeExpectations.length
      + activeStateEntryExpectations.length
      + activeReplenishmentPhase1Expectations.length;
    expect(observations).toHaveLength(expectedObservationCount);
    expect(virtual).toHaveLength(await countAdoptedStrategyFiles());
    expect(new Set(observations.map((item) => item.meta.id)).size)
      .toBe(expectedObservationCount);
    expect(new Set(observations.map((item) => item.meta.id))).toEqual(new Set([
      ...activeExpectations.map(observationExpectationId),
      ...activeStateEntryExpectations.map(([id]) => id),
      ...activeReplenishmentPhase1Expectations.map(([id]) => id),
    ]));
    expect(observations.some((item) => retiredObservationIds.has(item.meta.id))).toBe(false);

    for (const [entryType, pair, timeframe, stopLossPips, takeProfitPips, trailingStopPips, sourceEntry] of activeExpectations) {
      const id = `obs-${entryType.toLowerCase()}-${pair.toLowerCase()}-${timeframe}-v1`;
      const observation = observations.find((item) => item.meta.id === id);

      expect(observation).toBeDefined();
      expect(observation.description).toContain('観察候補(未採用)');
      expect(observation.description).toContain(`エントリ(${sourceEntry})`);
      expect(observation.description).toContain('tune-virtual-strategies-2026-08-18T22-32-23-991Z');
      expect(observation.entryConditions).toEqual([ENTRY_TYPE_PROFILES[entryType].entryCondition]);
      expect(observation.exit).toMatchObject({
        stopLossPips,
        takeProfitPips,
        trailingStopPips,
      });
      expect(observation.sessionFilter.enabled).toBe(false);
      expect(observation.selectionEvidence.reportId)
        .toBe('tune-virtual-strategies-2026-08-18T22-32-23-991Z');
      expect(observation.selectionEvidence.inSampleRank).toBeGreaterThanOrEqual(1);
      expect(observation.selectionEvidence.inSampleRank)
        .toBeLessThanOrEqual(observation.selectionEvidence.candidatePool);
      expect(Object.hasOwn(observation.selectionEvidence, 'passedCount')).toBe(false);

      if (report) {
        const canonical = report.candidates.find((item) =>
          item.entryType === entryType && item.pair === pair && item.timeframe === timeframe);
        expect(canonical?.status).toBe('passed');
        expect(canonical?.selectedCandidate).toBeDefined();
        expect(observation.sessionFilter).toEqual(canonical.selectedCandidate.sessionFilter);
        expect(observation.selectionEvidence).toMatchObject({
          candidatePool: canonical.combinations.length,
          inSampleRank: canonical.selectedCandidate.rank,
          optimization: {
            netProfitYen: canonical.selectedCandidate.optimizationMetrics.netProfitYen,
            profitFactor: canonical.selectedCandidate.optimizationMetrics.profitFactor,
            tradeCount: canonical.selectedCandidate.optimizationMetrics.tradeCount,
          },
          validation: {
            netProfitYen: canonical.selectedCandidate.validationMetrics.netProfitYen,
            profitFactor: canonical.selectedCandidate.validationMetrics.profitFactor,
          },
          quarterlyStability: {
            positive: canonical.selectedCandidate.quarterlyStability.positiveSegmentCount,
            total: canonical.selectedCandidate.quarterlyStability.segmentCount,
          },
        });
      }
    }
  });

  it('registers the six state-entry observation candidates against the 2026-09-14 extracts', async () => {
    const observations = await loadObservationStrategies();
    const retiredObservationIds = await readRetiredObservationIds();
    const activeStateEntryExpectations = stateEntryObservationExpectations.filter(
      ([id]) => !retiredObservationIds.has(id),
    );
    const extracts = new Map();
    for (const reportId of [STATE_ENTRY_SAR_REPORT_ID, STATE_ENTRY_ALLIGATOR_REPORT_ID]) {
      extracts.set(reportId, JSON.parse(await readFile(
        new URL(`../evidence/${reportId}.selected.json`, import.meta.url),
        'utf8',
      )));
    }

    const registeredAtValues = new Set();
    for (const [
      id, entryType, pair, timeframe, stopLossPips, takeProfitPips, trailingStopPips,
      reentryCooldownBars, reportId,
    ] of activeStateEntryExpectations) {
      const observation = observations.find((item) => item.meta.id === id);

      expect(observation, `missing observation ${id}`).toBeDefined();
      expect(observation.meta.pair).toBe(pair);
      expect(observation.meta.timeframe).toBe(timeframe);
      expect(observation.description).toContain('観察候補(未採用)');
      expect(observation.description).toContain('エントリ 2026-09-14 (2)');
      expect(observation.description).toContain(reportId);
      expect(observation.entryConditions).toEqual([ENTRY_TYPE_PROFILES[entryType].entryCondition]);
      expect(observation.exit).toMatchObject({
        stopLossPips,
        takeProfitPips,
        trailingStopPips,
        closeOnOppositeSignal: true,
      });
      // クールダウン0は省略と等価。0のときはキーを持たない。
      expect(Object.hasOwn(observation.exit, 'reentryCooldownBars'))
        .toBe(reentryCooldownBars > 0);
      expect(observation.exit.reentryCooldownBars ?? 0).toBe(reentryCooldownBars);
      expect(observation.sessionFilter.enabled).toBe(false);
      expect(observation.selectionEvidence.reportId).toBe(reportId);
      expect(observation.selectionEvidence.adoptedAt).toBe('2026-09-14');
      expect(observation.selectionEvidence.candidatePool).toBe(280);
      registeredAtValues.add(observation.meta.registeredAt);

      const candidate = extracts.get(reportId).candidates.find((item) => (
        item.entryType === entryType && item.pair === pair && item.timeframe === timeframe
      ));
      expect(candidate?.status).toBe('passed');
      expect(candidate.combinationCount).toBe(280);
      expect(observation.sessionFilter).toEqual(candidate.selectedCandidate.sessionFilter);
      expect(candidate.selectedCandidate.parameters).toEqual({
        stopLossPips,
        takeProfitPips,
        trailingStopPips,
        reentryCooldownBars,
      });
      expect(observation.selectionEvidence).toMatchObject({
        inSampleRank: candidate.selectedCandidate.rank,
        optimization: {
          netProfitYen: candidate.selectedCandidate.optimizationMetrics.netProfitYen,
          profitFactor: candidate.selectedCandidate.optimizationMetrics.profitFactor,
          tradeCount: candidate.selectedCandidate.optimizationMetrics.tradeCount,
        },
        validation: {
          netProfitYen: candidate.selectedCandidate.validationMetrics.netProfitYen,
          profitFactor: candidate.selectedCandidate.validationMetrics.profitFactor,
        },
        quarterlyStability: {
          positive: candidate.selectedCandidate.quarterlyStability.positiveSegmentCount,
          total: candidate.selectedCandidate.quarterlyStability.segmentCount,
        },
      });
    }

    // 6件は同一T0で登録する(判定プロトコルの起点を揃えるため)。
    expect(registeredAtValues.size).toBe(1);
  });

  it('uses candidateMagicNumber values uniquely across every adopted EA and observation candidate', async () => {
    const virtual = await loadVirtualStrategies(new URL('../strategies/virtual/', import.meta.url).pathname);
    const observations = await loadObservationStrategies();
    const allStrategies = [...virtual, ...observations];
    const magicNumbers = allStrategies.map((item) => item.magicNumber);

    expect(new Set(magicNumbers).size).toBe(allStrategies.length);
    for (const observation of observations) {
      const entryType = observation.entryConditions[0].type;
      expect(observation.magicNumber).toBe(
        candidateMagicNumber(
          TUNING_PAIRS.indexOf(observation.meta.pair),
          TUNING_ENTRY_TYPES.indexOf(entryType),
          ENTRY_TYPE_PROFILES[entryType].timeframes.indexOf(observation.meta.timeframe),
        ),
      );
    }
  });

  it('keeps observation output files separate from the seven-EA results file', async () => {
    const observationResults = JSON.parse(await readFile(observationOutputPath, 'utf8'));
    const observationHistory = JSON.parse(await readFile(observationHistoryPath, 'utf8'));
    const existingResults = JSON.parse(await readFile(
      new URL('../public/data/forward/results.json', import.meta.url),
      'utf8',
    ));

    const observationDefinitions = await loadObservationStrategies();

    expect(observationResults.schemaVersion).toBe(FORWARD_RESULTS_SCHEMA_VERSION);
    expect(observationResults.strategies).toHaveLength(observationDefinitions.length);
    expect(observationHistory.schemaVersion).toBe(FORWARD_HISTORY_SCHEMA_VERSION);
    // 履歴は監査証跡として退役済み候補の行を残す。結果 ⊆ 履歴 であり、
    // 履歴 = 結果 ∪ 観察レーン退役台帳 になっていることを確認する。
    const historyIds = Object.keys(observationHistory.strategies);
    const resultIds = observationResults.strategies.map((item) => item.meta.id);
    const retiredObservationIds = await readRetiredObservationIds();
    expect(resultIds.every((id) => historyIds.includes(id))).toBe(true);
    expect(new Set(historyIds))
      .toEqual(new Set([...resultIds, ...retiredObservationIds]));
    expect(existingResults.schemaVersion).toBe(FORWARD_RESULTS_SCHEMA_VERSION);
    expect(existingResults.strategies).toHaveLength(await countAdoptedStrategyFiles());
    expect(existingResults.strategies.some((item) => item.meta.id.startsWith('obs-'))).toBe(false);
    expect(observationResults.strategies.every((item) => item.meta.id.startsWith('obs-'))).toBe(true);

    const definitionsById = new Map(
      observationDefinitions.map((item) => [item.meta.id, item]),
    );
    expect(observationResults.strategies.every((item) => {
      const definition = definitionsById.get(item.meta.id);
      return definition !== undefined
        && item.stopLossPips === definition.exit.stopLossPips
        && item.takeProfitPips === definition.exit.takeProfitPips
        && item.trailingStopPips === (definition.exit.trailingStopPips ?? null);
    })).toBe(true);
    expect(existingResults.strategies.every((item) => (
      !Object.hasOwn(item, 'stopLossPips')
      && !Object.hasOwn(item, 'takeProfitPips')
      && !Object.hasOwn(item, 'trailingStopPips')
    ))).toBe(true);
  });

  it('validates observation ids and adopted-EA collisions before evaluation', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'fx-observation-id-validation-test-'));
    const observationDirectory = path.join(root, 'strategies/observation');
    const adoptedDirectory = path.join(root, 'strategies/virtual');
    const writeJson = async (filePath, payload) => {
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    };
    const makeStrategy = (id) => JSON.parse(JSON.stringify({
      ...strategy,
      meta: { ...strategy.meta, id, name: id },
      id,
      name: id,
    }));

    try {
      await mkdir(adoptedDirectory, { recursive: true });
      await writeJson(
        path.join(observationDirectory, 'invalid-id.json'),
        makeStrategy('virtual-looking-v1'),
      );
      await expect(loadObservationStrategies(observationDirectory, {
        adoptedStrategiesDirectory: adoptedDirectory,
      })).rejects.toThrow(/must start with obs-/);

      await rm(observationDirectory, { recursive: true, force: true });
      await writeJson(
        path.join(observationDirectory, 'collision.json'),
        makeStrategy('obs-collision-v1'),
      );
      await writeJson(
        path.join(adoptedDirectory, 'adopted.json'),
        makeStrategy('obs-collision-v1'),
      );
      await expect(loadObservationStrategies(observationDirectory, {
        adoptedStrategiesDirectory: adoptedDirectory,
      })).rejects.toThrow(/collides with an adopted EA id/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('persists seven-EA artifacts before containing an observation failure', async () => {
    const runBacktest = vi.fn();
    const cleanup = vi.fn();
    const virtualHistory = { schemaVersion: 1, strategies: {} };
    const emptyHistory = { schemaVersion: 1, strategies: {} };
    const virtualIds = [];
    const events = [];
    const buildVirtual = vi.fn(async (options) => {
      expect(options.runBacktest).toBe(runBacktest);
      expect(options.strategiesDirectory).toBeUndefined();
      const strategies = await loadVirtualStrategies();
      virtualIds.push(...strategies.map((item) => item.meta.id));
      for (const item of strategies) {
        virtualHistory.strategies[item.meta.id] = {
          meta: item.meta,
          days: {},
        };
      }
      return {
        results: { strategies: strategies.map((item) => ({ meta: item.meta })) },
        history: virtualHistory,
        rebaselined: [],
      };
    });
    const observationError = new Error('observation definition failure');
    const buildObservation = vi.fn(async () => {
      events.push('build-observation');
      throw observationError;
    });
    const writes = vi.fn(async (filePath) => {
      if (filePath.endsWith('/forward/results.json')) {
        events.push('write-virtual-results');
      }
      if (filePath.endsWith('/forward/observation-results.json')) {
        events.push('write-observation-results');
      }
    });
    const error = vi.fn();

    await main({
      loadBacktestEngine: async () => ({ runBacktest, cleanup }),
      buildForwardArtifacts: buildVirtual,
      buildObservationForwardArtifacts: buildObservation,
      readForwardHistory: async () => emptyHistory,
      readObservationForwardHistory: async () => emptyHistory,
      writeJsonAtomically: writes,
      log: vi.fn(),
      warn: vi.fn(),
      error,
    });

    expect(virtualIds).toHaveLength(await countAdoptedStrategyFiles());
    expect(virtualIds.every((id) => !id.startsWith('obs-'))).toBe(true);
    expect(events.indexOf('write-virtual-results')).toBeGreaterThanOrEqual(0);
    expect(events.indexOf('write-virtual-results')).toBeLessThan(
      events.indexOf('build-observation'),
    );
    expect(error).toHaveBeenCalledWith(
      'Observation forward-test failed; adopted forward artifacts were preserved:',
      observationError,
    );
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it('appends observation confirmed days with the same immutable history rules', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'fx-observation-history-test-'));
    const observationDirectory = path.join(root, 'strategies/observation');
    // Hermetic adopted dir: without this, loadObservationStrategies falls back to
    // the real strategies/virtual and couples this tmpdir test to production JSONs.
    const adoptedDirectory = path.join(root, 'strategies/virtual');
    await mkdir(adoptedDirectory, { recursive: true });
    const observationStrategy = JSON.parse(JSON.stringify({
      ...strategy,
      meta: {
        ...strategy.meta,
        id: 'obs-history-test-v1',
        name: 'Observation history test',
        registeredAt: 1_700_000_000,
      },
      id: 'obs-history-test-v1',
      name: 'Observation history test',
    }));
    const writeJson = async (filePath, payload) => {
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    };
    const emptyLedger = { schemaVersion: 1, strategies: {} };
    const bars = (lastDay) => Array.from(
      { length: lastDay + 1 },
      (_, index) => bar(1_700_000_000 + (index * UTC_DAY_SECONDS)),
    );
    const build = (existingHistory, lastDay) => buildObservationForwardArtifacts({
      computedAt: '2026-08-19T00:00:00.000Z',
      existingHistory,
      strategiesDirectory: observationDirectory,
      adoptedStrategiesDirectory: adoptedDirectory,
      loadBarsFor: async () => bars(lastDay),
      runBacktest: emptyBacktestResult,
      evaluateRetirement: () => ({ status: 'active', reason: 'observation test' }),
      retiredLedger: emptyLedger,
    });

    try {
      await writeJson(
        path.join(observationDirectory, `${observationStrategy.meta.id}.json`),
        observationStrategy,
      );
      const first = await build(undefined, 2);
      const firstDays = first.history.strategies[observationStrategy.meta.id].days;
      expect(Object.keys(firstDays)).toEqual(['2023-11-14', '2023-11-15']);
      expect(first.results.strategies).toHaveLength(1);
      expect(first.results.strategies[0]).toMatchObject({
        stopLossPips: observationStrategy.exit.stopLossPips,
        takeProfitPips: observationStrategy.exit.takeProfitPips,
        trailingStopPips: observationStrategy.exit.trailingStopPips,
      });

      const second = await build(first.history, 3);
      const secondDays = second.history.strategies[observationStrategy.meta.id].days;
      expect(Object.keys(secondDays)).toEqual(['2023-11-14', '2023-11-15', '2023-11-16']);
      expect(secondDays['2023-11-14']).toEqual(firstDays['2023-11-14']);
      expect(second.rebaselined).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps the plain-Node SAR step literal aligned with the indicator policy', () => {
    // run-forward-test.mjs cannot import TypeScript in its plain-Node workflow;
    // this guard prevents its validation floor from drifting from indicators.ts.
    expect(FORWARD_SAR_MIN_STEP).toBe(INDICATOR_SAR_MIN_STEP);
    // 方針ピン: 両者が同時に動いても意図的な変更としてここで一度止める
    // (生成側と検証側が同一定数由来のため、絶対値の固定がここ以外に無い)。
    expect(INDICATOR_SAR_MIN_STEP).toBe(0.02);
  });

  it('validates state conditions and optional cooldown through the forward runner', () => {
    for (const entryType of ['parabolicSarState', 'alligatorState']) {
      const target = buildCandidateMatrix().find((candidate) => candidate.entryType === entryType);
      const report = (candidate) => buildStrategyReport({ strategy: candidate, bars: [], usdJpyBars: [], runBacktest: emptyBacktestResult });
      expect(() => report(target.strategy)).not.toThrow();
      for (const reentryCooldownBars of [0, 3]) {
        expect(() => report({ ...target.strategy, exit: { ...target.strategy.exit, reentryCooldownBars } })).not.toThrow();
      }
      for (const reentryCooldownBars of [-1, 0.5, NaN, Infinity, null]) {
        expect(() => report({ ...target.strategy, exit: { ...target.strategy.exit, reentryCooldownBars } })).toThrow(/reentryCooldownBars must be a non-negative integer/);
      }
      const condition = { ...target.strategy.entryConditions[0], ...(entryType === 'parabolicSarState' ? { step: 0 } : { jawShift: -1 }) };
      expect(() => report({ ...target.strategy, entryConditions: [condition] })).toThrow(entryType === 'parabolicSarState' ? /step/ : /jawShift/);
    }
  });

  it('exports a frozen entry condition type registry', () => {
    expect(Array.isArray(knownEntryConditionTypes)).toBe(true);
    expect(Object.isFrozen(knownEntryConditionTypes)).toBe(true);
    expect(() => knownEntryConditionTypes.push('unexpected')).toThrow(TypeError);
    expect(knownEntryConditionTypes).toEqual([
      'maCross',
      'rsi',
      'demarker',
      'bollinger',
      'macdCross',
      'ichimokuCross',
      'donchianBreak',
      'stochastic',
      'stochCross',
      'keltnerBreak',
      'cciBreak',
      'adxTrend',
      'parabolicSar',
      'momentum',
      'ao',
      'rvi',
      'envelope',
      'alligator',
      'parabolicSarState',
      'alligatorState',
    ]);
  });

  it('filters forward bars to registeredAt or later', () => {
    const bars = [
      bar(registeredAt - TWO_YEARS_SECONDS - 60),
      bar(registeredAt - 60),
      bar(registeredAt),
      bar(registeredAt + 60),
    ];

    const split = splitBarsByRegistration(bars, registeredAt);

    expect(split.forwardBars.map((item) => item.t)).toEqual([registeredAt, registeredAt + 60]);
    expect(split.referenceBars.map((item) => item.t)).toEqual([registeredAt - 60]);
  });

  it('does not pass pre-registration bars into the forward backtest', () => {
    const calls = [];
    const report = buildStrategyReport({
      strategy,
      bars: [bar(registeredAt - 60), bar(registeredAt), bar(registeredAt + 60)],
      usdJpyBars: [bar(registeredAt - 30), bar(registeredAt + 30)],
      runBacktest: (bars) => {
        calls.push(bars);
        return emptyBacktestResult(bars);
      },
    });

    expect(calls[0].every((item) => item.t >= registeredAt)).toBe(true);
    expect(calls[1].every((item) => item.t < registeredAt)).toBe(true);
    expect(report.barsEvaluated).toBe(2);
    expect(report.historyCandidate.strategyFingerprint).toBe(
      fingerprintStrategyDefinition(strategy),
    );
  });

  it('keeps the expected zero-trade schema', () => {
    const report = buildStrategyReport({
      strategy,
      bars: [bar(registeredAt - 60)],
      usdJpyBars: [bar(registeredAt - 60)],
      runBacktest: emptyBacktestResult,
    });

    expect(report).toMatchObject({
      meta: strategy.meta,
      forward: {
        metrics: {
          tradeCount: 0,
          winRate: 0,
          netProfitYen: 0,
          maxDrawdownYen: 0,
        },
        trades: [],
        equityCurve: [],
      },
      barsEvaluated: 0,
    });
  });

  it('passes validated selection evidence through to each result strategy', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'fx-forward-selection-evidence-test-'));
    const virtualDirectory = path.join(root, 'strategies/virtual');
    try {
      await mkdir(virtualDirectory, { recursive: true });
      await writeFile(
        path.join(virtualDirectory, `${strategy.meta.id}.json`),
        `${JSON.stringify({ ...strategy, selectionEvidence }, null, 2)}\n`,
        'utf8',
      );

      const artifacts = await buildForwardArtifacts({
        strategiesDirectory: virtualDirectory,
        loadBarsFor: async () => [bar(registeredAt), bar(registeredAt + 60)],
        runBacktest: emptyBacktestResult,
        evaluateRetirement: () => ({ status: 'active', reason: 'test' }),
        retiredLedger: { schemaVersion: 1, strategies: {} },
      });

      expect(artifacts.results.strategies).toHaveLength(1);
      expect(artifacts.results.strategies[0].selectionEvidence).toEqual(selectionEvidence);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps legacy strategies without selection evidence unchanged', () => {
    const report = buildStrategyReport({
      strategy,
      bars: [bar(registeredAt)],
      usdJpyBars: [bar(registeredAt)],
      runBacktest: emptyBacktestResult,
    });

    expect(Object.hasOwn(report, 'selectionEvidence')).toBe(false);
  });

  it.each([
    {
      name: 'non-object evidence',
      selectionEvidence: null,
      expected: /selectionEvidence must be an object/,
    },
    {
      name: 'wrong report id type',
      selectionEvidence: { ...selectionEvidence, reportId: 123 },
      expected: /selectionEvidence\.reportId must be a non-empty string/,
    },
    {
      name: 'wrong report label type',
      selectionEvidence: { ...selectionEvidence, reportLabel: 123 },
      expected: /selectionEvidence\.reportLabel must be a non-empty string/,
    },
    {
      name: 'wrong passed count type',
      selectionEvidence: { ...selectionEvidence, passedCount: '27' },
      expected: /selectionEvidence\.passedCount must be a non-negative integer/,
    },
    {
      name: 'passed count exceeds candidate pool',
      selectionEvidence: { ...selectionEvidence, passedCount: 109 },
      expected: /selectionEvidence\.passedCount must be a non-negative integer not greater than candidatePool/,
    },
    {
      name: 'in-sample rank exceeds passed count',
      selectionEvidence: { ...selectionEvidence, passedCount: 1, inSampleRank: 2 },
      expected: /selectionEvidence\.inSampleRank cannot exceed passedCount/,
    },
    {
      name: 'wrong optimization trade count type',
      selectionEvidence: {
        ...selectionEvidence,
        optimization: { ...selectionEvidence.optimization, tradeCount: '171' },
      },
      expected: /selectionEvidence\.optimization\.tradeCount must be a non-negative integer/,
    },
  ])('throws for malformed selection evidence: $name', ({ selectionEvidence: invalid, expected }) => {
    expect(() => buildStrategyReport({
      strategy: { ...strategy, selectionEvidence: invalid },
      bars: [bar(registeredAt)],
      usdJpyBars: [bar(registeredAt)],
      runBacktest: emptyBacktestResult,
    })).toThrow(expected);
  });

  it('keeps selection evidence without the optional passed count valid', () => {
    const { passedCount: _passedCount, ...legacyEvidence } = selectionEvidence;

    expect(() => buildStrategyReport({
      strategy: { ...strategy, selectionEvidence: legacyEvidence },
      bars: [bar(registeredAt)],
      usdJpyBars: [bar(registeredAt)],
      runBacktest: emptyBacktestResult,
    })).not.toThrow();
  });

  it('accepts boundary passed counts (zero without rank, equal to candidate pool)', () => {
    const { inSampleRank: _rank, ...noRankEvidence } = selectionEvidence;
    for (const evidence of [
      { ...noRankEvidence, rankNote: '合格ゼロ回のラン(境界検証用)', passedCount: 0 },
      { ...selectionEvidence, passedCount: selectionEvidence.candidatePool },
    ]) {
      expect(() => buildStrategyReport({
        strategy: { ...strategy, selectionEvidence: evidence },
        bars: [bar(registeredAt)],
        usdJpyBars: [bar(registeredAt)],
        runBacktest: emptyBacktestResult,
      })).not.toThrow();
    }
  });

  it('rejects invalid virtual strategy JSON before running backtests', () => {
    const cases = [
      {
        id: 'invalid-stop-v1',
        patch: {
          exit: {
            ...strategy.exit,
            stopLossPips: 0,
          },
        },
        expected: /invalid-stop-v1: exit\.stopLossPips must be a positive finite number/,
      },
      {
        id: 'invalid-take-v1',
        patch: {
          exit: {
            ...strategy.exit,
            takeProfitPips: null,
          },
        },
        expected: /invalid-take-v1: exit\.takeProfitPips must be a positive finite number/,
      },
      {
        id: 'invalid-empty-conditions-v1',
        patch: {
          entryConditions: [],
        },
        expected: /invalid-empty-conditions-v1: entryConditions must be a non-empty array/,
      },
      {
        id: 'invalid-condition-type-v1',
        patch: {
          entryConditions: [
            {
              type: 'macd',
            },
          ],
        },
        expected: /invalid-condition-type-v1: entryConditions\[0\]\.type must be one of maCross, rsi, demarker, bollinger, macdCross, ichimokuCross, donchianBreak, stochastic, stochCross, keltnerBreak, cciBreak, adxTrend, parabolicSar, momentum, ao, rvi, envelope, alligator/,
      },
    ];

    for (const { id, patch, expected } of cases) {
      const invalidStrategy = JSON.parse(JSON.stringify({
        ...strategy,
        ...patch,
        meta: {
          ...strategy.meta,
          id,
        },
        id,
      }));

      expect(() =>
        buildStrategyReport({
          strategy: invalidStrategy,
          bars: [bar(registeredAt)],
          usdJpyBars: [bar(registeredAt)],
          runBacktest: emptyBacktestResult,
        }),
      ).toThrow(expected);
    }
  });

  it.each([
    ['donchianBreak', { type: 'donchianBreak', period: 20 }],
    [
      'ichimokuCross',
      {
        type: 'ichimokuCross',
        conversionPeriod: 9,
        basePeriod: 26,
        spanBPeriod: 52,
        displacement: 26,
        requireCloudFilter: true,
      },
    ],
    [
      'stochastic',
      {
        type: 'stochastic',
        kPeriod: 14,
        dPeriod: 3,
        smoothing: 3,
        threshold: 20,
        comparison: 'crossAbove',
      },
    ],
    ['stochCross', { type: 'stochCross', kPeriod: 14, dPeriod: 3, smoothing: 3 }],
    [
      'keltnerBreak',
      {
        type: 'keltnerBreak',
        emaPeriod: 20,
        atrPeriod: 10,
        multiplier: 2,
      },
    ],
    ['cciBreak', { type: 'cciBreak', period: 14, level: 100 }],
    ['adxTrend', { type: 'adxTrend', period: 14, threshold: 25 }],
    ['parabolicSar', { type: 'parabolicSar', step: 0.02, maximum: 0.2 }],
    ['momentum', { type: 'momentum', period: 14 }],
    ['ao', { type: 'ao', fastPeriod: 5, slowPeriod: 34 }],
    ['rvi', { type: 'rvi', period: 10 }],
    ['demarker', { type: 'demarker', period: 14, threshold: 0.3, comparison: 'below' }],
    ['envelope', { type: 'envelope', period: 14, deviation: 0.1 }],
    [
      'alligator',
      {
        type: 'alligator',
        jawPeriod: 13,
        teethPeriod: 8,
        lipsPeriod: 5,
        jawShift: 8,
        teethShift: 5,
        lipsShift: 3,
      },
    ],
  ])('accepts %s entry conditions in virtual strategies', (entryType, entryCondition) => {
    const candidate = JSON.parse(JSON.stringify(strategy));
    candidate.meta.id = `virtual-${entryType}-v1`;
    candidate.meta.name = `${entryType} test`;
    candidate.id = candidate.meta.id;
    candidate.name = candidate.meta.name;
    candidate.entryConditions = [entryCondition];

    expect(() => buildStrategyReport({
      strategy: candidate,
      bars: [bar(registeredAt)],
      usdJpyBars: [bar(registeredAt)],
      runBacktest: emptyBacktestResult,
    })).not.toThrow();
  });

  it('accepts every generated tuning candidate', () => {
    const candidates = buildCandidateMatrix();

    // 正確な件数は tune-virtual-strategies.test.mjs が所有(二重管理を避け、ここでは非空のみ)
    expect(candidates.length).toBeGreaterThan(0);
    for (const { strategy: candidate } of candidates) {
      expect(() => buildStrategyReport({
        strategy: candidate,
        bars: [bar(candidate.meta.registeredAt)],
        usdJpyBars: [bar(candidate.meta.registeredAt)],
        runBacktest: emptyBacktestResult,
      })).not.toThrow();
    }
  });

  it('accepts the standard Ichimoku cloud displacement configuration', () => {
    const candidate = JSON.parse(JSON.stringify(strategy));
    candidate.entryConditions = [{
      type: 'ichimokuCross',
      conversionPeriod: 9,
      basePeriod: 26,
      spanBPeriod: 52,
      displacement: 26,
      requireCloudFilter: true,
    }];

    expect(() => buildStrategyReport({
      strategy: candidate,
      bars: [bar(registeredAt)],
      usdJpyBars: [bar(registeredAt)],
      runBacktest: emptyBacktestResult,
    })).not.toThrow();
  });

  const validEntryConditionCases = [
    [
      'maCross',
      {
        type: 'maCross',
        fastType: 'ema',
        fastPeriod: 10,
        slowType: 'sma',
        slowPeriod: 20,
      },
    ],
    ['rsi', { type: 'rsi', period: 14, threshold: 30, comparison: 'below' }],
    ['demarker', { type: 'demarker', period: 14, threshold: 0.3, comparison: 'below' }],
    [
      'bollinger',
      { type: 'bollinger', period: 20, multiplier: 2, mode: 'break', band: 'upper' },
    ],
    ['macdCross', { type: 'macdCross', fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 }],
    [
      'ichimokuCross',
      {
        type: 'ichimokuCross',
        conversionPeriod: 9,
        basePeriod: 26,
        spanBPeriod: 52,
        displacement: 26,
        requireCloudFilter: true,
      },
    ],
    ['donchianBreak', { type: 'donchianBreak', period: 20 }],
    [
      'stochastic',
      {
        type: 'stochastic',
        kPeriod: 14,
        dPeriod: 3,
        smoothing: 3,
        threshold: 20,
        comparison: 'crossAbove',
      },
    ],
    ['stochCross', { type: 'stochCross', kPeriod: 14, dPeriod: 3, smoothing: 3 }],
    ['keltnerBreak', { type: 'keltnerBreak', emaPeriod: 20, atrPeriod: 10, multiplier: 2 }],
    ['cciBreak', { type: 'cciBreak', period: 14, level: 100 }],
    ['adxTrend', { type: 'adxTrend', period: 14, threshold: 25 }],
    ['parabolicSar', { type: 'parabolicSar', step: 0.02, maximum: 0.2 }],
    ['momentum', { type: 'momentum', period: 14 }],
    ['ao', { type: 'ao', fastPeriod: 5, slowPeriod: 34 }],
    ['rvi', { type: 'rvi', period: 10 }],
    ['envelope', { type: 'envelope', period: 14, deviation: 0.1 }],
  ];

  it.each(validEntryConditionCases)('accepts every %s condition with valid parameters', (entryType, entryCondition) => {
    const candidate = JSON.parse(JSON.stringify(strategy));
    candidate.meta.id = `valid-${entryType}-v1`;
    candidate.meta.name = `${entryType} valid test`;
    candidate.id = candidate.meta.id;
    candidate.name = candidate.meta.name;
    candidate.entryConditions = [entryCondition];

    expect(() => buildStrategyReport({
      strategy: candidate,
      bars: [bar(registeredAt)],
      usdJpyBars: [bar(registeredAt)],
      runBacktest: emptyBacktestResult,
    })).not.toThrow();
  });

  it('accepts a stochastic overbought threshold on the RSI 0-100 scale', () => {
    const candidate = JSON.parse(JSON.stringify(strategy));
    candidate.entryConditions = [{
      type: 'stochastic',
      kPeriod: 14,
      dPeriod: 3,
      smoothing: 3,
      threshold: 80,
      comparison: 'above',
    }];

    expect(() => buildStrategyReport({
      strategy: candidate,
      bars: [bar(registeredAt)],
      usdJpyBars: [bar(registeredAt)],
      runBacktest: emptyBacktestResult,
    })).not.toThrow();
  });

  it.each([
    [
      'maCross',
      {
        type: 'maCross',
        fastType: 'ema',
        fastPeriod: 20,
        slowType: 'sma',
        slowPeriod: 20,
      },
      /entryConditions\[0\]\.fastPeriod must be smaller than slowPeriod/,
    ],
    [
      'rsi',
      { type: 'rsi', period: 14, comparison: 'below' },
      /entryConditions\[0\]\.threshold must be a finite number greater than 0 and less than 100/,
    ],
    [
      'stochCross (K registration floor)',
      { type: 'stochCross', kPeriod: 1, dPeriod: 3, smoothing: 3 },
      /entryConditions\[0\]\.kPeriod must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'stochCross (K registration ceiling)',
      { type: 'stochCross', kPeriod: 1001, dPeriod: 3, smoothing: 3 },
      /entryConditions\[0\]\.kPeriod must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'stochCross (D registration floor)',
      { type: 'stochCross', kPeriod: 2, dPeriod: 1, smoothing: 3 },
      /entryConditions\[0\]\.dPeriod must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'stochCross (D registration ceiling)',
      { type: 'stochCross', kPeriod: 2, dPeriod: 1001, smoothing: 3 },
      /entryConditions\[0\]\.dPeriod must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'stochCross (smoothing non-integer)',
      { type: 'stochCross', kPeriod: 2, dPeriod: 2, smoothing: 1.5 },
      /entryConditions\[0\]\.smoothing must be a positive integer/,
    ],
    [
      'demarker (threshold floor)',
      { type: 'demarker', period: 14, threshold: 0, comparison: 'below' },
      /entryConditions\[0\]\.threshold must be a finite number greater than 0 and less than 1/,
    ],
    [
      'demarker (threshold ceiling)',
      { type: 'demarker', period: 14, threshold: 1, comparison: 'below' },
      /entryConditions\[0\]\.threshold must be a finite number greater than 0 and less than 1/,
    ],
    [
      'demarker (non-finite threshold)',
      { type: 'demarker', period: 14, threshold: Number.NaN, comparison: 'below' },
      /entryConditions\[0\]\.threshold must be a finite number greater than 0 and less than 1/,
    ],
    [
      'demarker (comparison)',
      { type: 'demarker', period: 14, threshold: 0.3, comparison: 'invalid' },
      /entryConditions\[0\]\.comparison must be one of below, above, crossBelow, crossAbove/,
    ],
    [
      'bollinger',
      { type: 'bollinger', period: 20, multiplier: 0, mode: 'break', band: 'upper' },
      /entryConditions\[0\]\.multiplier must be a positive finite number/,
    ],
    [
      'macdCross',
      { type: 'macdCross', fastPeriod: 26, slowPeriod: 26, signalPeriod: 9 },
      /entryConditions\[0\]\.fastPeriod must be smaller than slowPeriod/,
    ],
    [
      'ichimokuCross',
      {
        type: 'ichimokuCross',
        conversionPeriod: 9,
        basePeriod: 26,
        spanBPeriod: 52,
        requireCloudFilter: true,
      },
      /entryConditions\[0\]\.displacement must be a positive integer/,
    ],
    [
      'ichimokuCross (cloud displacement mismatch)',
      {
        type: 'ichimokuCross',
        conversionPeriod: 9,
        basePeriod: 26,
        spanBPeriod: 52,
        displacement: 30,
        requireCloudFilter: true,
      },
      /entryConditions\[0\]\.displacement must equal basePeriod when requireCloudFilter is true/,
    ],
    [
      'donchianBreak',
      { type: 'donchianBreak', period: -1 },
      /entryConditions\[0\]\.period must be a positive integer/,
    ],
    [
      'stochastic',
      {
        type: 'stochastic',
        kPeriod: 14,
        dPeriod: 3,
        smoothing: 3,
        threshold: 0,
        comparison: 'crossAbove',
      },
      /entryConditions\[0\]\.threshold must be a finite number greater than 0 and less than 100/,
    ],
    [
      'stochastic',
      {
        type: 'stochastic',
        kPeriod: 14,
        dPeriod: 3,
        smoothing: 3,
        threshold: 100,
        comparison: 'above',
      },
      /entryConditions\[0\]\.threshold must be a finite number greater than 0 and less than 100/,
    ],
    [
      'keltnerBreak',
      { type: 'keltnerBreak', emaPeriod: 20, atrPeriod: 10, multiplier: 0 },
      /entryConditions\[0\]\.multiplier must be a positive finite number/,
    ],
    [
      'cciBreak',
      { type: 'cciBreak', period: 14, level: 0 },
      /entryConditions\[0\]\.level must be a positive finite number/,
    ],
    [
      'cciBreak (degenerate period)',
      { type: 'cciBreak', period: 1, level: 100 },
      /entryConditions\[0\]\.period must be a positive integer greater than or equal to 2/,
    ],
    [
      'adxTrend',
      { type: 'adxTrend', period: 14, threshold: 0 },
      /entryConditions\[0\]\.threshold must be a finite number greater than 0 and less than 100/,
    ],
    [
      'adxTrend (upper threshold)',
      { type: 'adxTrend', period: 14, threshold: 100 },
      /entryConditions\[0\]\.threshold must be a finite number greater than 0 and less than 100/,
    ],
    [
      'adxTrend (degenerate period)',
      { type: 'adxTrend', period: 1, threshold: 25 },
      /entryConditions\[0\]\.period must be a positive integer greater than or equal to 2/,
    ],
    [
      'parabolicSar (step floor)',
      { type: 'parabolicSar', step: 0.01, maximum: 0.2 },
      /entryConditions\[0\]\.step must be a finite number greater than or equal to 0\.02 and less than 1/,
    ],
    [
      'parabolicSar (step upper bound)',
      { type: 'parabolicSar', step: 1, maximum: 1 },
      /entryConditions\[0\]\.step must be a finite number greater than or equal to 0\.02 and less than 1/,
    ],
    [
      'parabolicSar (non-finite step)',
      { type: 'parabolicSar', step: Number.NaN, maximum: 0.2 },
      /entryConditions\[0\]\.step must be a finite number greater than or equal to 0\.02 and less than 1/,
    ],
    [
      'parabolicSar (maximum relation)',
      { type: 'parabolicSar', step: 0.2, maximum: 0.1 },
      /entryConditions\[0\]\.maximum must be a finite number greater than or equal to step and less than 1/,
    ],
    [
      'parabolicSar (maximum upper bound)',
      { type: 'parabolicSar', step: 0.2, maximum: 1 },
      /entryConditions\[0\]\.maximum must be a finite number greater than or equal to step and less than 1/,
    ],
    [
      'parabolicSar (non-finite maximum)',
      { type: 'parabolicSar', step: 0.02, maximum: Number.POSITIVE_INFINITY },
      /entryConditions\[0\]\.maximum must be a finite number greater than or equal to step and less than 1/,
    ],
    [
      'momentum (registration floor)',
      { type: 'momentum', period: 1 },
      /entryConditions\[0\]\.period must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'momentum (registration ceiling)',
      { type: 'momentum', period: 1001 },
      /entryConditions\[0\]\.period must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'momentum (non-integer)',
      { type: 'momentum', period: 14.5 },
      /entryConditions\[0\]\.period must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'ao (fast registration floor)',
      { type: 'ao', fastPeriod: 1, slowPeriod: 3 },
      /entryConditions\[0\]\.fastPeriod must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'ao (slow registration floor)',
      { type: 'ao', fastPeriod: 2, slowPeriod: 1 },
      /entryConditions\[0\]\.slowPeriod must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'ao (fast registration ceiling)',
      { type: 'ao', fastPeriod: 1001, slowPeriod: 1002 },
      /entryConditions\[0\]\.fastPeriod must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'ao (slow registration ceiling)',
      { type: 'ao', fastPeriod: 999, slowPeriod: 1001 },
      /entryConditions\[0\]\.slowPeriod must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'ao (non-integer)',
      { type: 'ao', fastPeriod: 2.5, slowPeriod: 3 },
      /entryConditions\[0\]\.fastPeriod must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'ao (equal periods)',
      { type: 'ao', fastPeriod: 2, slowPeriod: 2 },
      /entryConditions\[0\]\.fastPeriod must be smaller than slowPeriod/,
    ],
    [
      'ao (reversed periods)',
      { type: 'ao', fastPeriod: 3, slowPeriod: 2 },
      /entryConditions\[0\]\.fastPeriod must be smaller than slowPeriod/,
    ],
    [
      'rvi (registration floor)',
      { type: 'rvi', period: 1 },
      /entryConditions\[0\]\.period must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'rvi (registration ceiling)',
      { type: 'rvi', period: 1001 },
      /entryConditions\[0\]\.period must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'rvi (non-integer)',
      { type: 'rvi', period: 10.5 },
      /entryConditions\[0\]\.period must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'demarker (registration floor)',
      { type: 'demarker', period: 1, threshold: 0.3, comparison: 'below' },
      /entryConditions\[0\]\.period must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'demarker (registration ceiling)',
      { type: 'demarker', period: 1001, threshold: 0.3, comparison: 'below' },
      /entryConditions\[0\]\.period must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'demarker (non-integer)',
      { type: 'demarker', period: 10.5, threshold: 0.3, comparison: 'below' },
      /entryConditions\[0\]\.period must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'envelope (registration floor)',
      { type: 'envelope', period: 1, deviation: 0.1 },
      /entryConditions\[0\]\.period must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'envelope (registration ceiling)',
      { type: 'envelope', period: 1001, deviation: 0.1 },
      /entryConditions\[0\]\.period must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'envelope (non-integer)',
      { type: 'envelope', period: 14.5, deviation: 0.1 },
      /entryConditions\[0\]\.period must be a positive integer greater than or equal to 2 and less than or equal to 1000/,
    ],
    [
      'envelope (zero deviation)',
      { type: 'envelope', period: 14, deviation: 0 },
      /entryConditions\[0\]\.deviation must be a positive finite number/,
    ],
    [
      'envelope (non-finite deviation)',
      { type: 'envelope', period: 14, deviation: Number.POSITIVE_INFINITY },
      /entryConditions\[0\]\.deviation must be a positive finite number/,
    ],
    [
      'alligator (period floor)',
      {
        type: 'alligator',
        jawPeriod: 1,
        teethPeriod: 8,
        lipsPeriod: 5,
        jawShift: 8,
        teethShift: 5,
        lipsShift: 3,
      },
      /entryConditions\[0\]\.jawPeriod must be an integer between 2 and 1000/,
    ],
    [
      'alligator (period ceiling)',
      {
        type: 'alligator',
        jawPeriod: 1001,
        teethPeriod: 8,
        lipsPeriod: 5,
        jawShift: 8,
        teethShift: 5,
        lipsShift: 3,
      },
      /entryConditions\[0\]\.jawPeriod must be an integer between 2 and 1000/,
    ],
    [
      'alligator (period non-integer)',
      {
        type: 'alligator',
        jawPeriod: 13.5,
        teethPeriod: 8,
        lipsPeriod: 5,
        jawShift: 8,
        teethShift: 5,
        lipsShift: 3,
      },
      /entryConditions\[0\]\.jawPeriod must be an integer between 2 and 1000/,
    ],
    [
      'alligator (equal periods)',
      {
        type: 'alligator',
        jawPeriod: 8,
        teethPeriod: 8,
        lipsPeriod: 5,
        jawShift: 8,
        teethShift: 5,
        lipsShift: 3,
      },
      /entryConditions\[0\]\.jawPeriod must be greater than teethPeriod/,
    ],
    [
      'alligator (equal teeth and lips periods)',
      {
        type: 'alligator',
        jawPeriod: 13,
        teethPeriod: 5,
        lipsPeriod: 5,
        jawShift: 8,
        teethShift: 5,
        lipsShift: 3,
      },
      /entryConditions\[0\]\.teethPeriod must be greater than lipsPeriod/,
    ],
    [
      'alligator (reversed periods)',
      {
        type: 'alligator',
        jawPeriod: 5,
        teethPeriod: 8,
        lipsPeriod: 3,
        jawShift: 8,
        teethShift: 5,
        lipsShift: 3,
      },
      /entryConditions\[0\]\.jawPeriod must be greater than teethPeriod/,
    ],
    [
      'alligator (shift floor)',
      {
        type: 'alligator',
        jawPeriod: 13,
        teethPeriod: 8,
        lipsPeriod: 5,
        jawShift: -1,
        teethShift: 5,
        lipsShift: 3,
      },
      /entryConditions\[0\]\.jawShift must be an integer between 0 and 500/,
    ],
    [
      'alligator (shift ceiling)',
      {
        type: 'alligator',
        jawPeriod: 13,
        teethPeriod: 8,
        lipsPeriod: 5,
        jawShift: 501,
        teethShift: 5,
        lipsShift: 3,
      },
      /entryConditions\[0\]\.jawShift must be an integer between 0 and 500/,
    ],
    [
      'alligator (shift non-integer)',
      {
        type: 'alligator',
        jawPeriod: 13,
        teethPeriod: 8,
        lipsPeriod: 5,
        jawShift: 8.5,
        teethShift: 5,
        lipsShift: 3,
      },
      /entryConditions\[0\]\.jawShift must be an integer between 0 and 500/,
    ],
    [
      'alligator (equal shifts)',
      {
        type: 'alligator',
        jawPeriod: 13,
        teethPeriod: 8,
        lipsPeriod: 5,
        jawShift: 5,
        teethShift: 5,
        lipsShift: 3,
      },
      /entryConditions\[0\]\.jawShift must be greater than teethShift/,
    ],
    [
      'alligator (equal teeth and lips shifts)',
      {
        type: 'alligator',
        jawPeriod: 13,
        teethPeriod: 8,
        lipsPeriod: 5,
        jawShift: 8,
        teethShift: 3,
        lipsShift: 3,
      },
      /entryConditions\[0\]\.teethShift must be greater than lipsShift/,
    ],
    [
      'alligator (reversed shifts)',
      {
        type: 'alligator',
        jawPeriod: 13,
        teethPeriod: 8,
        lipsPeriod: 5,
        jawShift: 3,
        teethShift: 5,
        lipsShift: 1,
      },
      /entryConditions\[0\]\.jawShift must be greater than teethShift/,
    ],
  ])('rejects invalid %s condition parameters before backtesting', (entryType, entryCondition, expected) => {
    const candidate = JSON.parse(JSON.stringify(strategy));
    candidate.meta.id = `invalid-${entryType}-parameters-v1`;
    candidate.meta.name = `${entryType} invalid parameter test`;
    candidate.id = candidate.meta.id;
    candidate.name = candidate.meta.name;
    candidate.entryConditions = [entryCondition];

    expect(() => buildStrategyReport({
      strategy: candidate,
      bars: [bar(registeredAt)],
      usdJpyBars: [bar(registeredAt)],
      runBacktest: emptyBacktestResult,
    })).toThrow(expected);
  });

  it.each([
    [
      'rsi',
      { type: 'rsi', period: 1, threshold: 30, comparison: 'below' },
      /entryConditions\[0\]\.period must be a positive integer greater than or equal to 2/,
    ],
    [
      'bollinger',
      { type: 'bollinger', period: 1, multiplier: 2, mode: 'break', band: 'upper' },
      /entryConditions\[0\]\.period must be a positive integer greater than or equal to 2/,
    ],
  ])('rejects degenerate %s period values before backtesting', (entryType, entryCondition, expected) => {
    const candidate = JSON.parse(JSON.stringify(strategy));
    candidate.meta.id = `invalid-${entryType}-period-v1`;
    candidate.meta.name = `${entryType} invalid period test`;
    candidate.id = candidate.meta.id;
    candidate.name = candidate.meta.name;
    candidate.entryConditions = [entryCondition];

    expect(() => buildStrategyReport({
      strategy: candidate,
      bars: [bar(registeredAt)],
      usdJpyBars: [bar(registeredAt)],
      runBacktest: emptyBacktestResult,
    })).toThrow(expected);
  });

  it('rejects every known entry condition with no parameters', () => {
    for (const entryType of knownEntryConditionTypes) {
      const candidate = JSON.parse(JSON.stringify(strategy));
      candidate.meta.id = `invalid-${entryType}-empty-v1`;
      candidate.meta.name = `${entryType} empty test`;
      candidate.id = candidate.meta.id;
      candidate.name = candidate.meta.name;
      candidate.entryConditions = [{ type: entryType }];

      let thrown;
      try {
        buildStrategyReport({
          strategy: candidate,
          bars: [bar(registeredAt)],
          usdJpyBars: [bar(registeredAt)],
          runBacktest: emptyBacktestResult,
        });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown.message).toMatch(new RegExp(`invalid-${entryType}-empty-v1: entryConditions\\[0\\]`));
      // default throw(検証ブランチ未実装)ではなくパラメータ検証で拒否されたことを区別する
      expect(thrown.message).not.toMatch(/has no parameter validation/);
    }
  });

  it('allows unknown entry condition fields for forward compatibility', () => {
    const candidate = JSON.parse(JSON.stringify(strategy));
    candidate.entryConditions = [{
      type: 'rsi',
      period: 14,
      threshold: 30,
      comparison: 'below',
      futureParameter: 'ignored',
    }];

    expect(() => buildStrategyReport({
      strategy: candidate,
      bars: [bar(registeredAt)],
      usdJpyBars: [bar(registeredAt)],
      runBacktest: emptyBacktestResult,
    })).not.toThrow();
  });

  it('validates the generated public results schema', async () => {
    const payload = JSON.parse(await readFile('public/data/forward/results.json', 'utf8'));

    expect(typeof payload.computedAt).toBe('string');
    expect(Array.isArray(payload.strategies)).toBe(true);
    expect(payload.monthlySummary).toEqual({ months: expect.any(Array) });

    for (const item of payload.strategies) {
      expect(item.meta).toEqual({
        id: expect.any(String),
        name: expect.any(String),
        version: 1,
        pair: expect.any(String),
        timeframe: expect.any(String),
        // EAごとに登録日は異なる(入れ替えで新規登録が入る)ため固定値を断言しない
        registeredAt: expect.any(Number),
      });
      expect(Number.isInteger(item.meta.registeredAt)).toBe(true);
      expect(item.meta.registeredAt).toBeGreaterThan(0);
      expect(item.forward.metrics.tradeCount).toEqual(expect.any(Number));
      expect(Array.isArray(item.forward.trades)).toBe(true);
      expect(Array.isArray(item.forward.equityCurve)).toBe(true);
      expect(item.backtestReference.tradeCount).toEqual(expect.any(Number));
      expect(item.barsEvaluated).toEqual(expect.any(Number));
      expect(item.forward.trades.every((trade) => trade.entryTime >= registeredAt)).toBe(true);
    }
  });

  it('builds schema v3 results with an operation status for every EA', async () => {
    const { results } = await buildForwardArtifacts({
      computedAt: '2026-08-17T00:00:00.000Z',
      runBacktest: emptyBacktestResult,
    });
    const activeStrategyFiles = (await readdir(
      new URL('../strategies/virtual/', import.meta.url),
    )).filter((filename) => filename.endsWith('.json'));

    expect(FORWARD_RESULTS_SCHEMA_VERSION).toBe(3);
    expect(results.schemaVersion).toBe(3);
    expect(results.strategies).toHaveLength(activeStrategyFiles.length);
    for (const item of results.strategies) {
      expect(item.operationStatus).toEqual({
        status: 'active',
        reason: expect.stringContaining('サンプル不足'),
      });
      expect(Object.hasOwn(item, 'stopLossPips')).toBe(false);
      expect(Object.hasOwn(item, 'takeProfitPips')).toBe(false);
      expect(Object.hasOwn(item, 'trailingStopPips')).toBe(false);
      expect(item.operationStatus.reason).toContain('PF=0.00');
      expect(item.operationStatus.reason).toContain('取引数=0件');
      expect(item.operationStatus.reason).toContain('確定日数=');
    }
  });

  it('fails before backtesting when an active generation is already retired', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'fx-forward-retired-conflict-test-'));
    const virtualDirectory = path.join(root, 'strategies/virtual');
    const conflictKey = retiredStrategyLedgerKey(strategy.meta.id, strategy.meta.registeredAt);
    const loadBarsFor = vi.fn(async () => [bar(registeredAt)]);
    const runBacktest = vi.fn(emptyBacktestResult);
    const evaluateRetirement = vi.fn(() => ({ status: 'active', reason: 'unused' }));

    try {
      await mkdir(virtualDirectory, { recursive: true });
      await writeFile(
        path.join(virtualDirectory, `${strategy.meta.id}.json`),
        `${JSON.stringify(strategy, null, 2)}\n`,
        'utf8',
      );

      await expect(buildForwardArtifacts({
        strategiesDirectory: virtualDirectory,
        loadBarsFor,
        runBacktest,
        evaluateRetirement,
        retiredLedger: {
          schemaVersion: 1,
          strategies: {
            [conflictKey]: {
              strategyId: strategy.meta.id,
              meta: strategy.meta,
              retiredAt: '2026-08-17T00:00:00.000Z',
            },
          },
        },
      })).rejects.toThrow(
        new RegExp(`strategies/virtual.*${strategy.meta.id}@${strategy.meta.registeredAt}.*retired\\.json`, 's'),
      );
      expect(loadBarsFor).not.toHaveBeenCalled();
      expect(runBacktest).not.toHaveBeenCalled();
      expect(evaluateRetirement).not.toHaveBeenCalled();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('allows a re-registered ID when only an older generation is retired', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'fx-forward-new-generation-test-'));
    const virtualDirectory = path.join(root, 'strategies/virtual');
    const olderRegisteredAt = strategy.meta.registeredAt - UTC_DAY_SECONDS;
    const olderDate = new Date(olderRegisteredAt * 1000).toISOString().slice(0, 10);
    const olderStrategy = JSON.parse(JSON.stringify({
      ...strategy,
      meta: { ...strategy.meta, registeredAt: olderRegisteredAt },
    }));
    const existingHistory = {
      schemaVersion: 1,
      strategies: {
        [strategy.meta.id]: {
          meta: olderStrategy.meta,
          strategyFingerprint: fingerprintStrategyDefinition(olderStrategy),
          initialBalanceYen: 1_000_000,
          spreadPips: 0.9,
          days: {
            [olderDate]: {
              recordedAt: '2026-08-16T00:00:00.000Z',
              firstBarAt: olderRegisteredAt,
              lastBarAt: olderRegisteredAt,
              barsEvaluated: 1,
              pnl: { netPips: 5, netProfitYen: 500 },
              trades: [{
                id: 1,
                entryTime: olderRegisteredAt - 3_600,
                exitTime: olderRegisteredAt,
                exitReason: 'takeProfit',
                netPips: 5,
                netProfitYen: 500,
              }],
              equity: null,
            },
          },
        },
      },
    };
    const forwardStartingBalances = [];
    const runBacktest = (bars, currentStrategy, pair, options = {}) => {
      if (options.moneyManagement) {
        forwardStartingBalances.push(options.moneyManagement.initialBalanceYen);
      }
      return emptyBacktestResult(bars, currentStrategy, pair, options);
    };

    try {
      await mkdir(virtualDirectory, { recursive: true });
      await writeFile(
        path.join(virtualDirectory, `${strategy.meta.id}.json`),
        `${JSON.stringify(strategy, null, 2)}\n`,
        'utf8',
      );
      const artifacts = await buildForwardArtifacts({
        existingHistory,
        strategiesDirectory: virtualDirectory,
        loadBarsFor: async () => [
          bar(registeredAt),
          bar(registeredAt + UTC_DAY_SECONDS),
          bar(registeredAt + (2 * UTC_DAY_SECONDS)),
        ],
        runBacktest,
        evaluateRetirement: () => ({ status: 'active', reason: 'new generation' }),
        retiredLedger: {
          schemaVersion: 1,
          strategies: {
            [retiredStrategyLedgerKey(strategy.meta.id, olderRegisteredAt)]: {
              strategyId: strategy.meta.id,
              meta: { ...strategy.meta, registeredAt: olderRegisteredAt },
            },
          },
        },
      });

      expect(artifacts.results.strategies.map((item) => item.meta.id)).toEqual([
        strategy.meta.id,
      ]);
      expect(forwardStartingBalances).toEqual([1_000_000]);
      expect(artifacts.rebaselined).toHaveLength(1);
      expect(artifacts.history.strategies[strategy.meta.id].meta.registeredAt).toBe(
        strategy.meta.registeredAt,
      );
      expect(Object.keys(artifacts.history.strategies[strategy.meta.id].days)).toHaveLength(2);
      expect(artifacts.history.strategies[strategy.meta.id].days[olderDate]).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('refuses to replace an unretired generation when registeredAt changes', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'fx-forward-unretired-generation-test-'));
    const virtualDirectory = path.join(root, 'strategies/virtual');
    const loadBarsFor = vi.fn(async () => [bar(registeredAt)]);

    try {
      await mkdir(virtualDirectory, { recursive: true });
      await writeFile(
        path.join(virtualDirectory, `${strategy.meta.id}.json`),
        `${JSON.stringify(strategy, null, 2)}\n`,
        'utf8',
      );
      await expect(buildForwardArtifacts({
        existingHistory: {
          schemaVersion: 1,
          strategies: {
            [strategy.meta.id]: {
              meta: {
                ...strategy.meta,
                registeredAt: strategy.meta.registeredAt - UTC_DAY_SECONDS,
              },
              initialBalanceYen: 1_000_000,
              spreadPips: 0.9,
              days: {},
            },
          },
        },
        strategiesDirectory: virtualDirectory,
        loadBarsFor,
        runBacktest: emptyBacktestResult,
        evaluateRetirement: () => ({ status: 'active', reason: 'unused' }),
        retiredLedger: { schemaVersion: 1, strategies: {} },
      })).rejects.toThrow(/not recorded in public\/data\/forward\/retired\.json/i);
      expect(loadBarsFor).not.toHaveBeenCalled();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('stops tracking a retired EA without changing any other EA history', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'fx-forward-retirement-test-'));
    const virtualDirectory = path.join(root, 'strategies/virtual');
    const historyPath = path.join(root, 'public/data/forward/history.json');
    const activeStrategy = JSON.parse(JSON.stringify({
      ...strategy,
      meta: {
        ...strategy.meta,
        id: 'active-test-v1',
        name: 'Active test',
      },
      id: 'active-test-v1',
      name: 'Active test',
    }));
    const retiringStrategy = JSON.parse(JSON.stringify({
      ...strategy,
      meta: {
        ...strategy.meta,
        id: 'retiring-test-v1',
        name: 'Retiring test',
      },
      id: 'retiring-test-v1',
      name: 'Retiring test',
    }));
    const writeJson = async (filePath, payload) => {
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    };
    const build = (existingHistory) => buildForwardArtifacts({
      computedAt: '2026-08-17T00:00:00.000Z',
      existingHistory,
      strategiesDirectory: virtualDirectory,
      retiredLedgerFile: path.join(root, 'public/data/forward/retired.json'),
      loadBarsFor: async () => [
        bar(registeredAt),
        bar(registeredAt + UTC_DAY_SECONDS),
        bar(registeredAt + (2 * UTC_DAY_SECONDS)),
      ],
      runBacktest: emptyBacktestResult,
      evaluateRetirement: () => ({ status: 'active', reason: 'test fixture' }),
    });

    try {
      await writeJson(
        path.join(virtualDirectory, `${activeStrategy.meta.id}.json`),
        activeStrategy,
      );
      await writeJson(
        path.join(virtualDirectory, `${retiringStrategy.meta.id}.json`),
        retiringStrategy,
      );
      const baseline = await build({ schemaVersion: 1, strategies: {} });
      await writeJson(historyPath, baseline.history);
      expect(Object.keys(
        baseline.history.strategies[activeStrategy.meta.id].days,
      )).toHaveLength(2);
      expect(Object.keys(
        baseline.history.strategies[retiringStrategy.meta.id].days,
      )).toHaveLength(2);
      const activeHistoryBeforeRetirement = JSON.parse(JSON.stringify(
        baseline.history.strategies[activeStrategy.meta.id],
      ));
      const retiringHistoryBeforeRetirement = JSON.parse(JSON.stringify(
        baseline.history.strategies[retiringStrategy.meta.id],
      ));

      await retireStrategy({
        projectRoot: root,
        strategyId: retiringStrategy.meta.id,
        reason: 'test retirement',
        retiredAt: '2026-08-17T01:00:00.000Z',
      });
      const afterRetirement = await build(baseline.history);

      expect(afterRetirement.results.strategies.map((item) => item.meta.id)).toEqual([
        activeStrategy.meta.id,
      ]);
      expect(afterRetirement.history.strategies[activeStrategy.meta.id]).toEqual(
        activeHistoryBeforeRetirement,
      );
      expect(afterRetirement.history.strategies[retiringStrategy.meta.id]).toEqual(
        retiringHistoryBeforeRetirement,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

const monthlyMeta = (id, name, registeredAt) => ({
  id,
  name,
  version: 1,
  pair: 'USDJPY',
  timeframe: 'h1',
  registeredAt,
});

const monthlyDay = (netProfitYen, netPips, tradeCount) => ({
  pnl: { netProfitYen, netPips },
  trades: Array.from({ length: tradeCount }, () => ({ id: 1 })),
});

describe('monthly forward summary', () => {
  it('aggregates UTC months, merges retired history, and marks the current month incomplete', () => {
    const activeMeta = monthlyMeta('active-v1', '現行EA', 1_700_000_000);
    const retiredMeta = monthlyMeta('retired-v1', '退役EA', 1_700_000_100);
    const summary = buildMonthlySummary({
      history: {
        schemaVersion: FORWARD_HISTORY_SCHEMA_VERSION,
        strategies: {
          [activeMeta.id]: {
            meta: activeMeta,
            days: {
              '2026-08-01': monthlyDay(300, 3.3, 2),
              '2026-07-31': monthlyDay(100, 1.1, 1),
            },
          },
          [retiredMeta.id]: {
            meta: retiredMeta,
            days: {
              '2026-07-31': monthlyDay(-50, -0.5, 1),
            },
          },
        },
      },
      activeStrategyIds: [activeMeta.id],
      retiredLedger: {
        schemaVersion: 1,
        strategies: {
          [`${retiredMeta.id}@${retiredMeta.registeredAt}`]: {
            strategyId: retiredMeta.id,
            meta: retiredMeta,
          },
        },
      },
      computedAt: '2026-08-18T00:00:00.000Z',
    });

    expect(summary).toEqual({
      months: [
        {
          month: '2026-07',
          total: { netProfitYen: 50, netPips: 0.6, tradeCount: 2 },
          strategies: [
            {
              id: 'active-v1',
              name: '現行EA',
              netProfitYen: 100,
              netPips: 1.1,
              tradeCount: 1,
              confirmedDays: 1,
              retired: false,
            },
            {
              id: 'retired-v1',
              name: '退役EA',
              netProfitYen: -50,
              netPips: -0.5,
              tradeCount: 1,
              confirmedDays: 1,
              retired: true,
            },
          ],
          confirmedDays: 1,
          complete: true,
        },
        {
          month: '2026-08',
          total: { netProfitYen: 300, netPips: 3.3, tradeCount: 2 },
          strategies: [
            {
              id: 'active-v1',
              name: '現行EA',
              netProfitYen: 300,
              netPips: 3.3,
              tradeCount: 2,
              confirmedDays: 1,
              retired: false,
            },
          ],
          confirmedDays: 1,
          complete: false,
        },
      ],
    });
  });

  it('returns no months for an empty history', () => {
    expect(buildMonthlySummary({
      history: { schemaVersion: FORWARD_HISTORY_SCHEMA_VERSION, strategies: {} },
      activeStrategyIds: [],
      retiredLedger: { schemaVersion: 1, strategies: {} },
      computedAt: '2026-08-18T00:00:00.000Z',
    })).toEqual({ months: [] });
  });

  it('throws when history contains a non-active strategy absent from the retired ledger', () => {
    const meta = monthlyMeta('missing-ledger-v1', '台帳なしEA', 1_700_000_000);

    expect(() => buildMonthlySummary({
      history: {
        schemaVersion: FORWARD_HISTORY_SCHEMA_VERSION,
        strategies: {
          [meta.id]: { meta, days: {} },
        },
      },
      activeStrategyIds: [],
      retiredLedger: { schemaVersion: 1, strategies: {} },
      computedAt: '2026-08-18T00:00:00.000Z',
    })).toThrow(/not recorded in public\/data\/forward\/retired\.json/);
  });
});

const historyTestMeta = {
  id: 'history-test-v1',
  name: 'History test',
  version: 1,
  pair: 'USDJPY',
  timeframe: 'h1',
  registeredAt: 1_700_000_000,
};

const historyTestDay = (recordedAt) => ({
  recordedAt,
  firstBarAt: null,
  lastBarAt: null,
  barsEvaluated: 0,
  pnl: { netPips: 0, netProfitYen: 0 },
  trades: [],
  equity: null,
});

const historyTestHistory = (days) => ({
  schemaVersion: FORWARD_HISTORY_SCHEMA_VERSION,
  strategies: {
    [historyTestMeta.id]: {
      meta: historyTestMeta,
      initialBalanceYen: 1_000_000,
      spreadPips: 0.9,
      days,
    },
  },
});

describe('forward history persistence', () => {
  it('appends missing UTC days without overwriting existing days or mutating inputs', () => {
    const existing = historyTestHistory({
      '2023-11-15': historyTestDay('2023-11-16T00:00:00Z'),
    });
    const candidate = historyTestHistory({
      '2023-11-15': historyTestDay('2023-11-17T00:00:00Z'),
      '2023-11-16': historyTestDay('2023-11-17T00:00:00Z'),
    });
    const existingSnapshot = JSON.parse(JSON.stringify(existing));
    const candidateSnapshot = JSON.parse(JSON.stringify(candidate));

    const merged = mergeForwardHistory(existing, candidate);

    expect(merged.strategies[historyTestMeta.id].days['2023-11-15']).toEqual(
      existing.strategies[historyTestMeta.id].days['2023-11-15'],
    );
    expect(merged.strategies[historyTestMeta.id].days['2023-11-16']).toEqual(
      candidate.strategies[historyTestMeta.id].days['2023-11-16'],
    );
    expect(existing).toEqual(existingSnapshot);
    expect(candidate).toEqual(candidateSnapshot);
    expect(mergeForwardHistory(merged, candidate)).toEqual(merged);
  });

  it('keeps the newest UTC day and provisional end trade out of history', () => {
    const firstDay = Date.parse('2026-07-01T12:00:00Z') / 1000;
    const newestDay = Date.parse('2026-07-02T12:00:00Z') / 1000;
    const days = buildConfirmedHistoryDays({
      registeredAt: firstDay,
      forwardBars: [{ t: firstDay }, { t: newestDay }],
      recordedAt: '2026-07-03T00:00:00Z',
      forwardResult: {
        moneyManagement: { initialBalanceYen: 1_000_000 },
        trades: [{ id: 1, exitTime: firstDay, exitReason: 'end' }],
        equityCurve: [],
      },
    });

    expect(Object.keys(days)).toEqual(['2026-07-01']);
    expect(days['2026-07-01'].trades).toEqual([]);
    expect(days['2026-07-02']).toBeUndefined();
  });

  it('appends confirmed days when the strategy fingerprint is unchanged', () => {
    const fingerprint = 'c'.repeat(64);
    const existing = historyTestHistory({
      '2023-11-15': historyTestDay('2023-11-16T00:00:00Z'),
    });
    existing.strategies[historyTestMeta.id].strategyFingerprint = fingerprint;
    const candidate = historyTestHistory({
      '2023-11-15': historyTestDay('2023-11-17T00:00:00Z'),
      '2023-11-16': historyTestDay('2023-11-17T00:00:00Z'),
    });
    candidate.strategies[historyTestMeta.id].strategyFingerprint = fingerprint;
    const rebaselined = [];

    const merged = mergeForwardHistory(existing, candidate, {
      onRebaseline: (event) => rebaselined.push(event),
    });

    expect(rebaselined).toEqual([]);
    expect(Object.keys(merged.strategies[historyTestMeta.id].days)).toEqual([
      '2023-11-15',
      '2023-11-16',
    ]);
    expect(merged.strategies[historyTestMeta.id].days['2023-11-15'].recordedAt).toBe(
      '2023-11-16T00:00:00Z',
    );
  });

  it('rebaselines confirmed history when the strategy fingerprint changes', () => {
    const previousFingerprint = 'a'.repeat(64);
    const nextFingerprint = 'b'.repeat(64);
    const existing = historyTestHistory({
      '2023-11-15': historyTestDay('2023-11-16T00:00:00Z'),
      '2023-11-16': historyTestDay('2023-11-17T00:00:00Z'),
    });
    existing.strategies[historyTestMeta.id].strategyFingerprint = previousFingerprint;
    const candidate = historyTestHistory({
      '2023-11-20': historyTestDay('2023-11-21T00:00:00Z'),
    });
    candidate.strategies[historyTestMeta.id].strategyFingerprint = nextFingerprint;
    const rebaselined = [];

    const merged = mergeForwardHistory(existing, candidate, {
      onRebaseline: (event) => rebaselined.push(event),
    });

    expect(rebaselined).toEqual([{
      strategyId: historyTestMeta.id,
      previousFingerprint,
      nextFingerprint,
      discardedDayCount: 2,
    }]);
    expect(Object.keys(merged.strategies[historyTestMeta.id].days)).toEqual(['2023-11-20']);
    expect(merged.strategies[historyTestMeta.id].strategyFingerprint).toBe(nextFingerprint);
  });

  it('does not throw when re-selected rules also change balance or spread', () => {
    const existing = historyTestHistory({
      '2023-11-15': historyTestDay('2023-11-16T00:00:00Z'),
    });
    existing.strategies[historyTestMeta.id].strategyFingerprint = 'a'.repeat(64);
    const candidate = historyTestHistory({
      '2023-11-20': historyTestDay('2023-11-21T00:00:00Z'),
    });
    candidate.strategies[historyTestMeta.id].strategyFingerprint = 'b'.repeat(64);
    candidate.strategies[historyTestMeta.id].initialBalanceYen = 2_000_000;
    candidate.strategies[historyTestMeta.id].spreadPips = 1.5;

    const merged = mergeForwardHistory(existing, candidate);

    expect(merged.strategies[historyTestMeta.id].initialBalanceYen).toBe(2_000_000);
    expect(merged.strategies[historyTestMeta.id].spreadPips).toBe(1.5);
  });
});
