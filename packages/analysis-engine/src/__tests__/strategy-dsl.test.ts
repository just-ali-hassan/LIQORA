import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Candle, RuleAstNode, StrategyDslDocument } from '@liqora/contracts';
import {
  DEFAULT_BASELINE_STRATEGY_VERSION,
  SMC_ICT_BASELINE_RULE_AST,
  SMC_ICT_BASELINE_STRATEGY_DSL_SPEC,
  computeStrategyHash,
  evaluateStrategyAstOnAnalysis,
  evaluateStrategyAstOnCandles,
  formatRuleAstNodePlainEnglish,
  formatStrategyAstSummary,
  onCandleClosed,
  validateRuleAstNode,
  validateStrategyAst,
  type ConfirmedHtfStructure,
  type StrategyVersionSpec,
} from '../index.js';

function loadFixture(filename: string): {
  strategyParams: Record<string, unknown>;
  candles: Candle[];
} {
  const raw = readFileSync(new URL(`../../fixtures/${filename}`, import.meta.url), 'utf8');
  return JSON.parse(raw) as {
    strategyParams: Record<string, unknown>;
    candles: Candle[];
  };
}

function makeStrategy(overrides: Record<string, unknown> = {}): StrategyVersionSpec {
  return {
    ...DEFAULT_BASELINE_STRATEGY_VERSION,
    params: {
      ...DEFAULT_BASELINE_STRATEGY_VERSION.params,
      swingLookback: 3,
      atrPeriod: 7,
      minDisplacementBodyAtr: 1.4,
      minDisplacementBodyRatio: 0.6,
      minFvgAtrMultiple: 0.2,
      maxSetupAgeBars: 6,
      priceScale: 2,
      ...overrides,
    },
  };
}

function buildSetupCandles(options: {
  inKillzone: boolean;
  withSweep: boolean;
  withLowTargetOnly?: boolean;
}): Candle[] {
  const startIso = options.inKillzone ? '2026-03-09T10:00:00Z' : '2026-03-09T21:00:00Z';
  const startUtc = Date.parse(startIso);
  const stepMs = 900_000;

  const rawBars: Array<{ open: number; high: number; low: number; close: number }> = [
    { open: 100.0, high: 101.0, low: 99.6, close: 100.6 },
    { open: 100.6, high: 102.0, low: 100.3, close: 101.8 },
    { open: 101.8, high: 103.0, low: 101.5, close: 102.7 },
    {
      open: 102.7,
      high: options.withLowTargetOnly ? 105.0 : 104.0,
      low: 102.4,
      close: 103.5,
    },
    { open: 103.5, high: 103.7, low: 101.2, close: 101.5 },
    { open: 101.5, high: 101.8, low: 99.8, close: 100.0 },
    { open: 100.0, high: 100.4, low: 98.8, close: 99.1 },
    { open: 99.1, high: 99.5, low: 98.0, close: 98.7 },
    { open: 98.7, high: 100.2, low: 98.5, close: 99.9 },
    { open: 99.9, high: 100.6, low: 99.3, close: 100.1 },
    { open: 100.1, high: 100.4, low: 99.0, close: 99.4 },
    options.withSweep
      ? { open: 99.4, high: 99.5, low: 97.4, close: 98.6 }
      : { open: 99.4, high: 99.7, low: 98.6, close: 99.0 },
    { open: 99.2, high: 99.6, low: 98.8, close: 98.9 },
    options.withLowTargetOnly
      ? { open: 98.9, high: 105.6, low: 98.85, close: 105.4 }
      : { open: 98.9, high: 104.6, low: 98.85, close: 104.4 },
  ];

  return rawBars.map((b, idx) => ({
    openTimeUtcMs: startUtc + idx * stepMs,
    closeTimeUtcMs: startUtc + (idx + 1) * stepMs,
    open: b.open.toFixed(2),
    high: b.high.toFixed(2),
    low: b.low.toFixed(2),
    close: b.close.toFixed(2),
    volume: '150.00',
    isClosed: true,
  }));
}

