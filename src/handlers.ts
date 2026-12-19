// ============================================================
// API 处理器（v2：无账号体系，共享密钥鉴权）
// 公开接口仅：/d/:token（直链下载）
// 其余全部先经过 requireKey 校验 X-Cloud-Key 请求头，
// 杜绝“页面要登录、接口不用登录”以及浏览器绕过。
// ============================================================

import { randomToken, sha256Hex } from './crypto';
import {
  getFileByPath, listFiles, searchFiles, insertFile, updateFileMeta, deleteFile,
  getSubtree, rewritePaths,
  createLink, getLinkByHash, listLinks, revokeLink, deleteLink, revokeLinksForPaths,
} from './db';
import { requireKey } from './auth';
import {
  jsonOk, jsonError, normalizePath, safeName, joinPath, dirname,
  parseRange, contentDisposition, guessMime, newId,
} from './utils';
import { presignUpload, getObject, headObject, deleteObjects, moveObject } from './storage';
import type { Env, FileItem, LinkItem } from './types';

type Body = Record<string, unknown>;

async function readBody(request: Request): Promise<Body> {
  try { return await request.json() as Body; } catch { return {}; }
}

// ------------------------------------------------------------
// 文件管理（全部需密钥）
// ------------------------------------------------------------

/** 文件列表 / 搜索 / 分页 */
export async function handleListFiles(request: Request, env: Env): Promise<Response> {
  const denied = await requireKey(env, request);
  if (denied) return denied;
  const url = new URL(request.url);
  const path = normalizePath(url.searchParams.get('path') ?? '');
  const search = (url.searchParams.get('search') ?? '').trim();
  const page = Math.max(1, parseInt(url.searchParams.get('page') ?? '1', 10) || 1);
  const pageSize = Math.min(200, Math.max(1, parseInt(url.searchParams.get('pageSize') ?? '50', 10) || 50));

  if (search) {
    const items = await searchFiles(env.DB, search, pageSize);
    return jsonOk({ items, total: items.length, page, pageSize, path, search });
  }
  const { items, total } = await listFiles(env.DB, path, '', (page - 1) * pageSize, pageSize);
  return jsonOk({ items, total, page, pageSize, path, search: '' });
}

/** 新建文件夹 */
export async function handleCreateFolder(request: Request, env: Env): Promise<Response> {
  const denied = await requireKey(env, request);
  if (denied) return denied;
  const body = await readBody(request);
  const parent = normalizePath(String(body.parent ?? ''));
  const name = safeName(String(body.name ?? ''));
  if (!name) return jsonError('名称不能为空', 400);
  const path = joinPath(parent, name);
  if (parent && !await getFileByPath(env.DB, parent)) return jsonError('父目录不存在', 404);
  if (await getFileByPath(env.DB, path)) return jsonError('同名项目已存在', 409);
  const now = Date.now();
  await insertFile(env.DB, {
    id: newId(), name, path, parent, is_dir: true, size: 0, mime: null,
    created_at: now, updated_at: now,
  });
  return jsonOk({ path });
}

/** 第一步：申请预签名上传 URL（临时凭证，文件字节直传 R2） */
export async function handlePresign(request: Request, env: Env): Promise<Response> {
  const denied = await requireKey(env, request);
  if (denied) return denied;
  const body = await readBody(request);
  const parent = normalizePath(String(body.parent ?? ''));
  const name = safeName(String(body.name ?? ''));
  const size = Number(body.size);
  const mime = String(body.mime ?? guessMime(name));
  if (!name) return jsonError('文件名不能为空', 400);
  if (!Number.isFinite(size) || size <= 0) return jsonError('文件大小无效', 400);
  const key = joinPath(parent, name);
  if (parent && !await getFileByPath(env.DB, parent)) return jsonError('父目录不存在', 404);

  const uploadUrl = await presignUpload(env, key, mime);
  return jsonOk({ uploadUrl, key, method: 'PUT', headers: { 'Content-Type': mime } });
}

/** 第二步：上传完成后登记元数据（以 R2 实际大小为准） */
export async function handleUploadComplete(request: Request, env: Env): Promise<Response> {
  const denied = await requireKey(env, request);
  if (denied) return denied;
  const body = await readBody(request);
  const key = normalizePath(String(body.key ?? ''));
  const name = safeName(String(body.name ?? '')) || key.split('/').pop() || 'file';
  const mime = String(body.mime ?? guessMime(name));
  const size = await headObject(env, key);
  if (size == null) return jsonError('未找到已上传的对象', 400);
  const now = Date.now();
  const existing = await getFileByPath(env.DB, key);
  if (existing) {
    await updateFileMeta(env.DB, key, name, size, mime, now);
  } else {
    await insertFile(env.DB, {
      id: newId(), name, path: key, parent: dirname(key), is_dir: false,
      size, mime, created_at: now, updated_at: now,
    });
  }
  return jsonOk({ path: key, size });
}

