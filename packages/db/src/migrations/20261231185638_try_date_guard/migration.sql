-- `today`, `now` and friends are valid date input that changes daily. An index on a date field
-- (ADR 0042) would freeze them, so they count as unreadable like any other non-date.
CREATE OR REPLACE FUNCTION public.sb_try_date(value text) RETURNS date
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF value ~* '(now|today|tomorrow|yesterday)' THEN
    RETURN NULL;
  END IF;
  RETURN value::date;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;
