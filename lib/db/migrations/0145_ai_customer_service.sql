-- AJN AI customer service centre (Instagram first, Messenger/WhatsApp ready).
-- Isolated additive storage only: this migration touches no booking, financial,
-- inventory or Cash Box table. Provider credentials are never stored here;
-- channels name the environment variable that holds their token.

CREATE TABLE IF NOT EXISTS "ai_cs_settings" (
  "id" smallint PRIMARY KEY DEFAULT 1,
  "ai_enabled" boolean NOT NULL DEFAULT false,
  "default_mode" varchar(12) NOT NULL DEFAULT 'assist',
  "test_mode" boolean NOT NULL DEFAULT true,
  "test_contact_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "daily_cap_usd" numeric(10, 2) NOT NULL DEFAULT 5,
  "monthly_cap_usd" numeric(10, 2) NOT NULL DEFAULT 60,
  "model" varchar(80) NOT NULL DEFAULT 'claude-sonnet-5-6',
  "input_usd_per_mtok" numeric(10, 4) NOT NULL DEFAULT 2,
  "output_usd_per_mtok" numeric(10, 4) NOT NULL DEFAULT 10,
  "human_agent_tag" boolean NOT NULL DEFAULT false,
  "staff_lock_minutes" integer NOT NULL DEFAULT 30,
  "max_images_per_reply" integer NOT NULL DEFAULT 3,
  "catalog_category_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "auto_booking" boolean NOT NULL DEFAULT false,
  "version" integer NOT NULL DEFAULT 1,
  "updated_by" integer REFERENCES "staff"("id") ON DELETE SET NULL,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "ai_cs_settings_singleton_ck" CHECK ("id" = 1),
  CONSTRAINT "ai_cs_settings_mode_ck" CHECK ("default_mode" IN ('auto', 'assist', 'manual')),
  CONSTRAINT "ai_cs_settings_caps_ck" CHECK ("daily_cap_usd" >= 0 AND "monthly_cap_usd" >= 0),
  CONSTRAINT "ai_cs_settings_prices_ck" CHECK ("input_usd_per_mtok" >= 0 AND "output_usd_per_mtok" >= 0),
  CONSTRAINT "ai_cs_settings_lock_ck" CHECK ("staff_lock_minutes" BETWEEN 1 AND 1440),
  CONSTRAINT "ai_cs_settings_images_ck" CHECK ("max_images_per_reply" BETWEEN 0 AND 5),
  CONSTRAINT "ai_cs_settings_version_ck" CHECK ("version" > 0)
);
INSERT INTO "ai_cs_settings" ("id") VALUES (1) ON CONFLICT ("id") DO NOTHING;

