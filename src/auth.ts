// ============================================================
// 鉴权（v2）：共享密钥 + 请求头
// - 全站无账号、无密码、无会话、无 Cookie、无注册、无初始化。
// - 唯一凭证是一把 256 bit 共享密钥 ACCESS_KEY（服务端 secret 保存）。
//   只有内置了这把密钥的自家 APP 才能访问管理接口。
// - APP 每次请求带请求头：X-Cloud-Key: <密钥>
// - 网页端（浏览器）默认不知道密钥，因此打不开管理界面。
// - 比较用 SHA-256 + 恒定时间比较，杜绝时序侧信道与长度泄露。
// ============================================================

import { sha256Hex, constantTimeEqual } from './crypto';
import { jsonError } from './utils';
import type { Env } from './types';

/** 携带访问密钥的请求头名称 */
export const KEY_HEADER = 'X-Cloud-Key';

/**
 * 校验请求是否持有正确的访问密钥。
 * 返回 null 表示通过；否则返回可直接发给客户端的 403 错误 Response。
 * 用法：const denied = requireKey(env, req); if (denied) return denied;
 */
export async function requireKey(env: Env, request: Request): Promise<Response | null> {
  const provided = request.headers.get(KEY_HEADER) ?? '';
  const expected = env.ACCESS_KEY ?? '';
  // 服务端未配置密钥时一律拒绝，避免“空密钥可绕过”
  if (!expected) return jsonError('服务端未配置访问密钥', 403);
  if (!provided) return jsonError('缺少访问凭证', 403);

  // 比较双方哈希（定长 64 位十六进制），避免直接比较明文泄露长度
  const [ph, eh] = await Promise.all([sha256Hex(provided), sha256Hex(expected)]);
  if (!constantTimeEqual(ph, eh)) return jsonError('访问凭证无效', 403);
  return null;
}

/** 供入口层批量判断，逻辑与 requireKey 一致（无所用不到，保留导出以便测试） */
export const KEY_HEADER_NAME = KEY_HEADER;
