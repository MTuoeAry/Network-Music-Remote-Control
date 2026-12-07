/**
 * WebSocket 链路延迟/抖动模拟代理。
 *
 * 用于在没有公网中继的情况下，量化链路 RTT 对「指令到实机状态回传」耗时的影响。
 * 逐字节转发，但每个 TCP 分片按「单向延迟 + 随机抖动」排队后发出，保持顺序。
 *
 * 用法：
 *   node tools/ws-latency-proxy.mjs <监听端口> <目标端口> [单向延迟ms] [抖动ms]
 *   node tools/ws-latency-proxy.mjs 8799 8787 100 40
 *
 * 上例单向 100ms + 0~40ms 抖动，等效 RTT 约 200–280ms（接近境内跨区域部署）。
 * 稳定性测试则用：node stability-test.mjs ws://127.0.0.1:8799/ws <绑定码> 20
 */

import net from 'node:net';

const listenPort = Number.parseInt(process.argv[2] ?? '', 10);
const targetPort = Number.parseInt(process.argv[3] ?? '', 10);
const oneWayDelayMs = Number.parseInt(process.argv[4] ?? '100', 10);
const jitterMs = Number.parseInt(process.argv[5] ?? '20', 10);

if (!Number.isInteger(listenPort) || !Number.isInteger(targetPort)) {
  console.error('用法: node ws-latency-proxy.mjs <监听端口> <目标端口> [单向延迟ms] [抖动ms]');
  process.exit(1);
}

/**
 * 单向延迟转发：分片入队，按到期时间顺序发出。
 */
function delayedPipe(from, to) {
  const queue = [];
  let timer = null;

  function schedule() {
    if (timer !== null || queue.length === 0) return;
    const wait = Math.max(0, queue[0].due - Date.now());
    timer = setTimeout(() => {
      timer = null;
      const item = queue.shift();
      if (!to.destroyed) to.write(item.chunk);
      schedule();
    }, wait);
  }

  from.on('data', (chunk) => {
    queue.push({ due: Date.now() + oneWayDelayMs + Math.random() * jitterMs, chunk });
    schedule();
  });

  from.on('end', () => {
    // 等队列排空后再半关闭，避免尾部数据被截断
    const drain = () => {
      if (queue.length > 0) {
        setTimeout(drain, 10);
        return;
      }
      if (!to.destroyed) to.end();
    };
    drain();
  });

  from.on('error', () => {
    if (!to.destroyed) to.destroy();
  });
}

const server = net.createServer((client) => {
  client.setNoDelay(true);
  const upstream = net.connect(targetPort, '127.0.0.1');
  upstream.setNoDelay(true);

  delayedPipe(client, upstream);
  delayedPipe(upstream, client);

  upstream.on('error', () => {
    if (!client.destroyed) client.destroy();
  });
  client.on('error', () => {
    if (!upstream.destroyed) upstream.destroy();
  });
});

server.listen(listenPort, '127.0.0.1', () => {
  const rttLow = oneWayDelayMs * 2;
  const rttHigh = (oneWayDelayMs + jitterMs) * 2;
  console.log(
    `latency proxy 127.0.0.1:${listenPort} -> 127.0.0.1:${targetPort} ` +
      `单向 ${oneWayDelayMs}ms + 抖动 0~${jitterMs}ms（等效 RTT ${rttLow}–${rttHigh}ms）`,
  );
});