CREATE TABLE IF NOT EXISTS "ai_cs_channels" (
  "id" serial PRIMARY KEY,
  "platform" varchar(20) NOT NULL DEFAULT 'instagram',
  "label" text NOT NULL,
  "username" varchar(80),
  "external_account_id" varchar(64) NOT NULL,
  "api_host" varchar(12) NOT NULL DEFAULT 'instagram',
  "page_id" varchar(64),
  "token_env" varchar(80) NOT NULL,
  "mode_override" varchar(12),
  "enabled" boolean NOT NULL DEFAULT false,
  "brand_note" text NOT NULL DEFAULT '',
  "inbox_mode" varchar(8) NOT NULL DEFAULT 'poll',
  "poll_since" timestamptz,
  "poll_cursor" timestamptz,
  "last_poll_at" timestamptz,
  "poll_error" text,
  "version" integer NOT NULL DEFAULT 1,
  "created_by" integer REFERENCES "staff"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "ai_cs_channels_platform_ck" CHECK ("platform" IN ('instagram', 'messenger', 'whatsapp')),
  CONSTRAINT "ai_cs_channels_host_ck" CHECK ("api_host" IN ('instagram', 'facebook')),
  CONSTRAINT "ai_cs_channels_token_env_ck" CHECK ("token_env" ~ '^[A-Z][A-Z0-9_]{2,79}$'),
  CONSTRAINT "ai_cs_channels_mode_ck" CHECK ("mode_override" IS NULL OR "mode_override" IN ('auto', 'assist', 'manual')),
  CONSTRAINT "ai_cs_channels_inbox_ck" CHECK ("inbox_mode" IN ('poll', 'webhook')),
  CONSTRAINT "ai_cs_channels_version_ck" CHECK ("version" > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "ai_cs_channels_account_uq" ON "ai_cs_channels" ("platform", "external_account_id");

CREATE TABLE IF NOT EXISTS "ai_cs_contacts" (
  "id" serial PRIMARY KEY,
  "channel_id" integer NOT NULL REFERENCES "ai_cs_channels"("id") ON DELETE RESTRICT,
  "external_user_id" varchar(64) NOT NULL,
  "display_name" text,
  "username" varchar(80),
  "avatar_url" text,
  "customer_id" integer REFERENCES "customers"("id") ON DELETE SET NULL,
  "phone" varchar(20),
  "language" varchar(8),
  "last_inbound_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "ai_cs_contacts_external_uq" ON "ai_cs_contacts" ("channel_id", "external_user_id");
CREATE INDEX IF NOT EXISTS "ai_cs_contacts_customer_idx" ON "ai_cs_contacts" ("customer_id") WHERE "customer_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "ai_cs_conversations" (
  "id" serial PRIMARY KEY,
  "channel_id" integer NOT NULL REFERENCES "ai_cs_channels"("id") ON DELETE RESTRICT,
  "contact_id" integer NOT NULL REFERENCES "ai_cs_contacts"("id") ON DELETE RESTRICT,
  "status" varchar(12) NOT NULL DEFAULT 'open',
  "handler" varchar(8) NOT NULL DEFAULT 'ai',
  "ai_paused" boolean NOT NULL DEFAULT false,
  "mode_override" varchar(12),
  "classification" varchar(24) NOT NULL DEFAULT 'new_customer',
  "needs_human" boolean NOT NULL DEFAULT false,
  "needs_human_reason" text,
  "unread_count" integer NOT NULL DEFAULT 0,
  "assigned_staff_id" integer REFERENCES "staff"("id") ON DELETE SET NULL,
  "staff_lock_until" timestamptz,
  "staff_lock_by" integer REFERENCES "staff"("id") ON DELETE SET NULL,
  "ai_introduced_at" timestamptz,
  "last_message_at" timestamptz,
  "last_inbound_at" timestamptz,
  "last_outbound_at" timestamptz,
  "tags" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "version" integer NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "ai_cs_conversations_status_ck" CHECK ("status" IN ('open', 'closed')),
  CONSTRAINT "ai_cs_conversations_handler_ck" CHECK ("handler" IN ('ai', 'staff')),
  CONSTRAINT "ai_cs_conversations_mode_ck" CHECK ("mode_override" IS NULL OR "mode_override" IN ('auto', 'assist', 'manual')),
  CONSTRAINT "ai_cs_conversations_class_ck" CHECK ("classification" IN ('new_customer', 'booking_interest', 'price_inquiry', 'awaiting_reply', 'needs_followup', 'has_booking', 'complaint', 'booking_completed')),
  CONSTRAINT "ai_cs_conversations_unread_ck" CHECK ("unread_count" >= 0),
  CONSTRAINT "ai_cs_conversations_version_ck" CHECK ("version" > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "ai_cs_conversations_contact_uq" ON "ai_cs_conversations" ("contact_id");
CREATE INDEX IF NOT EXISTS "ai_cs_conversations_recent_idx" ON "ai_cs_conversations" ("last_message_at" DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS "ai_cs_conversations_class_idx" ON "ai_cs_conversations" ("classification", "last_message_at" DESC);

CREATE TABLE IF NOT EXISTS "ai_cs_messages" (
  "id" bigserial PRIMARY KEY,
  "conversation_id" integer NOT NULL REFERENCES "ai_cs_conversations"("id") ON DELETE RESTRICT,
  "direction" varchar(3) NOT NULL,
  "sender" varchar(12) NOT NULL,
  "external_id" varchar(200),
  "client_token" varchar(100),
  "body" text NOT NULL DEFAULT '',
  "attachments" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "status" varchar(12) NOT NULL,
  "hold_reason" text,
  "staff_id" integer REFERENCES "staff"("id") ON DELETE SET NULL,
  "reply_to_id" bigint REFERENCES "ai_cs_messages"("id") ON DELETE RESTRICT,
  "ai_meta" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "error" text,
  "attempts" integer NOT NULL DEFAULT 0,
  "sent_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "ai_cs_messages_direction_ck" CHECK ("direction" IN ('in', 'out')),
  CONSTRAINT "ai_cs_messages_sender_ck" CHECK ("sender" IN ('customer', 'ai', 'staff', 'staff_app', 'system')),
  CONSTRAINT "ai_cs_messages_status_ck" CHECK ("status" IN ('received', 'suggested', 'approved', 'queued', 'sent', 'failed', 'rejected', 'skipped')),
  CONSTRAINT "ai_cs_messages_attempts_ck" CHECK ("attempts" >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "ai_cs_messages_external_uq" ON "ai_cs_messages" ("external_id") WHERE "external_id" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "ai_cs_messages_client_token_uq" ON "ai_cs_messages" ("client_token") WHERE "client_token" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "ai_cs_messages_conversation_idx" ON "ai_cs_messages" ("conversation_id", "created_at");
CREATE INDEX IF NOT EXISTS "ai_cs_messages_created_idx" ON "ai_cs_messages" ("created_at");

CREATE TABLE IF NOT EXISTS "ai_cs_jobs" (
  "id" bigserial PRIMARY KEY,
  "kind" varchar(12) NOT NULL,
  "conversation_id" integer NOT NULL REFERENCES "ai_cs_conversations"("id") ON DELETE RESTRICT,
  "message_id" bigint NOT NULL REFERENCES "ai_cs_messages"("id") ON DELETE RESTRICT,
  "status" varchar(12) NOT NULL DEFAULT 'queued',
  "attempts" integer NOT NULL DEFAULT 0,
  "run_after" timestamptz NOT NULL DEFAULT now(),
  "locked_until" timestamptz,
  "last_error" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "finished_at" timestamptz,
  CONSTRAINT "ai_cs_jobs_kind_ck" CHECK ("kind" IN ('reply', 'send')),
  CONSTRAINT "ai_cs_jobs_status_ck" CHECK ("status" IN ('queued', 'running', 'done', 'failed', 'skipped')),
  CONSTRAINT "ai_cs_jobs_attempts_ck" CHECK ("attempts" >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "ai_cs_jobs_message_uq" ON "ai_cs_jobs" ("kind", "message_id");
CREATE INDEX IF NOT EXISTS "ai_cs_jobs_due_idx" ON "ai_cs_jobs" ("run_after") WHERE "status" IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS "ai_cs_webhook_events" (
  "id" bigserial PRIMARY KEY,
  "event_key" varchar(220) NOT NULL,
  "channel_external_id" varchar(64),
  "payload" jsonb NOT NULL,
  "status" varchar(12) NOT NULL DEFAULT 'received',
  "error" text,
  "received_at" timestamptz NOT NULL DEFAULT now(),
  "processed_at" timestamptz,
  CONSTRAINT "ai_cs_webhook_events_status_ck" CHECK ("status" IN ('received', 'processed', 'ignored', 'failed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "ai_cs_webhook_events_key_uq" ON "ai_cs_webhook_events" ("event_key");
CREATE INDEX IF NOT EXISTS "ai_cs_webhook_events_received_idx" ON "ai_cs_webhook_events" ("received_at");

CREATE TABLE IF NOT EXISTS "ai_cs_leads" (
  "id" serial PRIMARY KEY,
  "conversation_id" integer NOT NULL REFERENCES "ai_cs_conversations"("id") ON DELETE RESTRICT,
  "customer_name" text,
  "event_type" varchar(20),
  "event_date" date,
  "event_date_text" text,
  "event_time" varchar(5),
  "event_location" text,
  "services" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "budget_iqd" numeric(14, 0),
  "guests" integer,
  "phone" varchar(20),
  "notes" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "ai_cs_leads_budget_ck" CHECK ("budget_iqd" IS NULL OR "budget_iqd" >= 0),
  CONSTRAINT "ai_cs_leads_guests_ck" CHECK ("guests" IS NULL OR "guests" >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "ai_cs_leads_conversation_uq" ON "ai_cs_leads" ("conversation_id");

CREATE TABLE IF NOT EXISTS "ai_cs_booking_requests" (
  "id" serial PRIMARY KEY,
  "conversation_id" integer NOT NULL REFERENCES "ai_cs_conversations"("id") ON DELETE RESTRICT,
  "status" varchar(12) NOT NULL DEFAULT 'pending',
  "event_date" date,
  "event_location" text,
  "items" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "estimated_total_iqd" numeric(14, 0),
  "availability" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "notes" text,
  "source_message_id" bigint REFERENCES "ai_cs_messages"("id") ON DELETE RESTRICT,
  "decided_by" integer REFERENCES "staff"("id") ON DELETE SET NULL,
  "decided_at" timestamptz,
  "decision_note" text,
  "booking_source" varchar(10),
  "booking_id" integer,
  "tracking_url" text,
  "tracking_sent_at" timestamptz,
  "customer_confirmed" boolean NOT NULL DEFAULT false,
  "auto_booked" boolean NOT NULL DEFAULT false,
  "booking_error" text,
  "version" integer NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "ai_cs_booking_requests_status_ck" CHECK ("status" IN ('pending', 'approved', 'rejected', 'cancelled')),
  CONSTRAINT "ai_cs_booking_requests_total_ck" CHECK ("estimated_total_iqd" IS NULL OR "estimated_total_iqd" >= 0),
  CONSTRAINT "ai_cs_booking_requests_link_ck" CHECK (("booking_source" IS NULL AND "booking_id" IS NULL) OR ("booking_source" IN ('service', 'kosha') AND "booking_id" > 0)),
  CONSTRAINT "ai_cs_booking_requests_approved_ck" CHECK ("status" <> 'approved' OR "booking_id" IS NOT NULL),
  CONSTRAINT "ai_cs_booking_requests_version_ck" CHECK ("version" > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "ai_cs_booking_requests_open_uq" ON "ai_cs_booking_requests" ("conversation_id") WHERE "status" = 'pending';
-- Durable guard against booking the same date twice from one conversation.
CREATE UNIQUE INDEX IF NOT EXISTS "ai_cs_booking_requests_date_uq" ON "ai_cs_booking_requests" ("conversation_id", "event_date") WHERE "status" IN ('pending', 'approved');
CREATE INDEX IF NOT EXISTS "ai_cs_booking_requests_status_idx" ON "ai_cs_booking_requests" ("status", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "ai_cs_notes" (
  "id" serial PRIMARY KEY,
  "conversation_id" integer NOT NULL REFERENCES "ai_cs_conversations"("id") ON DELETE RESTRICT,
  "staff_id" integer REFERENCES "staff"("id") ON DELETE SET NULL,
  "body" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "ai_cs_notes_conversation_idx" ON "ai_cs_notes" ("conversation_id", "created_at");

CREATE TABLE IF NOT EXISTS "ai_cs_knowledge" (
  "id" serial PRIMARY KEY,
  "kind" varchar(24) NOT NULL,
  "title" text NOT NULL,
  "question" text,
  "content" text NOT NULL,
  "status" varchar(10) NOT NULL DEFAULT 'draft',
  "source_message_id" bigint REFERENCES "ai_cs_messages"("id") ON DELETE SET NULL,
  "created_by" integer REFERENCES "staff"("id") ON DELETE SET NULL,
  "approved_by" integer REFERENCES "staff"("id") ON DELETE SET NULL,
  "approved_at" timestamptz,
  "version" integer NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "ai_cs_knowledge_kind_ck" CHECK ("kind" IN ('persona', 'faq', 'example', 'preferred_phrase', 'banned_phrase', 'pricing_policy', 'service_info', 'branch_info', 'hours', 'permissions', 'correction')),
  CONSTRAINT "ai_cs_knowledge_status_ck" CHECK ("status" IN ('draft', 'approved', 'archived')),
  CONSTRAINT "ai_cs_knowledge_version_ck" CHECK ("version" > 0)
);
CREATE INDEX IF NOT EXISTS "ai_cs_knowledge_active_idx" ON "ai_cs_knowledge" ("status", "kind");

CREATE TABLE IF NOT EXISTS "ai_cs_usage" (
  "id" bigserial PRIMARY KEY,
  "conversation_id" integer REFERENCES "ai_cs_conversations"("id") ON DELETE SET NULL,
  "message_id" bigint REFERENCES "ai_cs_messages"("id") ON DELETE SET NULL,
  "staff_id" integer REFERENCES "staff"("id") ON DELETE SET NULL,
  "purpose" varchar(12) NOT NULL,
  "model" varchar(80) NOT NULL,
  "input_tokens" integer NOT NULL DEFAULT 0,
  "output_tokens" integer NOT NULL DEFAULT 0,
  "cost_usd" numeric(12, 6) NOT NULL DEFAULT 0,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "ai_cs_usage_purpose_ck" CHECK ("purpose" IN ('reply', 'simulate')),
  CONSTRAINT "ai_cs_usage_tokens_ck" CHECK ("input_tokens" >= 0 AND "output_tokens" >= 0 AND "cost_usd" >= 0)
);
CREATE INDEX IF NOT EXISTS "ai_cs_usage_created_idx" ON "ai_cs_usage" ("created_at");

-- Customer conversations are private: no anonymous Supabase access.
ALTER TABLE "ai_cs_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_cs_channels" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_cs_contacts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_cs_conversations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_cs_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_cs_jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_cs_webhook_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_cs_leads" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_cs_booking_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_cs_notes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_cs_knowledge" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_cs_usage" ENABLE ROW LEVEL SECURITY;
