import { WsServerFrameSchema, type WsServerFrame, type WsTopic } from '@liqora/contracts';

export interface WsClientCallbacks {
  readonly onConnectionChange: (connected: boolean) => void;
  readonly onFrame: (frame: WsServerFrame) => void;
  readonly onResyncNeeded: (topic: WsTopic | 'reconnect') => void;
}

const GLOBAL_TOPICS: readonly WsTopic[] = ['system_health', 'risk_state', 'mode_state', 'alerts'];

export function connectLiqoraWs(callbacks: WsClientCallbacks): () => void {
  if (typeof window === 'undefined' || typeof window.WebSocket !== 'function') {
    return () => {};
  }

  let disposed = false;
  let socket: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let hasConnectedOnce = false;
  const lastSeqByTopic = new Map<string, number>();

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

    socket.addEventListener('open', () => {
      if (disposed || !socket) {
        return;
      }
      attempt = 0;
      callbacks.onConnectionChange(true);
      socket.send(
        JSON.stringify({
          v: 1,
          op: 'subscribe',
          topics: GLOBAL_TOPICS,
        }),
      );
      if (hasConnectedOnce) {
        callbacks.onResyncNeeded('reconnect');
      }
      hasConnectedOnce = true;
    });

    socket.addEventListener('message', (event) => {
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
        if (socket && socket.readyState === window.WebSocket.OPEN) {
          socket.send(
            JSON.stringify({
              v: 1,
              op: 'pong',
              sentAtUtcMs: frame.sentAtUtcMs,
            }),
          );
        }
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
    });

    socket.addEventListener('close', () => {
      callbacks.onConnectionChange(false);
      socket = null;
      scheduleReconnect();
    });

    socket.addEventListener('error', () => {
      callbacks.onConnectionChange(false);
    });
  };

  openSocket();

  return () => {
    disposed = true;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (socket) {
      socket.close();
      socket = null;
    }
  };
}