function makeHtfStructures(nowUtcMs: number): ConfirmedHtfStructure[] {
  return [
    {
      id: 'htf_1d_bos',
      tf: '1D',
      kind: 'BOS',
      direction: 'BULLISH',
      anchorTimeUtc: nowUtcMs - 86_400_000,
      confirmedAtUtc: nowUtcMs - 7_200_000,
      price: '100.00',
    },
    {
      id: 'htf_4h_bos',
      tf: '4h',
      kind: 'BOS',
      direction: 'BULLISH',
      anchorTimeUtc: nowUtcMs - 14_400_000,
      confirmedAtUtc: nowUtcMs - 3_600_000,
      price: '100.50',
    },
    {
      id: 'htf_4h_ob',
      tf: '4h',
      kind: 'OB',
      direction: 'BULLISH',
      anchorTimeUtc: nowUtcMs - 10_800_000,
      confirmedAtUtc: nowUtcMs - 3_600_000,
      lowPrice: '98.00',
      highPrice: '101.00',
    },
    {
      id: 'htf_4h_fvg',
      tf: '4h',
      kind: 'FVG',
      direction: 'BULLISH',
      anchorTimeUtc: nowUtcMs - 10_800_000,
      confirmedAtUtc: nowUtcMs - 3_600_000,
      lowPrice: '98.50',
      highPrice: '103.50',
    },
  ];
}

