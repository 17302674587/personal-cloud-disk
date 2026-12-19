// ============================================================
// 通用工具：路径规范化、HTTP 响应、Range 解析、文件名处理
// ============================================================

/** 统一 JSON 成功响应（禁止缓存，避免敏感数据被中间层缓存） */
export function jsonOk(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ ok: true, data }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/** 统一 JSON 错误响应 */
export function jsonError(message: string, status = 400): Response {
  return new Response(JSON.stringify({ ok: false, error: message }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/**
 * 路径规范化：把任意输入收敛到桶内安全路径。
 * - 反斜杠转正斜杠
 * - 丢弃 ''、'.'、'..'，因此无法用 ../ 跳出根目录
 * - 去掉首尾斜杠，目录不再以 / 结尾
 */
export function normalizePath(input: string): string {
  const raw = String(input ?? '').replace(/\\/g, '/');
  const stack: string[] = [];
  for (const seg of raw.split('/')) {
    if (!seg || seg === '.' || seg === '..') continue;
    stack.push(seg);
  }
  return stack.join('/');
}

/** 文件名清洗：不能含路径分隔符和控制字符，长度上限 200 */
export function safeName(input: string): string {
  return String(input ?? '')
    .replace(/[\\/\x00-\x1F\x7F]/g, '')
    .trim()
    .slice(0, 200);
}

/** 拼接父目录与文件名并规范化 */
export function joinPath(parent: string, name: string): string {
  return normalizePath(`${normalizePath(parent)}/${safeName(name)}`);
}

/** 取父目录路径 */
export function dirname(path: string): string {
  const p = normalizePath(path);
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

/** 判断 child 是否位于 dir 目录之下（含自身） */
export function isUnder(child: string, dir: string): boolean {
  if (dir === '') return true;
  return child === dir || child.startsWith(dir + '/');
}

/** 获取请求方 IP（Cloudflare 注入的 CF-Connecting-IP 最可信） */
export function getClientIp(request: Request): string {
  return request.headers.get('CF-Connecting-IP')
    || request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim()
    || 'unknown';
}

/** 解析 Range 头，返回 {start, end}（闭区间）或 null */
export function parseRange(header: string | null, size: number): { start: number; end: number } | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  const [, s, e] = m;
  if (!s && !e) return null;
  let start: number;
  let end: number;
  if (!s) {
    // 后缀形式 bytes=-500：取最后 500 字节
    const suffix = parseInt(e, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = parseInt(s, 10);
    end = e ? parseInt(e, 10) : size - 1;
  }
  if (!Number.isFinite(start) || start < 0 || start >= size) return null;
  end = Math.min(end, size - 1);
  if (end < start) return null;
  return { start, end };
}

/** 生成带中文支持的 Content-Disposition */
export function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_') || 'download';
  const encoded = encodeURIComponent(filename);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** 根据扩展名猜一个粗略 Content-Type（文件记录里没有 mime 时兜底） */
export function guessMime(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    apk: 'application/vnd.android.package-archive',
    txt: 'text/plain; charset=utf-8',
    md: 'text/markdown; charset=utf-8',
    json: 'application/json; charset=utf-8',
    pdf: 'application/pdf',
    zip: 'application/zip',
    rar: 'application/vnd.rar',
    '7z': 'application/x-7z-compressed',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    mp4: 'video/mp4',
    mp3: 'audio/mpeg',
    exe: 'application/octet-stream',
  };
  return map[ext] ?? 'application/octet-stream';
}

/** 生成唯一 ID */
export function newId(): string {
  return crypto.randomUUID();
}
