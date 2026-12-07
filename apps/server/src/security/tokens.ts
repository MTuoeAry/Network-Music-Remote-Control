/**
 * 凭证生成与校验。
 *
 * 安全约定：
 * - 所有长期凭证（deviceToken / bindingToken）只在签发时明文返回一次，服务端仅存储 SHA-256 摘要。
 * - 绑定二维码凭证（pairingCode）为一次性、短有效期，同样只存摘要。
 * - 凭证使用 CSPRNG 生成，不依赖时间或可预测序列。
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** 令牌字节长度。32 字节 = 256 位熵。 */
const TOKEN_BYTES = 32;

/** 绑定码字节长度。18 字节经 base32 编码后为 29 字符，便于二维码与手动输入。 */
const PAIRING_CODE_BYTES = 18;

/** base32 字母表（去除易混淆的 0/O/1/I）。 */
const BASE32_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** 生成高熵长期凭证。 */
export function generateToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

/** 生成设备 ID。 */
export function generateId(prefix: string): string {
  return `${prefix}_${randomBytes(12).toString('base64url')}`;
}

/**
 * 生成一次性绑定码。
 *
 * 每次取一个字节的低 5 位（0-31），恰好均匀覆盖 32 个字符字母表，
 * 避免直接对非 2 的幂取模造成熵损失。
 */
export function generatePairingCode(): string {
  const bytes = randomBytes(PAIRING_CODE_BYTES);
  let out = '';
  for (const byte of bytes) {
    out += BASE32_ALPHABET[byte & 0x1f];
  }
  return out;
}

/** 计算凭证摘要。服务端存储该值而非明文。 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * 常量时间比较摘要，避免通过响应时间侧信道推断凭证。
 * 长度不同时直接返回 false（摘要长度固定，正常不会走到该分支）。
 */
export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return timingSafeEqual(bufA, bufB);
}
