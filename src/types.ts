// ============================================================
// 全局类型定义
// DB 是 Cloudflare D1 绑定（免费，不需要银行卡）。
// 文件存储改用 Backblaze B2 的 S3 兼容 API —— 不依赖任何 R2 绑定，
// 因此部署时 Cloudflare 不会再要求启用 R2 / 绑定银行卡。
// v2 安全模型：无账号密码体系，只有一把共享访问密钥 ACCESS_KEY。
// ============================================================

export interface Env {
  DB: D1Database;

  // ---- Backblaze B2（S3 兼容 API）----
  B2_ENDPOINT: string;   // S3 端点，例如 s3.us-west-004.backblazeb2.com（不含 https://）
  B2_BUCKET: string;     // 桶名
  B2_REGION: string;     // 区域，例如 us-west-004
  B2_KEY_ID: string;     // Application Key ID（等效 Access Key ID）
  B2_APP_KEY: string;    // Application Key（等效 Secret Access Key）

  // 共享访问密钥：APP 内置同一把，用于校验 X-Cloud-Key 请求头
  ACCESS_KEY: string;
}

// 统一 API 返回体
export interface ApiResult<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

// 文件条目（返回给 APP）
export interface FileItem {
  id: string;
  name: string;
  path: string;
  parent: string;
  is_dir: boolean;
  size: number;
  mime: string | null;
  created_at: number;
  updated_at: number;
}

// 直链条目
export interface LinkItem {
  token: string;          // 明文能力凭证（URL 里用的那段），列表可再次复制
  token_hash: string;     // SHA-256，用于下载时快速校验
  file_path: string;
  file_name: string;
  created_at: number;
  expires_at: number | null;
  status: 'active' | 'revoked';
  revoked_at: number | null;
}
