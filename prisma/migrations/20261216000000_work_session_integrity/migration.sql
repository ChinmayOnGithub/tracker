-- Work-session integrity hardening.
-- Resolve legacy duplicate open timer sessions deterministically before enforcing
-- the invariant. Keep the most recently updated open session per user; close older
-- duplicates while preserving their accumulated and currently running seconds.
WITH ranked AS (
  SELECT
    "id",
    ROW_NUMBER() OVER (
      PARTITION BY "userId"
      ORDER BY "updatedAt" DESC, "createdAt" DESC, "id" DESC
    ) AS position
  FROM "WorkSession"
  WHERE "deletedAt" IS NULL
    AND "loggingMode" = 'timer'
    AND "status" IN ('ACTIVE', 'PAUSED')
)
UPDATE "WorkSession" AS session
SET
  "durationSeconds" =
    (CASE
      WHEN session."durationSeconds" > 0 THEN session."durationSeconds"
      ELSE session."durationMinutes" * 60
    END)
    + CASE
        WHEN session."status" = 'ACTIVE' AND session."startedAt" IS NOT NULL
          THEN GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - session."startedAt")))::INTEGER)
        ELSE 0
      END,
  "durationMinutes" = ROUND((
    (CASE
      WHEN session."durationSeconds" > 0 THEN session."durationSeconds"
      ELSE session."durationMinutes" * 60
    END)
    + CASE
        WHEN session."status" = 'ACTIVE' AND session."startedAt" IS NOT NULL
          THEN GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - session."startedAt")))::INTEGER)
        ELSE 0
      END
  ) / 60.0)::INTEGER,
  "status" = 'COMPLETED',
  "startedAt" = NULL,
  "endedAt" = COALESCE(session."endedAt", CURRENT_TIMESTAMP),
  "updatedAt" = CURRENT_TIMESTAMP
FROM ranked
WHERE ranked."id" = session."id"
  AND ranked.position > 1;

-- Database-level invariant: one open timer session per user, even if an
-- application path accidentally omits the advisory lock.
CREATE UNIQUE INDEX "WorkSession_one_open_timer_per_user_key"
ON "WorkSession" ("userId")
WHERE "deletedAt" IS NULL
  AND "loggingMode" = 'timer'
  AND "status" IN ('ACTIVE', 'PAUSED');

-- Optimistic concurrency revision shared by web and mobile clients.
ALTER TABLE "WorkSession"
ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
