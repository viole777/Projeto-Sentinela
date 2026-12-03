-- Institutional unit directory and explicit user memberships.
-- Idempotent. Existing users.unit values are preserved and converted into memberships.
CREATE TABLE IF NOT EXISTS institutional_units (
  unit_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  cnes VARCHAR(7),
  municipality TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT institutional_units_id_not_blank CHECK (length(btrim(unit_id)) > 0),
  CONSTRAINT institutional_units_name_not_blank CHECK (length(btrim(name)) > 0)
);

CREATE TABLE IF NOT EXISTS user_unit_memberships (
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  unit_id TEXT NOT NULL REFERENCES institutional_units(unit_id) ON UPDATE CASCADE,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by TEXT,
  PRIMARY KEY (user_id, unit_id)
);
CREATE INDEX IF NOT EXISTS idx_user_unit_memberships_active
  ON user_unit_memberships(user_id, active, is_default);
CREATE INDEX IF NOT EXISTS idx_user_unit_memberships_unit
  ON user_unit_memberships(unit_id, active);

-- Preserve existing identifiers; never invent a unit for a blank user.
INSERT INTO institutional_units(unit_id, name)
SELECT DISTINCT btrim(unit), btrim(unit)
FROM users
WHERE unit IS NOT NULL AND btrim(unit) <> ''
ON CONFLICT(unit_id) DO NOTHING;

INSERT INTO institutional_units(unit_id, name)
SELECT DISTINCT btrim(unit_id), btrim(unit_id)
FROM professional_registry
WHERE unit_id IS NOT NULL AND btrim(unit_id) <> ''
ON CONFLICT(unit_id) DO NOTHING;

INSERT INTO user_unit_memberships(user_id, unit_id, is_default, created_by)
SELECT u.id, btrim(u.unit), TRUE, 'migration:20261203_institutional_units'
FROM users u
JOIN institutional_units i ON i.unit_id = btrim(u.unit)
WHERE u.unit IS NOT NULL AND btrim(u.unit) <> ''
ON CONFLICT(user_id, unit_id) DO UPDATE
SET active = TRUE, is_default = TRUE;

-- Professionals already registered to a clinical unit also receive that explicit
-- membership when their legacy users.unit field is empty.
INSERT INTO user_unit_memberships(user_id, unit_id, is_default, created_by)
SELECT pr.user_id, btrim(pr.unit_id), TRUE, 'migration:20261203_professional_registry'
FROM professional_registry pr
JOIN institutional_units i ON i.unit_id = btrim(pr.unit_id)
WHERE pr.unit_id IS NOT NULL AND btrim(pr.unit_id) <> ''
  AND NOT EXISTS (
    SELECT 1 FROM user_unit_memberships existing
    WHERE existing.user_id = pr.user_id AND existing.active = TRUE AND existing.is_default = TRUE
  )
ON CONFLICT(user_id, unit_id) DO UPDATE
SET active = TRUE, is_default = CASE
  WHEN EXISTS (
    SELECT 1 FROM user_unit_memberships existing
    WHERE existing.user_id = EXCLUDED.user_id AND existing.active = TRUE AND existing.is_default = TRUE
      AND existing.unit_id <> EXCLUDED.unit_id
  ) THEN user_unit_memberships.is_default
  ELSE TRUE
END;

UPDATE users u
SET unit = membership.unit_id
FROM user_unit_memberships membership
WHERE membership.user_id = u.id AND membership.active = TRUE AND membership.is_default = TRUE
  AND (u.unit IS NULL OR btrim(u.unit) = '');

-- Enforce one default membership per user without destroying other memberships.
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_unit_one_default
  ON user_unit_memberships(user_id) WHERE is_default = TRUE AND active = TRUE;