describe('@liqora/analysis-engine Strategy Rule AST DSL', () => {
  it('validates SMC_ICT_BASELINE_RULE_AST, computes deterministic hash, and produces plain-English summary', () => {
    const res = validateStrategyAst(
      SMC_ICT_BASELINE_RULE_AST,
      SMC_ICT_BASELINE_STRATEGY_DSL_SPEC.params,
    );
    expect(res.valid).toBe(true);
    expect(res.issues).toEqual([]);
    expect(res.nodeCount).toBeGreaterThan(10);
    expect(res.maxDepth).toBeLessThanOrEqual(6);
    expect(res.strategyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(res.strategyHash).toBe(
      computeStrategyHash(SMC_ICT_BASELINE_STRATEGY_DSL_SPEC.params, SMC_ICT_BASELINE_RULE_AST),
    );

    const summary = formatStrategyAstSummary(SMC_ICT_BASELINE_RULE_AST);
    expect(summary).toContain('Entry Gate:');
    expect(summary).toContain('Confluence Rules (3):');
    expect(summary).toContain('Invalidation: POI_DISTAL');
    expect(summary).toContain('Risk Bounds: min R:R 2');
  });

  it('rejects invalid, unknown, deep, cyclic, and injection-style AST payloads with structured paths', () => {
    const protoPayload = JSON.parse(
      '{"dslVersion":1,"kind":"strategy_rule_ast","__proto__":{"x":1}}',
    ) as unknown;
    const protoRes = validateStrategyAst(protoPayload);
    expect(protoRes.valid).toBe(false);
    expect(protoRes.issues[0]?.code).toBe('UNSAFE_AST_STRUCTURE');

    const unknownPred = {
      ...SMC_ICT_BASELINE_RULE_AST,
      root: {
        op: 'ALL',
        rules: [{ predicate: 'arbitrary_exec', script: 'require("fs").rmSync("/")' }],
      },
    };
    const unknownRes = validateStrategyAst(unknownPred);
    expect(unknownRes.valid).toBe(false);
    expect(unknownRes.issues.length).toBeGreaterThan(0);
    expect(unknownRes.issues[0]?.path).toContain('root');

    // Deep AST node > 6
    let deepNode: RuleAstNode = { predicate: 'in_killzone', killzones: ['NY_AM'] };
    for (let i = 0; i < 6; i += 1) {
      deepNode = { op: 'NOT', rule: deepNode };
    }
    const subRes = validateRuleAstNode(deepNode);
    expect(subRes.valid).toBe(false);
    expect(subRes.issues.some((i) => i.message.includes('depth'))).toBe(true);

    const unsafeSub = validateRuleAstNode(null);
    expect(unsafeSub.valid).toBe(false);
    expect(unsafeSub.issues[0]?.code).toBe('UNSAFE_AST_STRUCTURE');

    // Throwing fail-closed on evaluate
    expect(() =>
      evaluateStrategyAstOnCandles({
        candles: buildSetupCandles({ inKillzone: true, withSweep: true }),
        htfStructures: [],
        strategyVersion: makeStrategy(),
        ruleAst: unknownPred,
        nowBarCloseUtcMs: Date.parse('2026-03-09T15:00:00Z'),
      }),
    ).toThrow(/Invalid Strategy AST/);
  });

  it('achieves 100% parity between SMC_ICT_BASELINE_RULE_AST and Phase 3 detectAndGradeSetups across Golden-Dataset fixtures and graded setup scenarios', () => {
    const datasets: Array<{
      strategy: StrategyVersionSpec;
      candles: Candle[];
      htf: ConfirmedHtfStructure[];
    }> = [];

    for (const filename of ['trend-bos-ob.json', 'eqh-sweep-fvg.json', 'zero-range-doji.json']) {
      const fixture = loadFixture(filename);
      const strategy: StrategyVersionSpec = {
        ...DEFAULT_BASELINE_STRATEGY_VERSION,
        params: {
          ...DEFAULT_BASELINE_STRATEGY_VERSION.params,
          ...fixture.strategyParams,
        },
      };
      const lastClose = fixture.candles.at(-1)!.closeTimeUtcMs;
      datasets.push({ strategy, candles: fixture.candles, htf: makeHtfStructures(lastClose) });
    }

    for (const opts of [
      { inKillzone: true, withSweep: true, withLowTargetOnly: false },
      { inKillzone: false, withSweep: true, withLowTargetOnly: false },
      { inKillzone: false, withSweep: false, withLowTargetOnly: false },
      { inKillzone: true, withSweep: true, withLowTargetOnly: true },
    ]) {
      const candles = buildSetupCandles(opts);
      const lastClose = candles.at(-1)!.closeTimeUtcMs;
      datasets.push({ strategy: makeStrategy(), candles, htf: makeHtfStructures(lastClose) });
    }

    for (const { strategy, candles, htf } of datasets) {
      const lastClose = candles.at(-1)!.closeTimeUtcMs;
      const phase3 = onCandleClosed(candles, htf, strategy, lastClose);
      const astResult = evaluateStrategyAstOnCandles({
        candles,
        htfStructures: htf,
        strategyVersion: strategy,
        ruleAst: SMC_ICT_BASELINE_RULE_AST,
        nowBarCloseUtcMs: lastClose,
        tf: '15m',
      });

      expect(astResult.evaluatedSetups).toHaveLength(phase3.setups.length);
      for (let i = 0; i < phase3.setups.length; i += 1) {
        const pSetup = phase3.setups[i]!;
        const aSetup = astResult.evaluatedSetups[i]!;

        expect(aSetup.poiId).toBe(pSetup.poiId);
        expect(aSetup.direction).toBe(pSetup.direction);
        expect(aSetup.grade).toBe(pSetup.grade);
        expect(aSetup.entryPrice).toBe(pSetup.entryPrice);
        expect(aSetup.slPrice).toBe(pSetup.slPrice);
        expect(aSetup.tp1Price).toBe(pSetup.tp1Price);
        expect(aSetup.tp2Price).toBe(pSetup.tp2Price);
        expect(aSetup.invalidationPrice).toBe(pSetup.invalidationPrice);
        expect(aSetup.rrRatio).toBe(pSetup.rrRatio);
        expect(aSetup.confirmedAtUtc).toBeLessThanOrEqual(lastClose);

        // Rule-by-rule parity against the 6 checklist items
        const rootChildren = aSetup.rootTrace.children ?? [];
        expect(rootChildren[0]?.passed).toBe(
          pSetup.checklist.find((c) => c.ruleKey === 'HTF_BIAS_ALIGNED')?.passed,
        );
        expect(rootChildren[1]?.passed).toBe(
          pSetup.checklist.find((c) => c.ruleKey === 'UNMITIGATED_POI')?.passed,
        );
        expect(rootChildren[2]?.passed).toBe(
          pSetup.checklist.find((c) => c.ruleKey === 'MIN_RR_SATISFIED')?.passed,
        );

        for (const key of [
          'LIQUIDITY_SWEEP',
          'DISPLACEMENT_STRUCTURE',
          'ACTIVE_KILLZONE',
        ] as const) {
          const cAst = aSetup.confluenceResults.find((c) => c.key === key);
          const cP3 = pSetup.checklist.find((c) => c.ruleKey === key);
          expect(cAst?.passed).toBe(cP3?.passed);
        }
      }
    }
  });

  it('evaluates all 10 predicates, boolean combinators (ALL/ANY/NOT), invalidation modes, and risk filters', () => {
    const candles = buildSetupCandles({ inKillzone: true, withSweep: true });
    const lastClose = candles.at(-1)!.closeTimeUtcMs;
    const htf = makeHtfStructures(lastClose);
    const strategy = makeStrategy();

    // 1. Custom strategy exercising all 10 predicates + NOT + SWING_EXTREME invalidation
    const customDoc: StrategyDslDocument = {
      dslVersion: 1,
      kind: 'strategy_rule_ast',
      root: {
        op: 'ALL',
        rules: [
          { predicate: 'htf_bias', tf: '4h', equals: 'BULLISH' },
          {
            predicate: 'liquidity_swept',
            targets: ['SSL', 'SWING_LOW'],
            withinBars: 10,
            direction: 'ALIGNED',
          },
          {
            op: 'NOT',
            rule: { predicate: 'in_killzone', killzones: ['ASIAN'] },
          },
          { predicate: 'in_killzone', killzones: ['NY_AM'] },
          {
            predicate: 'bos_confirmed',
            tf: '15m',
            direction: 'BULLISH',
            breakMode: 'body_close',
            withinBars: 10,
          },
          {
            predicate: 'displacement_present',
            direction: 'ALIGNED',
            minBodyAtr: 1.2,
            minBodyRatio: 0.55,
            withinBars: 4,
          },
          { predicate: 'ob_overlap', tf: '4h', direction: 'BULLISH', unmitigatedOnly: true },
          { predicate: 'fvg_overlap', tf: '4h', direction: 'BULLISH', unmitigatedOnly: true },
          { predicate: 'rr_ratio', operator: 'between', min: 1.5, max: 12.0 },
        ],
      },
      confluenceRules: [
        {
          key: 'NO_BEAR_CHOCH',
          label: 'No bearish CHoCH present',
          rule: {
            op: 'NOT',
            rule: { predicate: 'choch_confirmed', tf: '4h', direction: 'BEARISH' },
          },
        },
        {
          key: 'RR_FLOOR',
          label: 'R:R <= 15',
          rule: { predicate: 'rr_ratio', operator: '<=', value: 15.0 },
        },
      ],
      invalidation: {
        mode: 'SWING_EXTREME',
        atrBufferMultiple: 0.15,
        requireCloseInvalidation: true,
      },
      risk: {
        minRrRatio: 1.5,
        maxRiskPerTradePct: 0.75,
        allowedDirections: ['LONG'],
        allowedTimeframes: ['15m'],
      },
    };

    const res = evaluateStrategyAstOnCandles({
      candles,
      htfStructures: htf,
      strategyVersion: strategy,
      ruleAst: customDoc,
      nowBarCloseUtcMs: lastClose,
      tf: '15m',
    });

    expect(res.matchedSetups.length).toBeGreaterThan(0);
    expect(res.matchedSetups[0]?.grade).toBe('A+');
    expect(res.matchedSetups[0]?.invalidationRule).toContain('confirmed swing low');

    // 2. Plain-English formatting covers every branch cleanly
    const plain = formatStrategyAstSummary(customDoc);
    expect(plain).toContain('NOT (trigger inside killzone (ASIAN))');
    expect(plain).toContain('R:R between 1.5 and 12');

    // 3. Test session_level_swept + ATR_MULTIPLE invalidation + timeframe filter + direction filter
    const sessionDoc: StrategyDslDocument = {
      ...customDoc,
      root: {
        op: 'ANY',
        rules: [
          {
            predicate: 'session_level_swept',
            levels: ['PDL', 'ASIAN_LOW'],
            withinBars: 12,
            closeBackInside: false,
          },
          { predicate: 'choch_confirmed', tf: '15m', direction: 'ALIGNED', withinBars: 12 },
        ],
      },
      confluenceRules: [],
      invalidation: {
        mode: 'ATR_MULTIPLE',
        atrBufferMultiple: 0.5,
        requireCloseInvalidation: true,
      },
      risk: {
        minRrRatio: 2.0,
        maxRiskPerTradePct: 1.0,
        allowedDirections: ['SHORT'], // excludes LONG candidates
        allowedTimeframes: ['15m'],
      },
    };
    const filteredDir = evaluateStrategyAstOnCandles({
      candles,
      htfStructures: htf,
      strategyVersion: strategy,
      ruleAst: sessionDoc,
      nowBarCloseUtcMs: lastClose,
      tf: '15m',
    });
    expect(filteredDir.matchedSetups).toEqual([]);
    expect(filteredDir.evaluatedSetups.some((s) => s.rootTrace.reason.includes('excluded'))).toBe(
      true,
    );

    const filteredTf = evaluateStrategyAstOnCandles({
      candles,
      htfStructures: htf,
      strategyVersion: strategy,
      ruleAst: sessionDoc,
      nowBarCloseUtcMs: lastClose,
      tf: '4h', // excluded by allowedTimeframes: ['15m']
    });
    expect(filteredTf.evaluatedSetups).toEqual([]);
  });

  it('enforces zero-lookahead prefix invariance when future bars are mutated', () => {
    const fixture = loadFixture('trend-bos-ob.json');
    const strategy: StrategyVersionSpec = {
      ...DEFAULT_BASELINE_STRATEGY_VERSION,
      params: { ...DEFAULT_BASELINE_STRATEGY_VERSION.params, ...fixture.strategyParams },
    };
    const k = 17;
    const kClose = fixture.candles[k]!.closeTimeUtcMs;
    const htf = makeHtfStructures(kClose);

    const prefixResult = evaluateStrategyAstOnCandles({
      candles: fixture.candles.slice(0, k + 1),
      htfStructures: htf,
      strategyVersion: strategy,
      ruleAst: SMC_ICT_BASELINE_RULE_AST,
      nowBarCloseUtcMs: kClose,
      tf: '15m',
    });

    const mutatedFuture = fixture.candles.map((c, idx) =>
      idx > k ? { ...c, open: '999.00', high: '1200.00', low: '10.00', close: '1150.00' } : c,
    );

    const futureMutatedResult = evaluateStrategyAstOnCandles({
      candles: mutatedFuture,
      htfStructures: htf,
      strategyVersion: strategy,
      ruleAst: SMC_ICT_BASELINE_RULE_AST,
      nowBarCloseUtcMs: kClose,
      tf: '15m',
    });

    expect(futureMutatedResult).toEqual(prefixResult);
    for (const s of prefixResult.evaluatedSetups) {
      expect(s.confirmedAtUtc).toBeLessThanOrEqual(kClose);
    }

    // Also test empty causal candles returns clean empty result
    const emptyRes = evaluateStrategyAstOnCandles({
      candles: [],
      htfStructures: [],
      strategyVersion: strategy,
      ruleAst: SMC_ICT_BASELINE_RULE_AST,
      nowBarCloseUtcMs: kClose,
    });
    expect(emptyRes.evaluatedSetups).toEqual([]);
    expect(
      formatRuleAstNodePlainEnglish({
        predicate: 'session_level_swept',
        levels: ['PDH'],
        withinBars: 5,
        closeBackInside: false,
      }),
    ).toContain('wick or close beyond');
  });

  it('fast-check fuzzing: valid random ASTs and OHLCV streams remain crash-free, deterministic, and causal; malformed payloads never crash validator', () => {
    const leafArb: fc.Arbitrary<RuleAstNode> = fc.oneof(
      fc.record({
        predicate: fc.constant('htf_bias' as const),
        tf: fc.constantFrom('1D' as const, '4h' as const, '1h' as const, 'OVERALL' as const),
        equals: fc.constantFrom('BULLISH' as const, 'BEARISH' as const, 'ALIGNED' as const),
      }),
      fc.record({
        predicate: fc.constant('liquidity_swept' as const),
        targets: fc.constant(['OPPOSING_LIQUIDITY'] as Array<'OPPOSING_LIQUIDITY'>),
        withinBars: fc.integer({ min: 1, max: 30 }),
      }),
      fc.record({
        predicate: fc.constant('bos_confirmed' as const),
        tf: fc.constant('ENTRY' as const),
        direction: fc.constantFrom('BULLISH' as const, 'BEARISH' as const, 'ALIGNED' as const),
        withinBars: fc.integer({ min: 1, max: 30 }),
      }),
      fc.record({
        predicate: fc.constant('ob_overlap' as const),
        tf: fc.constant('ENTRY' as const),
        unmitigatedOnly: fc.boolean(),
      }),
      fc.record({
        predicate: fc.constant('fvg_overlap' as const),
        tf: fc.constant('ENTRY' as const),
        unmitigatedOnly: fc.boolean(),
      }),
      fc.record({
        predicate: fc.constant('in_killzone' as const),
        killzones: fc.constant(['NY_AM', 'LONDON_OPEN'] as Array<'NY_AM' | 'LONDON_OPEN'>),
      }),
      fc.record({
        predicate: fc.constant('rr_ratio' as const),
        operator: fc.constant('>=' as const),
        value: fc.constantFrom(1.5, 2.0, 2.5, 3.0),
      }),
    );

    const astArb = fc.letrec((tie) => ({
      node: fc.oneof(
        { depthSize: 'small' },
        leafArb,
        fc.record({
          op: fc.constant('NOT' as const),
          rule: tie('node') as fc.Arbitrary<RuleAstNode>,
        }),
        fc.record({
          op: fc.constantFrom('ALL' as const, 'ANY' as const),
          rules: fc.array(tie('node') as fc.Arbitrary<RuleAstNode>, { minLength: 1, maxLength: 3 }),
        }),
      ),
    }));

    const candleStepArb = fc.record({
      deltaTicks: fc.integer({ min: -400, max: 400 }),
      upperWickTicks: fc.integer({ min: 0, max: 200 }),
      lowerWickTicks: fc.integer({ min: 0, max: 200 }),
    });

    fc.assert(
      fc.property(
        astArb.node,
        fc.array(candleStepArb, { minLength: 8, maxLength: 35 }),
        (rootNode, steps) => {
          const doc: StrategyDslDocument = {
            dslVersion: 1,
            kind: 'strategy_rule_ast',
            root: rootNode,
            confluenceRules: [],
            invalidation: {
              mode: 'POI_DISTAL',
              atrBufferMultiple: 0.1,
              requireCloseInvalidation: true,
            },
            risk: {
              minRrRatio: 2.0,
              maxRiskPerTradePct: 1.0,
              allowedDirections: ['LONG', 'SHORT'],
              allowedTimeframes: ['15m'],
            },
          };

          const validation = validateStrategyAst(doc, SMC_ICT_BASELINE_STRATEGY_DSL_SPEC.params);
          if (!validation.valid) {
            // Bounded depth/node rejection is clean if generator exceeded depth=6
            expect(validation.issues.length).toBeGreaterThan(0);
            return;
          }

          const startUtcMs = Date.UTC(2026, 2, 9, 12, 0, 0);
          let prevClose = 100_00;
          const candles: Candle[] = steps.map((s, i) => {
            const openT = prevClose;
            const closeT = Math.max(100, openT + s.deltaTicks);
            const highT = Math.max(openT, closeT) + s.upperWickTicks;
            const lowT = Math.max(1, Math.min(openT, closeT) - s.lowerWickTicks);
            prevClose = closeT;
            return {
              openTimeUtcMs: startUtcMs + i * 900_000,
              closeTimeUtcMs: startUtcMs + (i + 1) * 900_000,
              open: (openT / 100).toFixed(2),
              high: (highT / 100).toFixed(2),
              low: (lowT / 100).toFixed(2),
              close: (closeT / 100).toFixed(2),
              volume: '100.00',
              isClosed: true,
            };
          });

          const lastClose = candles.at(-1)!.closeTimeUtcMs;
          const strategy = makeStrategy();
          const analysis = onCandleClosed(candles, [], strategy, lastClose);
          const run1 = evaluateStrategyAstOnAnalysis({
            candles,
            htfStructures: [],
            analysis,
            strategyVersion: strategy,
            ruleAst: doc,
            tf: '15m',
          });
          const run2 = evaluateStrategyAstOnAnalysis({
            candles,
            htfStructures: [],
            analysis,
            strategyVersion: strategy,
            ruleAst: doc,
            tf: '15m',
          });

          expect(run1).toEqual(run2);
          expect(run1.strategyHash).toBe(run2.strategyHash);
          expect(run1.inputHash).toBe(run2.inputHash);
          const serialized = JSON.stringify(run1);
          expect(serialized).not.toContain('NaN');
          expect(serialized).not.toContain('Infinity');
          for (const s of run1.evaluatedSetups) {
            expect(s.confirmedAtUtc).toBeLessThanOrEqual(lastClose);
          }
        },
      ),
      { numRuns: 50 },
    );

    // Arbitrary malformed/hostile JSON values never throw uncaught exceptions
    fc.assert(
      fc.property(fc.anything(), (arbitraryInput) => {
        const res = validateStrategyAst(arbitraryInput);
        expect(typeof res.valid).toBe('boolean');
        if (!res.valid) {
          expect(res.issues.length).toBeGreaterThan(0);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('covers validator optional branches, plain-English reverse translation variants, and all evaluator predicate edge cases', () => {
    // 1. validateRuleAstNode invalid Zod shape & deeper confluence rule branch
    const badRuleNode = validateRuleAstNode({ op: 'XOR', rules: [] });
    expect(badRuleNode.valid).toBe(false);
    expect(badRuleNode.issues.length).toBeGreaterThan(0);

    const validRuleNode = validateRuleAstNode({ predicate: 'in_killzone', killzones: ['NY_AM'] });
    expect(validRuleNode.valid).toBe(true);
    expect(validRuleNode.nodeCount).toBe(1);

    expect(() =>
      evaluateStrategyAstOnAnalysis({
        candles: [],
        htfStructures: [],
        analysis: onCandleClosed([], [], makeStrategy(), Date.parse('2026-03-09T15:00:00Z')),
        strategyVersion: makeStrategy(),
        ruleAst: { bad: true },
      }),
    ).toThrow(/Invalid Strategy AST/);

    const deeperConfluence = validateStrategyAst({
      ...SMC_ICT_BASELINE_RULE_AST,
      root: { predicate: 'in_killzone', killzones: ['NY_AM'] },
      confluenceRules: [
        {
          key: 'DEEP_RULE',
          label: 'Nested NOT rule',
          rule: {
            op: 'NOT',
            rule: {
              op: 'NOT',
              rule: { predicate: 'in_killzone', killzones: ['ASIAN'] },
            },
          },
        },
      ],
    });
    expect(deeperConfluence.valid).toBe(true);
    expect(deeperConfluence.maxDepth).toBe(3);

    // 2. Plain-English formatting across all option combinations
    const plainSamples: RuleAstNode[] = [
      { op: 'ALL', rules: [{ predicate: 'htf_bias', tf: '1D', equals: 'NEUTRAL' }] },
      { predicate: 'htf_bias', tf: 'OVERALL', equals: 'ALIGNED', allowChochOverride: true },
      { predicate: 'liquidity_swept', targets: ['EQH', 'BSL'], withinBars: 5 },
      { predicate: 'session_level_swept', levels: ['PDH', 'PWH'], withinBars: 6 },
      { predicate: 'bos_confirmed', tf: '4h', direction: 'BEARISH' },
      {
        predicate: 'choch_confirmed',
        tf: '15m',
        direction: 'BULLISH',
        breakMode: 'wick',
        withinBars: 8,
      },
      { predicate: 'displacement_present', direction: 'BEARISH' },
      { predicate: 'fvg_overlap', tf: '15m', unmitigatedOnly: false },
      { predicate: 'ob_overlap', tf: '15m', unmitigatedOnly: false },
      { predicate: 'rr_ratio', operator: '>=', value: 2.0 },
    ];
    for (const node of plainSamples) {
      expect(formatRuleAstNodePlainEnglish(node).length).toBeGreaterThan(3);
    }

    // 3. Multi-day candles establishing a confirmed PDL, swept on day 2 with CHoCH reversal & FVG
    const startDay1 = Date.parse('2026-03-09T05:00:00Z'); // 00:00 EST (after NY midnight)
    const stepMs = 900_000;
    const day1Bars: Candle[] = Array.from({ length: 96 }, (_, idx) => {
      // Price oscillates 102..106 so Day 1 PDL = 102.00; Day 1 closes at 05:00Z next day (24h * 4 = 96 bars)
      const low = idx === 20 ? 102.0 : 103.0;
      const high = idx === 40 ? 106.0 : 105.0;
      return {
        openTimeUtcMs: startDay1 + idx * stepMs,
        closeTimeUtcMs: startDay1 + (idx + 1) * stepMs,
        open: '104.00',
        high: high.toFixed(2),
        low: low.toFixed(2),
        close: '104.50',
        volume: '100.00',
        isClosed: true,
      };
    });

    // Day 2: sweeps PDL 102.00 (wick 101.50, close 102.40), prints Bearish OB, then bullish displacement + FVG
    const day2Start = startDay1 + 96 * stepMs;
    const day2Raw = [
      { open: 103.5, high: 103.8, low: 101.5, close: 102.4 }, // sweeps PDL 102.00!
      { open: 102.4, high: 102.6, low: 102.1, close: 102.2 }, // bearish OB
      { open: 102.2, high: 106.8, low: 102.15, close: 106.5 }, // bullish displacement
      { open: 106.5, high: 107.2, low: 106.0, close: 107.0 }, // forms bullish FVG between bar[97] & bar[99]
    ];
    const candles = [
      ...day1Bars,
      ...day2Raw.map((b, i) => ({
        openTimeUtcMs: day2Start + i * stepMs,
        closeTimeUtcMs: day2Start + (i + 1) * stepMs,
        open: b.open.toFixed(2),
        high: b.high.toFixed(2),
        low: b.low.toFixed(2),
        close: b.close.toFixed(2),
        volume: '200.00',
        isClosed: true,
      })),
    ];

    const lastClose = candles.at(-1)!.closeTimeUtcMs;
    const htfWithBearishBiasAndPointPoi: ConfirmedHtfStructure[] = [
      {
        id: 'htf_4h_bear_bos',
        tf: '4h',
        kind: 'BOS',
        direction: 'BEARISH',
        anchorTimeUtc: lastClose - 14_400_000,
        confirmedAtUtc: lastClose - 3_600_000,
        price: '103.00',
      },
      {
        id: 'htf_1h_point_ob',
        tf: '1h',
        kind: 'OB',
        direction: 'BULLISH',
        anchorTimeUtc: lastClose - 7_200_000,
        confirmedAtUtc: lastClose - 3_600_000,
        price: '102.30',
      },
    ];

    const edgeDoc: StrategyDslDocument = {
      dslVersion: 1,
      kind: 'strategy_rule_ast',
      root: {
        op: 'ALL',
        rules: [
          {
            predicate: 'htf_bias',
            tf: 'OVERALL',
            equals: 'BULLISH',
            allowChochOverride: true,
            chochLookbackBars: 20,
          },
          {
            predicate: 'session_level_swept',
            levels: ['PDL'],
            withinBars: 8,
            closeBackInside: true,
          },
          {
            predicate: 'liquidity_swept',
            targets: ['PDL', 'EQH'],
            withinBars: 8,
            direction: 'BEARISH',
          },
          { predicate: 'bos_confirmed', tf: '4h', direction: 'BULLISH' },
          { predicate: 'choch_confirmed', tf: '4h', direction: 'BEARISH' },
          { predicate: 'ob_overlap', tf: '1h', direction: 'BULLISH', unmitigatedOnly: true },
          { predicate: 'ob_overlap', tf: '15m', unmitigatedOnly: false },
          { predicate: 'fvg_overlap', tf: '15m', unmitigatedOnly: false, minAtrMultiple: 0.1 },
          { predicate: 'fvg_overlap', tf: '4h', unmitigatedOnly: true },
          { predicate: 'rr_ratio', operator: '<=', value: 1.0 },
          { predicate: 'rr_ratio', operator: 'between', min: 15.0, max: 18.0 },
        ],
      },
      confluenceRules: [],
      invalidation: {
        mode: 'SWING_EXTREME',
        atrBufferMultiple: 0.1,
        requireCloseInvalidation: true,
      },
      risk: {
        minRrRatio: 2.0,
        maxRiskPerTradePct: 1.0,
        allowedDirections: ['LONG', 'SHORT'],
        allowedTimeframes: ['15m'],
      },
    };

    const edgeRes = evaluateStrategyAstOnCandles({
      candles,
      htfStructures: htfWithBearishBiasAndPointPoi,
      strategyVersion: makeStrategy(),
      ruleAst: edgeDoc,
      nowBarCloseUtcMs: lastClose,
      tf: '15m',
    });

    expect(edgeRes.evaluatedSetups.length).toBeGreaterThan(0);
    // Verify trace captured both true (e.g., session_level_swept PDL) and false (e.g., bos_confirmed 4h BULLISH)
    const firstChildren = edgeRes.evaluatedSetups[0]!.rootTrace.children ?? [];
    expect(firstChildren.find((c) => c.predicate === 'session_level_swept')?.passed).toBe(true);
    expect(firstChildren.find((c) => c.predicate === 'bos_confirmed')?.passed).toBe(false);
    expect(
      firstChildren.find((c) => c.predicate === 'fvg_overlap' && c.reason.includes('4h'))?.passed,
    ).toBe(false);
  });
});
