-- Safe cast for `datetime` fields in per-type SQL views (see sb_try_date). Values without an
-- offset yield NULL: their meaning would depend on the session's time zone.
CREATE OR REPLACE FUNCTION public.sb_try_timestamptz(value text) RETURNS timestamptz
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF value !~ '^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$' THEN
    RETURN NULL;
  END IF;
  RETURN value::timestamptz;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;
