-- Safe casts for generated per-type SQL views (packages/fields/src/sql.ts): a malformed
-- value in one record yields NULL instead of breaking the whole view.
CREATE OR REPLACE FUNCTION public.sb_try_date(value text) RETURNS date
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  RETURN value::date;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;
