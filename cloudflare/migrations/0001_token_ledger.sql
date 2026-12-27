-- Pinaki Ethos token ledger on Cloudflare D1.
-- Run once against the existing pinaki_tokens database before enabling D1 in production.
CREATE TABLE IF NOT EXISTS pe_token_settings (
  setting_key TEXT PRIMARY KEY,
  setting_value TEXT NOT NULL
);
INSERT OR IGNORE INTO pe_token_settings(setting_key,setting_value)
VALUES ('welcome_bonus_cutoff',strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE TABLE IF NOT EXISTS pe_token_accounts (
  user_id TEXT PRIMARY KEY,
  balance INTEGER NOT NULL DEFAULT 0 CHECK(balance >= 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS pe_token_feature_costs (
  feature TEXT PRIMARY KEY,
  cost INTEGER NOT NULL CHECK(cost >= 1),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS pe_token_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  delta INTEGER NOT NULL CHECK(delta <> 0),
  balance_after INTEGER NOT NULL CHECK(balance_after >= 0),
  reason TEXT NOT NULL,
  feature TEXT,
  reference_id TEXT,
  idempotency_key TEXT,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id,idempotency_key)
);
CREATE INDEX IF NOT EXISTS pe_token_ledger_user_created ON pe_token_ledger(user_id,created_at DESC);
CREATE TABLE IF NOT EXISTS pe_token_operations (
  operation_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  feature TEXT NOT NULL,
  cost INTEGER NOT NULL CHECK(cost >= 1),
  status TEXT NOT NULL CHECK(status IN ('pending','reserved','refunded')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  refunded_at TEXT
);
CREATE INDEX IF NOT EXISTS pe_token_operations_user ON pe_token_operations(user_id,created_at DESC);
CREATE TABLE IF NOT EXISTS pe_token_team_members (
  owner_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(owner_id,member_id),
  CHECK(owner_id <> member_id)
);

INSERT INTO pe_token_feature_costs(feature,cost) VALUES
('chat',5),('chat-simple-question',3),('chat-normal-response',5),('chat-detailed-response',8),
('chat-complex-reasoning',15),('chat-multi-step-problem-solving',20),('chat-long-conversation-analysis',18),
('grammar-correction',3),('text-rewriting',5),('translation',5),('summarization',6),('email-generation',7),
('social-media-captions',7),('blog-article-writing',12),('professional-content',15),('long-form-content',20),
('code-explanation',8),('code-generation',15),('code-debugging',15),('error-analysis',12),('code-optimization',18),
('component-generation',20),('website-code-generation',35),('advanced-development-assistance',40),
('business-ideas',8),('brand-name-generation',8),('business-plan',20),('marketing-strategy',18),
('market-research',25),('professional-proposal',15),('financial-document-analysis',20),('project-planning',15),
('simple-explanation',3),('detailed-explanation',8),('notes-generation',10),('quiz-generation',8),
('question-paper-generation',15),('chapter-summarization',12),('document-based-learning',18),
('image-understanding',10),('image-description',7),('image-generation',30),('image-editing',35),
('pdf-summarization',15),('document-analysis',20),('long-document-analysis',30),
('voice-ai-session',10),('speech-to-text',8),('text-to-speech',8),('data-analysis',25),
('spreadsheet-analysis',20),('presentation-generation',25),('advanced-research',40),
('multi-agent-ai-task',50),('advanced-automation',50),
('prism-magic',15),('social-media-studio',7),('understand-project',15),('make-it-better',5),
('presentation-coach',15),('ai-design-generator',30),('campaign-studio',20),('design-assistant',18),('editor',5)
ON CONFLICT(feature) DO UPDATE SET cost=excluded.cost,updated_at=CURRENT_TIMESTAMP;
