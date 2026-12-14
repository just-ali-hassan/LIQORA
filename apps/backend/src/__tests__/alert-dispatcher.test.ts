import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { Clock } from '@liqora/contracts';
import { bootStorage } from '@liqora/storage';
import {
  AlertDispatcher,
  TelegramOutboundClient,
  createBackendLogger,
  type TelegramFetchFn,
} from '../index.js';

class VirtualClock implements Clock {
  #now: number;

  constructor(initialUtcMs: number) {
    this.#now = initialUtcMs;
  }

  nowUtcMs(): number {
    return this.#now;
  }

  advanceBy(ms: number): void {
    this.#now += ms;
  }
}

function createJsonResponse(
  body: unknown,
  status = 200,
  headers?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('Outbound Telegram & AlertDispatcher (Phase 7 Slice 7A)', () => {
  it('1. dispatches local + outbound-only Telegram alerts, scrubs balances/URLs, and logs AlertDispatched', async () => {
    const clock = new VirtualClock(1_765_480_000_000);
    const storage = await bootStorage({
      dbPath: ':memory:',
      clock,
    });

    const syntheticToken = ['987654321', ':AAHTestTelegramBotToken1234567890abcdef'].join('');
    const syntheticChatId = '777888999';

    try {
      storage.repos.settings.set('alerts', {
        inAppToasts: true,
        audioChime: true,
        browserNotifications: false,
        telegramEnabled: true,
        minGradeForAlert: 'A',
      });

      const calls: Array<{ url: string; body: string }> = [];
      const tgFetch: TelegramFetchFn = async (url, init) => {
        calls.push({ url, body: String(init?.body ?? '') });
        return createJsonResponse({ ok: true, result: { message_id: 4201 } });
      };

      const tgClient = new TelegramOutboundClient({
        botToken: syntheticToken,
        chatId: syntheticChatId,
        clock,
        fetchFn: tgFetch,
      });

      const dispatcher = new AlertDispatcher({
        alertsRepo: storage.repos.alerts,
        settingsRepo: storage.repos.settings,
        clock,
        telegramClient: tgClient,
      });

      const outcome = await dispatcher.dispatch({
        eventType: 'SETUP_DETECTED',
        severity: 'INFO',
        symbol: 'BTCUSDT',
        tf: '15m',
        dedupKey: 'signal:01J0000000000000000000SG01',
        grade: 'A+',
        direction: 'LONG',
        title: 'A+ LONG Setup Detected',
        message:
          'BTCUSDT 15m OB confirmed. balance: $12,345.67 equity: 25000 USDT on https://desktop.tailnet.ts.net/chart',
        screenRef: '/signals',
        payload: {
          signalId: '01J0000000000000000000SG01',
          balance: '12345.67',
          equity: '25000.00',
          hostUrl: 'https://desktop.tailnet.ts.net',
        },
      });

      expect(outcome.matched).toBe(true);
      expect(outcome.alert).not.toBeNull();
      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toBe(`https://api.telegram.org/bot${syntheticToken}/sendMessage`);
      expect(calls[0]?.url).not.toContain('getUpdates');
      expect(calls[0]?.url).not.toContain('setWebhook');

      const sentPayload = JSON.parse(calls[0]?.body ?? '{}') as { chat_id?: string; text?: string };
      expect(sentPayload.chat_id).toBe(syntheticChatId);
      expect(sentPayload.text).toContain('BTCUSDT | 15m | LONG | Grade A+');
      expect(sentPayload.text).toContain('Screen: /signals');
      expect(sentPayload.text).not.toContain('12,345.67');
      expect(sentPayload.text).not.toContain('25000');
      expect(sentPayload.text).not.toContain('tailnet.ts.net');
      expect(sentPayload.text).not.toContain(syntheticToken);

      const tgDelivery = outcome.alert?.deliveries?.find((d) => d.channel === 'TELEGRAM');
      expect(tgDelivery?.status).toBe('SENT');
      expect(tgDelivery?.providerMessageId).toBe('4201');

      const auditPage = storage.repos.audit.list({ eventType: 'AlertDispatched' });
      expect(auditPage.items.length).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(auditPage.items)).not.toContain(syntheticToken);
      expect(storage.repos.audit.verifyHashChain().valid).toBe(true);
    } finally {
      storage.close();
    }
  });

  it('2. retries 5xx/429/timeout failures, logs AlertDeliveryFailed, and redacts TELEGRAM_BOT_TOKEN everywhere', async () => {
    vi.useFakeTimers();
    const clock = new VirtualClock(1_765_480_100_000);
    const storage = await bootStorage({
      dbPath: ':memory:',
      clock,
    });

    const syntheticToken = ['123456789', ':AAHSecretBotTokenABCDEFGHIJKLMNOPQRSTUVWXYZ'].join('');
    const syntheticChatId = '111222333';

    const logChunks: string[] = [];
    const stream = new PassThrough();
    stream.on('data', (chunk: Buffer) => {
      logChunks.push(chunk.toString('utf8'));
    });
    const logger = createBackendLogger({ nodeEnv: 'test', level: 'info', destination: stream });

    try {
      storage.repos.settings.set('alerts', {
        inAppToasts: true,
        audioChime: false,
        browserNotifications: false,
        telegramEnabled: true,
        minGradeForAlert: 'B',
      });

      // Case A: 502 then 200 retry succeeds
      let attempt502 = 0;
      const retryClient = new TelegramOutboundClient({
        botToken: syntheticToken,
        chatId: syntheticChatId,
        clock,
        maxAttempts: 2,
        retryDelayMs: 50,
        delayFn: async (ms) => {
          clock.advanceBy(ms);
        },
        fetchFn: async () => {
          attempt502 += 1;
          if (attempt502 === 1) {
            return createJsonResponse({ ok: false, description: 'Bad Gateway' }, 502);
          }
          return createJsonResponse({ ok: true, result: { message_id: 9002 } });
        },
      });

      const dispatcherA = new AlertDispatcher({
        alertsRepo: storage.repos.alerts,
        settingsRepo: storage.repos.settings,
        clock,
        telegramClient: retryClient,
        logger,
      });

      const resA = await dispatcherA.dispatch({
        eventType: 'ORDER_FILLED',
        severity: 'INFO',
        symbol: 'ETHUSDT',
        tf: '1h',
        dedupKey: 'order:lq-01J00000000000000000000001',
        grade: null,
        direction: null,
        title: 'Paper Order Filled',
        message: 'Filled ETHUSDT limit order.',
        screenRef: '/paper',
        payload: {},
      });
      const tgA = resA.alert?.deliveries?.find((d) => d.channel === 'TELEGRAM');
      expect(tgA?.status).toBe('SENT');
      expect(tgA?.attemptCount).toBe(2);

      // Case B: Persistent timeout -> FAILED delivery + AlertDeliveryFailed audit + token redacted
      const hangingClient = new TelegramOutboundClient({
        botToken: syntheticToken,
        chatId: syntheticChatId,
        clock,
        timeoutMs: 40,
        maxAttempts: 2,
        retryDelayMs: 10,
        delayFn: async (ms) => {
          clock.advanceBy(ms);
        },
        fetchFn: (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(
                new Error(
                  `Fetch aborted for https://api.telegram.org/bot${syntheticToken}/sendMessage`,
                ),
              );
            });
          }),
      });

      const dispatcherB = new AlertDispatcher({
        alertsRepo: storage.repos.alerts,
        settingsRepo: storage.repos.settings,
        clock,
        telegramClient: hangingClient,
        logger,
      });

      const promiseB = dispatcherB.dispatch({
        eventType: 'FEED_STALE',
        severity: 'WARNING',
        symbol: 'BTCUSDT',
        tf: '15m',
        dedupKey: null,
        grade: null,
        direction: null,
        title: 'Feed Stale',
        message: 'BTCUSDT stream silent > 15s.',
        screenRef: '/chart',
        payload: { botToken: syntheticToken },
      });

      await vi.advanceTimersByTimeAsync(100);
      const resB = await promiseB;
      const tgB = resB.alert?.deliveries?.find((d) => d.channel === 'TELEGRAM');
      expect(tgB?.status).toBe('FAILED');
      expect(tgB?.attemptCount).toBe(2);
      expect(tgB?.errorMessage).not.toContain(syntheticToken);
      expect(tgB?.errorMessage).toContain('[REDACTED]');

      // Verify local toast still succeeded even when Telegram failed
      const toastB = resB.alert?.deliveries?.find((d) => d.channel === 'IN_APP_TOAST');
      expect(toastB?.status).toBe('SENT');

      const failedAudits = storage.repos.audit.list({ eventType: 'AlertDeliveryFailed' });
      expect(failedAudits.items).toHaveLength(1);
      expect(failedAudits.items[0]?.payloadJson).not.toContain(syntheticToken);
      expect(logChunks.join('')).not.toContain(syntheticToken);
      expect(storage.repos.audit.verifyHashChain().valid).toBe(true);
    } finally {
      vi.useRealTimers();
      storage.close();
    }
  });

  it('3. enforces dedupKey, per-(eventType, symbol) cooldown, channel rate-limits, and rule filtering', async () => {
    const clock = new VirtualClock(1_765_480_500_000);
    const storage = await bootStorage({
      dbPath: ':memory:',
      clock,
    });

    try {
      storage.repos.settings.set('alerts', {
        inAppToasts: true,
        audioChime: true,
        browserNotifications: false,
        telegramEnabled: true,
        minGradeForAlert: 'A',
      });

      let sendCount = 0;
      const tgClient = new TelegramOutboundClient({
        botToken: ['111222333', ':AAHSyntheticTestToken1234567890abcdef'].join(''),
        chatId: '555666',
        clock,
        fetchFn: async () => {
          sendCount += 1;
          return createJsonResponse({ ok: true, result: { message_id: sendCount } });
        },
      });

      const dispatcher = new AlertDispatcher({
        alertsRepo: storage.repos.alerts,
        settingsRepo: storage.repos.settings,
        clock,
        telegramClient: tgClient,
        defaultCooldownMs: 60_000,
        telegramRateLimit: { maxPerWindow: 2, windowMs: 120_000 },
      });

      // Rule filtering: create rule restricting SETUP_DETECTED to BTCUSDT grade A+
      storage.repos.alerts.createRule(
        {
          name: 'BTC A+ only',
          eventType: 'SETUP_DETECTED',
          isEnabled: true,
          minGrade: 'A+',
          symbols: ['BTCUSDT'],
          channels: {
            inAppToast: true,
            audioChime: false,
            browserNotification: false,
            telegram: true,
          },
          cooldownMs: 60_000,
        },
        { source: 'test:rules' },
      );

      // ETHUSDT or Grade A does not match rule
      const skippedSymbol = await dispatcher.dispatch({
        eventType: 'SETUP_DETECTED',
        severity: 'INFO',
        symbol: 'ETHUSDT',
        tf: '15m',
        dedupKey: 'signal:eth-1',
        grade: 'A+',
        direction: 'LONG',
        title: 'ETH Setup',
        message: 'Should be filtered out by rule.',
        screenRef: '/signals',
        payload: {},
      });
      expect(skippedSymbol.matched).toBe(false);
      expect(sendCount).toBe(0);

      // First BTC A+ setup sends
      const firstSetup = await dispatcher.dispatch({
        eventType: 'SETUP_DETECTED',
        severity: 'INFO',
        symbol: 'BTCUSDT',
        tf: '15m',
        dedupKey: 'signal:btc-1',
        grade: 'A+',
        direction: 'LONG',
        title: 'BTC A+ Setup',
        message: 'Confirmed 6/6.',
        screenRef: '/signals',
        payload: {},
      });
      expect(firstSetup.alert?.deliveries?.find((d) => d.channel === 'TELEGRAM')?.status).toBe(
        'SENT',
      );
      expect(sendCount).toBe(1);

      // Duplicate dedupKey suppressed even after cooldown (60s) expires
      clock.advanceBy(65_000);
      const dupSetup = await dispatcher.dispatch({
        eventType: 'SETUP_DETECTED',
        severity: 'INFO',
        symbol: 'BTCUSDT',
        tf: '15m',
        dedupKey: 'signal:btc-1',
        grade: 'A+',
        direction: 'LONG',
        title: 'BTC A+ Setup Repeat',
        message: 'Duplicate signal.',
        screenRef: '/signals',
        payload: {},
      });
      const dupTg = dupSetup.alert?.deliveries?.find((d) => d.channel === 'TELEGRAM');
      expect(dupTg?.status).toBe('SUPPRESSED_COOLDOWN');
      expect(dupTg?.suppressedReason).toBe('DUPLICATE_DEDUP_KEY');
      expect(sendCount).toBe(1);

      // Transition cooldown on FEED_STALE BTCUSDT (60s)
      const stale1 = await dispatcher.dispatch({
        eventType: 'FEED_STALE',
        severity: 'WARNING',
        symbol: 'BTCUSDT',
        tf: null,
        dedupKey: null,
        grade: null,
        direction: null,
        title: 'Feed Stale',
        message: 'Silent 15s.',
        screenRef: '/chart',
        payload: {},
      });
      expect(stale1.alert?.deliveries?.find((d) => d.channel === 'TELEGRAM')?.status).toBe('SENT');
      expect(sendCount).toBe(2);

      // Within 60s cooldown -> suppressed
      clock.advanceBy(30_000);
      const stale2 = await dispatcher.dispatch({
        eventType: 'FEED_STALE',
        severity: 'WARNING',
        symbol: 'BTCUSDT',
        tf: null,
        dedupKey: null,
        grade: null,
        direction: null,
        title: 'Feed Stale Flap',
        message: 'Flapping.',
        screenRef: '/chart',
        payload: {},
      });
      expect(stale2.alert?.deliveries?.find((d) => d.channel === 'TELEGRAM')?.status).toBe(
        'SUPPRESSED_COOLDOWN',
      );
      expect(
        stale2.alert?.deliveries?.find((d) => d.channel === 'TELEGRAM')?.suppressedReason,
      ).toBe('COOLDOWN_ACTIVE');

      // Different symbol (ETHUSDT) hits Telegram per-channel sliding-window rate limit (max 2 in 120s)
      const ethStale = await dispatcher.dispatch({
        eventType: 'FEED_STALE',
        severity: 'WARNING',
        symbol: 'ETHUSDT',
        tf: null,
        dedupKey: null,
        grade: null,
        direction: null,
        title: 'ETH Feed Stale',
        message: 'Rate limit test.',
        screenRef: '/chart',
        payload: {},
      });
      const ethTg = ethStale.alert?.deliveries?.find((d) => d.channel === 'TELEGRAM');
      expect(ethTg?.status).toBe('SUPPRESSED_COOLDOWN');
      expect(ethTg?.suppressedReason).toBe('CHANNEL_RATE_LIMIT');
      expect(sendCount).toBe(2);

      // Advance past 120s window -> rate limit resets
      clock.advanceBy(130_000);
      const emergency = await dispatcher.dispatch({
        eventType: 'EMERGENCY_STOP_ENGAGED',
        severity: 'CRITICAL',
        symbol: null,
        tf: null,
        dedupKey: null,
        grade: null,
        direction: null,
        title: 'Emergency Stop Engaged',
        message: 'New entries blocked.',
        screenRef: '/execution',
        payload: {},
      });
      expect(emergency.alert?.deliveries?.find((d) => d.channel === 'TELEGRAM')?.status).toBe(
        'SENT',
      );
      expect(sendCount).toBe(3);

      // Acknowledge & list alerts
      if (emergency.alert) {
        const acked = storage.repos.alerts.acknowledgeAlert(emergency.alert.id);
        expect(acked.acknowledged).toBe(true);
      }
      const listed = storage.repos.alerts.listAlerts({ acknowledged: true });
      expect(listed.items).toHaveLength(1);
    } finally {
      storage.close();
    }
  });
});
