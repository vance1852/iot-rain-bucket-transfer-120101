// 回环 TCP 取数：分片边界没有消息含义，按换行重组 UTF-8 JSON。
// 断线重连后继续入账；延迟到达的翻转脉冲走同一本账并标记 late。

import { connect, createServer } from 'node:net';
import { StringDecoder } from 'node:string_decoder';

export async function* lineRecords(socket) {
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  for await (const chunk of socket) {
    buffer += decoder.write(chunk);
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) yield JSON.parse(line);
    }
  }
  buffer += decoder.end();
  const tail = buffer.trim();
  if (tail) yield JSON.parse(tail);
}

export function ingestConnection(station, { host = '127.0.0.1', port, reconnectMs = 100, maxAttempts = Infinity, stopAfterStreams = Infinity, signal } = {}) {
  let attempts = 0;
  let stopped = false;
  const onAbort = () => { stopped = true; };
  signal?.addEventListener('abort', onAbort, { once: true });

  return {
    async run() {
      let completed = 0;
      while (!stopped && attempts < maxAttempts) {
        attempts += 1;
        const socket = connect({ host, port });
        try {
          for await (const message of lineRecords(socket)) {
            const { channel, session, record } = message;
            station.ingest(record, { channel, session });
          }
          completed += 1;
          attempts = 0; // 完整读完一次流，重连计数归零
          station.rebuild('TCP 报文流结束后重建');
          if (completed >= stopAfterStreams) return { stopped, completed };
        } catch (err) {
          if (err.code === 'ECONNREFUSED' || err.code === 'ECONNRESET') {
            // 对端正常关闭（已完整收过至少一条流）时结束，不视为故障。
            if (completed > 0) return { stopped, completed };
            await new Promise(r => setTimeout(r, reconnectMs));
            continue;
          }
          throw err;
        }
      }
      if (stopped) return { stopped: true, completed };
      throw new Error(`取数重连 ${maxAttempts} 次仍失败`);
    },
    stop() { stopped = true; },
  };
}

// 本地合成中继：把 wire.json 的会话依次在新连接上原样重放（仅回环用途）。
// once=true 时放完最后一个会话即关闭服务，便于取数侧自然结束。
export function createRelay(wireSessions, { once = false } = {}) {
  let index = 0;
  const relay = createServer(socket => {
    const chunks = wireSessions[Math.min(index++, wireSessions.length - 1)];
    for (const chunk of chunks) socket.write(Buffer.from(chunk, 'hex'));
    socket.end();
    if (once && index >= wireSessions.length) socket.on('close', () => relay.close());
  });
  return relay;
}
