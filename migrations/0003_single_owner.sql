-- Single owner product: exactly one users row can exist. The unique index on a
-- constant expression makes a second owner impossible at the database level, while
-- every table keeps user_id and every query keeps filtering on it.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_single_owner ON users((1));
