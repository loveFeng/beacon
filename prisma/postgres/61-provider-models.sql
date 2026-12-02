-- 为 ModelProvider 增加 models 列，支持同一条渠道（链接 + Key）下关联多个模型
ALTER TABLE beacon."ModelProvider" ADD COLUMN IF NOT EXISTS "models" TEXT NOT NULL DEFAULT '[]';
