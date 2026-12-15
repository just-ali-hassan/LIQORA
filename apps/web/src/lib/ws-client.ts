import {
  WsServerFrameSchema,
  type Timeframe,
  type WsServerFrame,
  type WsTopic,
} from '@liqora/contracts';

export interface WsViewTarget {
  readonly symbol: string;
  readonly tf: Timeframe;
}

export interface WsClientCallbacks {
  readonly initialView?: WsViewTarget;
  readonly excludeTopics?: readonly WsTopic[];
  readonly onConnectionChange: (connected: boolean) => void;
  readonly onFrame: (frame: WsServerFrame) => void;
  readonly onResyncNeeded: (topic: WsTopic | 'reconnect') => void;
}

export interface WsClientHandle {
  readonly setViewTopics: (symbol: string, tf: Timeframe) => void;
  readonly disconnect: () => void;
}

const GLOBAL_TOPICS: readonly WsTopic[] = [
  'system_health',
  'risk_state',
  'mode_state',
  'alerts',
  'execution',
  'turbo',
];

function buildViewTopics(view: WsViewTarget): readonly [WsTopic, WsTopic] {
  const sym = view.symbol.toUpperCase();
  return [`market:${sym}:${view.tf}` as WsTopic, `overlays:${sym}:${view.tf}` as WsTopic];
}

export function connectLiqoraWs(callbacks: WsClientCallbacks): WsClientHandle {
  if (typeof window === 'undefined' || typeof window.WebSocket !== 'function') {
    return {
      setViewTopics: () => {},
      disconnect: () => {},
    };
  }

  let disposed = false;
  let socket: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let hasConnectedOnce = false;
  let activeView: WsViewTarget | null = callbacks.initialView ?? null;
  const lastSeqByTopic = new Map<string, number>();

  const sendFrame = (payload: Record<string, unknown>) => {
    if (socket && socket.readyState === window.WebSocket.OPEN) {
      socket.send(JSON.stringify(payload));
    }
  };

  const scheduleReconnect = () => {
    if (disposed || reconnectTimer !== null) {
      return;
    }
    const delayMs = Math.min(10_000, 1_000 * 2 ** Math.min(attempt, 4));
    attempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      openSocket();
    }, delayMs);
  };

  const onSocketOpen = () => {
    if (disposed || !socket) {
      return;
    }
    attempt = 0;
    callbacks.onConnectionChange(true);
    const excluded = new Set(callbacks.excludeTopics ?? []);
    const initialTopics: WsTopic[] = GLOBAL_TOPICS.filter((topic) => !excluded.has(topic));
    if (activeView) {
      initialTopics.push(...buildViewTopics(activeView));
    }
    sendFrame({
      v: 1,
      op: 'subscribe',
      topics: initialTopics,
    });
    if (hasConnectedOnce) {
      callbacks.onResyncNeeded('reconnect');
    }
    hasConnectedOnce = true;
  };

  const onSocketMessage = (event: MessageEvent) => {
    if (disposed) {
      return;
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(String(event.data)) as unknown;
    } catch {
      return;
    }

    const parsedFrame = WsServerFrameSchema.safeParse(parsedJson);
    if (!parsedFrame.success) {
      return;
    }
    const frame = parsedFrame.data;

    if (frame.kind === 'ping') {
      sendFrame({
        v: 1,
        op: 'pong',
        sentAtUtcMs: frame.sentAtUtcMs,
      });
      return;
    }

    if (frame.kind === 'snapshot_ref') {
      lastSeqByTopic.set(frame.topic, frame.seq);
    } else if (frame.kind === 'delta') {
      const prevSeq = lastSeqByTopic.get(frame.topic);
      if (prevSeq !== undefined && frame.seq > prevSeq + 1) {
        callbacks.onResyncNeeded(frame.topic);
      }
      lastSeqByTopic.set(frame.topic, frame.seq);
    } else if (frame.kind === 'error' && frame.code === 'RESYNC_REQUIRED') {
      callbacks.onResyncNeeded(frame.topic ?? 'reconnect');
    }

    callbacks.onFrame(frame);
  };

  const onSocketClose = () => {
    callbacks.onConnectionChange(false);
    socket = null;
    scheduleReconnect();
  };

  const onSocketError = () => {
    callbacks.onConnectionChange(false);
  };

  const openSocket = () => {
    if (disposed) {
      return;
    }
    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${wsProtocol}//${window.location.host}/ws`;

    try {
      socket = new window.WebSocket(wsUrl);
    } catch {
      callbacks.onConnectionChange(false);
      scheduleReconnect();
      return;
    }

    socket.addEventListener('open', onSocketOpen);
    socket.addEventListener('message', onSocketMessage);
    socket.addEventListener('close', onSocketClose);
    socket.addEventListener('error', onSocketError);
  };

  const onWakeOnline = () => {
    if (!disposed) {
      callbacks.onResyncNeeded('reconnect');
    }
  };

  const onVisibilityChange = () => {
    if (!disposed && typeof document !== 'undefined' && document.visibilityState === 'visible') {
      callbacks.onResyncNeeded('reconnect');
    }
  };

  window.addEventListener('online', onWakeOnline);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  openSocket();

  const setViewTopics = (symbol: string, tf: Timeframe) => {
    const normalized = symbol.toUpperCase();
    if (activeView && activeView.symbol.toUpperCase() === normalized && activeView.tf === tf) {
      return;
    }
    const prevTopics = activeView ? buildViewTopics(activeView) : null;
    activeView = { symbol: normalized, tf };

    if (prevTopics) {
      for (const topic of prevTopics) {
        lastSeqByTopic.delete(topic);
      }
      sendFrame({
        v: 1,
        op: 'unsubscribe',
        topics: [...prevTopics],
      });
    }

    const nextTopics = buildViewTopics(activeView);
    sendFrame({
      v: 1,
      op: 'subscribe',
      topics: [...nextTopics],
    });
  };

  const disconnect = () => {
    disposed = true;
    window.removeEventListener('online', onWakeOnline);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (socket) {
      socket.removeEventListener('open', onSocketOpen);
      socket.removeEventListener('message', onSocketMessage);
      socket.removeEventListener('close', onSocketClose);
      socket.removeEventListener('error', onSocketError);
      socket.close();
      socket = null;
    }
  };

  return {
    setViewTopics,
    disconnect,
  };
}
