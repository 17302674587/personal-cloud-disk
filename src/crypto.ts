// ============================================================
// 加密 / 随机工具
// 基于 Web Crypto API，Workers 原生支持，无 Node 依赖。
// 安全模型（v2）：全站无账号密码，改用一把共享访问密钥（ACCESS_KEY）。
//   - 访问密钥固定存在服务端 secret，APP 内置同一把，请求头携带
//   - 直链 Token 仍是 256 bit 随机能力凭证，数据库只存 SHA-256 哈希
//   - 密钥/Token 比较一律用恒定时间比较，避免时序侧信道
// ============================================================

const enc = new TextEncoder();

/** 字节数组 -> base64url（URL 安全，无 = 填充） */
export function toBase64Url(buf: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < buf.length; i++) binary += String.fromCharCode(buf[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 生成高熵随机 Token，默认 32 字节 = 256 bit，不可猜测 */
export function randomToken(bytes = 32): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** 字节数组 -> 十六进制字符串 */
export function bytesToHex(buf: Uint8Array): string {
  return Array.from(buf).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** SHA-256 摘要（十六进制） */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return bytesToHex(new Uint8Array(digest));
}

/**
 * 恒定时间字符串比较：比较耗时与“第几个字符不同”无关。
 * 用于校验访问密钥与直链 Token，抵御时序侧信道。
 */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
