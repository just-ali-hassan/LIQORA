/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-web-to-backend-packages',
      severity: 'error',
      comment:
        'apps/web may only import @liqora/contracts; backend, storage, execution, ai-layer, market-data, and risk-engine are forbidden.',
      from: { path: '^apps/web' },
      to: {
        path: '^(apps/backend|packages/(storage|execution|ai-layer|market-data|risk-engine))',
      },
    },
    {
      name: 'no-contracts-to-workspace',
      severity: 'error',
      comment: 'packages/contracts must not import any other workspace package.',
      from: { path: '^packages/contracts' },
      to: { path: '^(apps/|packages/(?!contracts))' },
    },
    {
      name: 'no-analysis-to-impure-packages',
      severity: 'error',
      comment:
        'packages/analysis-engine is pure deterministic math and may only import @liqora/contracts.',
      from: { path: '^packages/analysis-engine' },
      to: {
        path: '^(apps/|packages/(execution|ai-layer|storage|market-data|risk-engine))',
      },
    },
    {
      name: 'no-risk-to-forbidden-packages',
      severity: 'error',
      comment: 'packages/risk-engine may not import execution, ai-layer, market-data, or storage.',
      from: { path: '^packages/risk-engine' },
      to: {
        path: '^(apps/|packages/(execution|ai-layer|market-data|storage))',
      },
    },
    {
      name: 'no-ai-to-forbidden-packages',
      severity: 'error',
      comment: 'packages/ai-layer has zero access to execution, risk-engine, or storage.',
      from: { path: '^packages/ai-layer' },
      to: {
        path: '^(apps/|packages/(execution|risk-engine|storage))',
      },
    },
    {
      name: 'no-paper-to-live-execution',
      severity: 'error',
      comment:
        'Paper trading, backtesting, and replay paths must never import packages/execution/src/live.',
      from: { path: '^packages/execution/src/(paper|backtest|replay)' },
      to: { path: '^packages/execution/src/live' },
    },
    {
      name: 'no-storage-to-runtime-packages',
      severity: 'error',
      comment:
        'packages/storage may only import @liqora/contracts, never runtime engines or backend.',
      from: { path: '^packages/storage' },
      to: {
        path: '^(apps/|packages/(execution|market-data|ai-layer|risk-engine|analysis-engine))',
      },
    },
    {
      name: 'no-mcp-to-execution-or-signers',
      severity: 'error',
      comment:
        'apps/mcp-server is strictly read-only and cannot import execution, risk-engine, or backend.',
      from: { path: '^apps/mcp-server' },
      to: { path: '^(apps/backend|packages/(execution|risk-engine))' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Circular dependencies between modules are forbidden.',
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: {
      path: 'node_modules',
    },
    tsPreCompilationDeps: true,
    tsConfig: {
      fileName: 'tsconfig.json',
    },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['types', 'import', 'default'],
    },
    reporterOptions: {
      text: {
        highlightFocused: true,
      },
    },
  },
};