/** 重命名（文件与文件夹均可，R2 内部复制不经过 Worker） */
export async function handleRename(request: Request, env: Env): Promise<Response> {
  const denied = await requireKey(env, request);
  if (denied) return denied;
  const body = await readBody(request);
  const path = normalizePath(String(body.path ?? ''));
  const newName = safeName(String(body.newName ?? ''));
  if (!newName) return jsonError('新名称不能为空', 400);
  const item = await getFileByPath(env.DB, path);
  if (!item) return jsonError('文件不存在', 404);
  const parent = dirname(path);
  const newPath = joinPath(parent, newName);
  if (newPath === path) return jsonOk({ path });
  if (await getFileByPath(env.DB, newPath)) return jsonError('同名项目已存在', 409);

  if (item.is_dir) {
    const subtree = await getSubtree(env.DB, path);
    for (const node of subtree) {
      const dest = newPath + node.path.slice(path.length);
      if (!node.is_dir) {
        const ok = await moveObject(env, node.path, dest);
        if (!ok) return jsonError('移动失败：R2 复制出错', 500);
      }
    }
    await rewritePaths(env.DB, path, newPath);
    for (const node of subtree.filter((n) => !n.is_dir)) {
      const dest = newPath + node.path.slice(path.length);
      await env.DB.prepare('UPDATE links SET file_path = ? WHERE file_path = ?').bind(dest, node.path).run();
    }
  } else {
    const ok = await moveObject(env, path, newPath);
    if (!ok) return jsonError('重命名失败：R2 复制出错', 500);
    await env.DB.prepare('UPDATE files SET path = ?, name = ?, updated_at = ? WHERE path = ?')
      .bind(newPath, newName, Date.now(), path).run();
    await env.DB.prepare('UPDATE links SET file_path = ? WHERE file_path = ?').bind(newPath, path).run();
  }
  return jsonOk({ path: newPath });
}

/** 移动到目标文件夹（targetParent 传 '' 表示根目录） */
export async function handleMove(request: Request, env: Env): Promise<Response> {
  const denied = await requireKey(env, request);
  if (denied) return denied;
  const body = await readBody(request);
  const path = normalizePath(String(body.path ?? ''));
  const targetParent = normalizePath(String(body.targetParent ?? ''));
  const item = await getFileByPath(env.DB, path);
  if (!item) return jsonError('文件不存在', 404);
  if (targetParent === path || targetParent.startsWith(path + '/')) return jsonError('不能移动到自己内部', 400);
  if (targetParent && !await getFileByPath(env.DB, targetParent)) return jsonError('目标文件夹不存在', 404);
  const name = path.split('/').pop() ?? '';
  const newPath = joinPath(targetParent, name);
  if (newPath === path) return jsonOk({ path });
  if (await getFileByPath(env.DB, newPath)) return jsonError('目标位置存在同名项目', 409);

  if (item.is_dir) {
    const subtree = await getSubtree(env.DB, path);
    for (const node of subtree) {
      const dest = newPath + node.path.slice(path.length);
      if (!node.is_dir) {
        const ok = await moveObject(env, node.path, dest);
        if (!ok) return jsonError('移动失败', 500);
      }
    }
    await rewritePaths(env.DB, path, newPath);
    for (const node of subtree.filter((n) => !n.is_dir)) {
      const dest = newPath + node.path.slice(path.length);
      await env.DB.prepare('UPDATE links SET file_path = ? WHERE file_path = ?').bind(dest, node.path).run();
    }
  } else {
    const ok = await moveObject(env, path, newPath);
    if (!ok) return jsonError('移动失败', 500);
    await env.DB.prepare('UPDATE files SET path = ?, parent = ?, updated_at = ? WHERE path = ?')
      .bind(newPath, targetParent, Date.now(), path).run();
    await env.DB.prepare('UPDATE links SET file_path = ? WHERE file_path = ?').bind(newPath, path).run();
  }
  return jsonOk({ path: newPath });
}

/** 删除（文件夹递归）：删 R2 对象 + D1 记录 + 吊销相关直链 */
export async function handleDelete(request: Request, env: Env): Promise<Response> {
  const denied = await requireKey(env, request);
  if (denied) return denied;
  const body = await readBody(request);
  const path = normalizePath(String(body.path ?? ''));
  const item = await getFileByPath(env.DB, path);
  if (!item) return jsonError('文件不存在', 404);
  const subtree = await getSubtree(env.DB, path);
  await deleteObjects(env, subtree.filter((n) => !n.is_dir).map((n) => n.path));
  for (const node of subtree) await deleteFile(env.DB, node.path);
  await revokeLinksForPaths(env.DB, subtree.map((n) => n.path), Date.now());
  return jsonOk({ deleted: subtree.length });
}

