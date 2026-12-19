// ============================================================
// 存储层：Backblaze B2（S3 兼容 API）
// - 桶必须是私有的（Private），绝不开启公开访问。
// - 上传：Worker 用 SigV4 生成预签名 PUT URL，APP 直传 B2，
//   文件字节不经过 Worker（绕开 Worker 请求体大小限制，也更快）。
// - 读取/删除/复制：Worker 用 SigV4 签名请求调用 B2 的 S3 API，
//   密钥只存在 Worker 环境变量里，绝不下发到前端。
// - B2 只支持 SigV4（不支持 v2），aws4fetch 正好用 SigV4。
// - B2 与 Cloudflare 有流量联盟：Worker 从 B2 读取不计 B2 出站费。
// ============================================================

import { AwsClient } from 'aws4fetch';
import type { Env } from './types';

/** 构造 SigV4 签名客户端，区域必须是 B2 桶真实所在区域 */
function s3Client(env: Env): AwsClient {
  return new AwsClient({
    accessKeyId: env.B2_KEY_ID,
    secretAccessKey: env.B2_APP_KEY,
    service: 's3',
    region: env.B2_REGION || 'us-west-004',
  });
}

/** B2 S3 端点（path-style：端点/桶名/对象key） */
function baseUrl(env: Env): string {
  const endpoint = (env.B2_ENDPOINT || 's3.us-west-004.backblazeb2.com').replace(/^https?:\/\//, '').replace(/\/$/, '');
  return `https://${endpoint}/${env.B2_BUCKET}`;
}

/** 对 key 的每一段做 URL 编码，但保留 / 分隔 */
function encodeKey(key: string): string {
  return key.split('/').map(encodeURIComponent).join('/');
}

/**
 * 生成有效期较短的预签名上传 URL。
 * 签名绑定了 Content-Type，APP PUT 时必须带相同的值。
 */
export async function presignUpload(
  env: Env,
  key: string,
  mime: string,
): Promise<string> {
  const url = `${baseUrl(env)}/${encodeKey(key)}`;
  const signed = await s3Client(env).sign(
    url,
    {
      method: 'PUT',
      headers: { 'Content-Type': mime || 'application/octet-stream' },
      aws: { signQuery: true },
    },
  );
  return signed.url;
}

/**
 * 读取对象，可传 Range。返回一个标准 Response（B2 的 S3 GET 响应）。
 * 调用方负责把 Content-Disposition / Content-Type 等改写成想要的值。
 */
export async function getObject(
  env: Env,
  key: string,
  range?: { offset: number; length: number },
): Promise<Response> {
  const url = `${baseUrl(env)}/${encodeKey(key)}`;
  const headers: Record<string, string> = {};
  if (range) {
    headers['Range'] = `bytes=${range.offset}-${range.offset + range.length - 1}`;
  }
  const signed = await s3Client(env).sign(url, { method: 'GET', headers });
  return await fetch(signed.url, { method: 'GET', headers: signed.headers });
}

/** 查询对象是否存在及其大小（S3 HEAD Object） */
export async function headObject(env: Env, key: string): Promise<number | null> {
  const url = `${baseUrl(env)}/${encodeKey(key)}`;
  const signed = await s3Client(env).sign(url, { method: 'HEAD' });
  const resp = await fetch(signed.url, { method: 'HEAD', headers: signed.headers });
  if (!resp.ok) return null;
  const size = Number(resp.headers.get('Content-Length') || 0);
  return Number.isFinite(size) ? size : null;
}

/** 批量删除对象（逐条 S3 DELETE Object） */
export async function deleteObjects(env: Env, keys: string[]): Promise<void> {
  for (const key of keys) {
    const url = `${baseUrl(env)}/${encodeKey(key)}`;
    const signed = await s3Client(env).sign(url, { method: 'DELETE' });
    await fetch(signed.url, { method: 'DELETE', headers: signed.headers });
  }
}

/**
 * S3 CopyObject：在 B2 内部复制对象，用于重命名/移动。
 * 文件字节不经过 Worker，避免大文件传输超时。
 */
export async function copyObject(env: Env, sourceKey: string, destKey: string): Promise<boolean> {
  const url = `${baseUrl(env)}/${encodeKey(destKey)}`;
  const signed = await s3Client(env).sign(url, {
    method: 'PUT',
    headers: { 'x-amz-copy-source': `/${env.B2_BUCKET}/${encodeKey(sourceKey)}` },
  });
  const resp = await fetch(signed.url, { method: 'PUT', headers: signed.headers });
  return resp.ok;
}

/** 复制后立即删除源对象，构成一次"移动" */
export async function moveObject(env: Env, sourceKey: string, destKey: string): Promise<boolean> {
  const ok = await copyObject(env, sourceKey, destKey);
  if (!ok) return false;
  await deleteObjects(env, [sourceKey]);
  return true;
}
