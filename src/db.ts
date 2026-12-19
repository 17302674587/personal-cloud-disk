// ============================================================
// D1 数据库访问层
// 所有 SQL 都用 .bind() 参数化查询，杜绝 SQL 注入。
// 这里只做数据存取，不处理鉴权（鉴权在 auth.ts 的 requireKey）。
// ============================================================

import type { FileItem, LinkItem } from './types';

type Row = Record<string, unknown>;

function rowToFile(row: Row): FileItem {
  return {
    id: row.id as string,
    name: row.name as string,
    path: row.path as string,
    parent: row.parent as string,
    is_dir: Boolean(row.is_dir),
    size: Number(row.size),
    mime: (row.mime as string | null) ?? null,
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
  };
}

function rowToLink(row: Row): LinkItem {
  return {
    token: (row.token_plain as string) ?? '',
    token_hash: row.token_hash as string,
    file_path: row.file_path as string,
    file_name: row.file_name as string,
    created_at: Number(row.created_at),
    expires_at: row.expires_at == null ? null : Number(row.expires_at),
    status: row.status as 'active' | 'revoked',
    revoked_at: row.revoked_at == null ? null : Number(row.revoked_at),
  };
}

// ---------------- 文件 ----------------

export async function getFileByPath(db: D1Database, path: string): Promise<FileItem | null> {
  const row = await db.prepare('SELECT * FROM files WHERE path = ?').bind(path).first<Row>();
  return row ? rowToFile(row) : null;
}

/** 列表：按父目录 + 关键字搜索，支持分页 */
export async function listFiles(
  db: D1Database,
  parent: string,
  search: string,
  offset: number,
  limit: number,
): Promise<{ items: FileItem[]; total: number }> {
  const keyword = `%${search}%`;
  const where = search ? 'parent = ? AND name LIKE ?' : 'parent = ?';
  const binds = search ? [parent, keyword] : [parent];

  const countRow = await db.prepare(`SELECT COUNT(*) AS c FROM files WHERE ${where}`).bind(...binds).first<Row>();
  const total = Number(countRow?.c ?? 0);

  const rows = await db.prepare(
    `SELECT * FROM files WHERE ${where} ORDER BY is_dir DESC, name ASC LIMIT ? OFFSET ?`,
  ).bind(...binds, limit, offset).all<Row>();

  return { items: (rows.results ?? []).map(rowToFile), total };
}

/** 全库搜索（不限定父目录），用于搜索框 */
export async function searchFiles(db: D1Database, search: string, limit: number): Promise<FileItem[]> {
  const rows = await db.prepare(
    'SELECT * FROM files WHERE name LIKE ? ORDER BY is_dir DESC, name ASC LIMIT ?',
  ).bind(`%${search}%`, limit).all<Row>();
  return (rows.results ?? []).map(rowToFile);
}

export async function insertFile(db: D1Database, item: FileItem): Promise<void> {
  await db.prepare(
    `INSERT INTO files(id, name, path, parent, is_dir, size, mime, created_at, updated_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(item.id, item.name, item.path, item.parent, item.is_dir ? 1 : 0, item.size, item.mime,
         item.created_at, item.updated_at).run();
}

export async function updateFileMeta(
  db: D1Database, path: string, name: string, size: number, mime: string | null, updatedAt: number,
): Promise<void> {
  await db.prepare('UPDATE files SET name = ?, size = ?, mime = ?, updated_at = ? WHERE path = ?')
    .bind(name, size, mime, updatedAt, path).run();
}

export async function deleteFile(db: D1Database, path: string): Promise<void> {
  await db.prepare('DELETE FROM files WHERE path = ?').bind(path).run();
}

/** 取某目录下所有后代（含自身），用于递归删除 / 重命名 / 移动 */
export async function getSubtree(db: D1Database, path: string): Promise<FileItem[]> {
  const prefix = path === '' ? '' : path + '/';
  const rows = path === ''
    ? await db.prepare('SELECT * FROM files').all<Row>()
    : await db.prepare('SELECT * FROM files WHERE path = ? OR substr(path, 1, ?) = ?')
        .bind(path, prefix.length, prefix).all<Row>();
  return (rows.results ?? []).map(rowToFile);
}

/** 批量替换路径（用于文件夹重命名/移动）：把 oldPrefix 换成 newPrefix */
export async function rewritePaths(db: D1Database, oldPrefix: string, newPrefix: string): Promise<void> {
  const items = await getSubtree(db, oldPrefix.endsWith('/') ? oldPrefix.slice(0, -1) : oldPrefix);
  for (const item of items) {
    const newPath = newPrefix + item.path.slice(oldPrefix.length);
    const newParent = item.parent === oldPrefix
      ? newPrefix.slice(0, -1)
      : newPrefix + item.parent.slice(oldPrefix.length);
    await db.prepare('UPDATE files SET path = ?, parent = ?, updated_at = ? WHERE path = ?')
      .bind(newPath, newParent, Date.now(), item.path).run();
  }
}

// ---------------- 直链 ----------------

export async function createLink(db: D1Database, link: LinkItem): Promise<void> {
  await db.prepare(
    `INSERT INTO links(token_hash, token_plain, file_path, file_name, created_at, expires_at, status, revoked_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(link.token_hash, link.token, link.file_path, link.file_name, link.created_at, link.expires_at,
         link.status, link.revoked_at).run();
}

export async function getLinkByHash(db: D1Database, tokenHash: string): Promise<LinkItem | null> {
  const row = await db.prepare('SELECT * FROM links WHERE token_hash = ?').bind(tokenHash).first<Row>();
  return row ? rowToLink(row) : null;
}

export async function listLinks(db: D1Database): Promise<LinkItem[]> {
  const rows = await db.prepare('SELECT * FROM links ORDER BY created_at DESC LIMIT 200').all<Row>();
  return (rows.results ?? []).map(rowToLink);
}

export async function revokeLink(db: D1Database, tokenHash: string, now: number): Promise<void> {
  await db.prepare("UPDATE links SET status = 'revoked', revoked_at = ? WHERE token_hash = ?")
    .bind(now, tokenHash).run();
}

export async function deleteLink(db: D1Database, tokenHash: string): Promise<void> {
  await db.prepare('DELETE FROM links WHERE token_hash = ?').bind(tokenHash).run();
}

/** 文件被删除时，吊销其所有直链，保证链接立即失效 */
export async function revokeLinksForPaths(db: D1Database, paths: string[], now: number): Promise<void> {
  for (const p of paths) {
    await db.prepare("UPDATE links SET status = 'revoked', revoked_at = ? WHERE file_path = ? AND status = 'active'")
      .bind(now, p).run();
  }
}