/** 管理端下载（需密钥），与公开直链共用发送逻辑 */
export async function handleAdminDownload(request: Request, env: Env): Promise<Response> {
  const denied = await requireKey(env, request);
  if (denied) return denied;
  const url = new URL(request.url);
  const path = normalizePath(url.searchParams.get('path') ?? '');
  const item = await getFileByPath(env.DB, path);
  if (!item || item.is_dir) return jsonError('文件不存在', 404);
  return await serveFile(env, item, request);
}

// ------------------------------------------------------------
// 直链管理（需密钥）
// ------------------------------------------------------------

/** 生成直链：256 bit 随机 Token，一律永久有效（忽略 expiresIn 参数） */
export async function handleCreateLink(request: Request, env: Env): Promise<Response> {
  const denied = await requireKey(env, request);
  if (denied) return denied;
  const body = await readBody(request);
  const path = normalizePath(String(body.path ?? ''));
  const item = await getFileByPath(env.DB, path);
  if (!item || item.is_dir) return jsonError('文件不存在', 404);

  // 所有直链均为永久有效，不做过期限制
  const expiresAt: number | null = null;

  const token = randomToken(32);
  const link: LinkItem = {
    token, token_hash: await sha256Hex(token), file_path: item.path, file_name: item.name,
    created_at: Date.now(), expires_at: expiresAt, status: 'active', revoked_at: null,
  };
  await createLink(env.DB, link);
  const url = new URL(`/d/${token}`, request.url).toString();
  return jsonOk({ token, url, expiresAt });
}

/** 直链列表：返回含明文 Token（能力凭证），便于再次复制 */
export async function handleListLinks(request: Request, env: Env): Promise<Response> {
  const denied = await requireKey(env, request);
  if (denied) return denied;
  const links = await listLinks(env.DB);
  return jsonOk({ links });
}

/** 吊销直链：按 token_hash */
export async function handleRevokeLink(request: Request, env: Env): Promise<Response> {
  const denied = await requireKey(env, request);
  if (denied) return denied;
  const body = await readBody(request);
  const hash = String(body.tokenHash ?? '');
  if (!hash) return jsonError('缺少 tokenHash', 400);
  await revokeLink(env.DB, hash, Date.now());
  return jsonOk({ revoked: true });
}

/** 删除直链记录 */
export async function handleDeleteLink(request: Request, env: Env, tokenHash: string): Promise<Response> {
  const denied = await requireKey(env, request);
  if (denied) return denied;
  await deleteLink(env.DB, tokenHash);
  return jsonOk({ deleted: true });
}

// ------------------------------------------------------------
// 公开直链下载：验证 Token / 状态 / 有效期，再由 Worker 读 R2 返回
// ------------------------------------------------------------

export async function handlePublicDownload(request: Request, env: Env, token: string): Promise<Response> {
  const hash = await sha256Hex(token);
  const link = await getLinkByHash(env.DB, hash);
  if (!link) return new Response('下载链接无效', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  if (link.status !== 'active') return new Response('下载链接已被吊销', { status: 410, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  if (link.expires_at && link.expires_at <= Date.now()) {
    return new Response('下载链接已过期', { status: 410, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  const item = await getFileByPath(env.DB, link.file_path);
  if (!item || item.is_dir) return new Response('文件已被删除', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  return await serveFile(env, item, request);
}

/** 统一的文件发送：支持 Range、中文文件名、正确 Content-Type/大小 */
async function serveFile(env: Env, item: FileItem, request: Request): Promise<Response> {
  const range = parseRange(request.headers.get('Range'), item.size);
  let status = 200;
  const headers: Record<string, string> = {
    'Content-Type': item.mime || guessMime(item.name),
    'Content-Disposition': contentDisposition(item.name),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=0',
    'X-Content-Type-Options': 'nosniff',
  };

  let resp: Response;
  if (range) {
    resp = await getObject(env, item.path, { offset: range.start, length: range.end - range.start + 1 });
    if (resp.ok) {
      status = 206;
      headers['Content-Range'] = `bytes ${range.start}-${range.end}/${item.size}`;
    }
  } else {
    resp = await getObject(env, item.path);
  }
  if (!resp.ok) return new Response('文件不存在于存储中', { status: 404 });

  // 用 D1 里记录的真实大小作为 Content-Length（B2 的 Range 响应也一致）
  const cl = resp.headers.get('Content-Length');
  headers['Content-Length'] = cl || String(range ? range.end - range.start + 1 : item.size);
  const etag = resp.headers.get('ETag');
  if (etag) headers['ETag'] = etag;
  return new Response(resp.body, { status, headers });
}
