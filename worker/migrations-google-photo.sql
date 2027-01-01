-- Nord Chess Pro migration: stored Google profile photo.
-- Apply BEFORE deploying the updated Worker. The Worker tolerates a
-- pre-migration database (photo is kept only as the avatar then), but
-- google_picture is what lets Edit Profile offer "Use Google photo"
-- even after a demo/character avatar was manually chosen.
-- Re-running errors with "column already exists" — harmless, skip it.
ALTER TABLE users ADD COLUMN google_picture TEXT;
