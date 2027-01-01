// 只允许一条加密的 DataChannel 媒体描述。这里不保存或记录 SDP，
// 由收发端的 WebRTC 实现进一步核验 ICE、指纹和 DTLS 协商。
function privateIPv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255))
    return false;
  const [a, b] = parts.map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function candidateAddress(line: string): string | null {
  const fields = line.split(' ');
  const [foundation, component, transport, priority, ip, port, typ, kind] = fields;
  if (
    fields.length < 8 ||
    fields.length % 2 ||
    !/^a=candidate:[a-zA-Z0-9+/._-]{1,64}$/.test(foundation) ||
    component !== '1' ||
    transport.toLowerCase() !== 'udp' ||
    !/^\d{1,10}$/.test(priority) ||
    Number(priority) > 4294967295 ||
    !privateIPv4(ip) ||
    !/^[1-9]\d{0,4}$/.test(port) ||
    Number(port) > 65535 ||
    typ !== 'typ' ||
    kind !== 'host'
  )
    return null;
  // 不允许 raddr/rport 等额外地址，也不允许改写候选类型。
  for (let i = 8; i < fields.length; i += 2) {
    if (fields[i] === 'ufrag' && /^[a-zA-Z0-9+/_-]{1,256}$/.test(fields[i + 1])) continue;
    if (!/^(generation|network-id|network-cost)$/.test(fields[i]) || !/^\d{1,10}$/.test(fields[i + 1]))
      return null;
  }
  return ip;
}

export function isLanSdp(value: unknown, kind: 'offer' | 'answer'): value is string {
  // 接受 ASCII 子集，因此字节数等于字符串长度。排除嵌入的回车和隐式续行。
  if (typeof value !== 'string' || value.length > 12 * 1024) return false;
  const lines = value.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  if (lines[0] !== 'v=0') return false;
  const candidates = new Set<string>();
  let media = false;
  let address: string | undefined;
  let origin: string | undefined;
  for (const line of lines) {
    if (!/^[a-z]=[ -~]+$/.test(line)) return false;
    if (line.startsWith('m=')) {
      if (
        media ||
        !/^m=application \d{1,5} (?:UDP\/DTLS\/SCTP webrtc-datachannel|DTLS\/SCTP \d{1,5})$/.test(line)
      )
        return false;
      media = true;
    } else if (line.startsWith('c=')) {
      if (address !== undefined || !line.startsWith('c=IN IP4 ')) return false;
      address = line.slice('c=IN IP4 '.length);
    } else if (line.startsWith('o=')) {
      if (origin !== undefined || !/^o=\S+ \d+ \d+ IN IP4 [\d.]+$/.test(line)) return false;
      origin = line.split(' ').at(-1);
    } else if (line.startsWith('a=candidate:')) {
      if (!media || kind !== 'offer') return false;
      const ip = candidateAddress(line);
      if (!ip) return false;
      candidates.add(ip);
    } else if (line.startsWith('a=')) {
      if (
        !/^a=(?:group|mid|ice-ufrag|ice-pwd|ice-options|fingerprint|setup|sctp-port|sctpmap|max-message-size|msid-semantic):/.test(
          line,
        ) &&
        !/^a=(?:end-of-candidates|ice-lite|extmap-allow-mixed|sendrecv|bundle-only)$/.test(line)
      )
        return false;
    } else if (!/^[vstb]=/.test(line)) return false;
  }
  return (
    media &&
    (kind === 'answer' || candidates.size > 0) &&
    address !== undefined &&
    (address === '0.0.0.0' || candidates.has(address)) &&
    (!origin || origin === '127.0.0.1' || origin === '0.0.0.0' || candidates.has(origin))
  );
}
