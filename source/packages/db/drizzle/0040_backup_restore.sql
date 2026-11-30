ALTER TABLE public.app_settings
    ADD COLUMN restore_epoch uuid,
    ADD COLUMN restore_record jsonb,
    ADD COLUMN restore_acknowledged_by text,
    ADD COLUMN restore_acknowledged_at timestamptz,
    ADD COLUMN restore_confirmed_key_id uuid,
    ADD COLUMN restore_confirmed_location text;
--> statement-breakpoint
ALTER TABLE public.certificate_jobs ADD COLUMN certificate_name text;
--> statement-breakpoint
CREATE TABLE public.certificate_restore_holds (
    id uuid PRIMARY KEY,
    certificate_id text NOT NULL,
    job_id text UNIQUE,
    display_name text NOT NULL CHECK (char_length(display_name) <= 253),
    kind text NOT NULL,
    step text NOT NULL,
    txt_names jsonb NOT NULL,
    released_at timestamptz
);
CREATE INDEX certificate_restore_holds_unreleased_idx
    ON public.certificate_restore_holds (certificate_id) WHERE released_at IS NULL;
--> statement-breakpoint
CREATE FUNCTION public.backup_restore_schedule_confirmation_required() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.app_settings a
        WHERE a.id = 'current' AND a.restore_epoch IS NOT NULL
          AND (a.restore_confirmed_key_id IS NULL OR a.restore_confirmed_location IS NULL)
    );
$$;
--> statement-breakpoint
CREATE FUNCTION public.require_backup_restore_schedule_confirmation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    IF NEW.enabled AND NOT OLD.enabled AND public.backup_restore_schedule_confirmation_required() THEN
        RAISE check_violation USING
            MESSAGE = 'restore_schedule_confirmation_required',
            CONSTRAINT = 'backup_restore_schedule_confirmation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER backup_restore_schedule_confirmation
BEFORE UPDATE OF enabled ON public.backup_settings
FOR EACH ROW EXECUTE FUNCTION public.require_backup_restore_schedule_confirmation();
