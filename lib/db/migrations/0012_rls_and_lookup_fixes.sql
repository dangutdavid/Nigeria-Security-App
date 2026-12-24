-- Row-level security corrections and indexes for the lookups the API runs on
-- every request. Hand-written, like 0004: drizzle does not manage policies.

-- The migration session acts as the system role so that the clean-up of
-- duplicate open duty sessions below is not hidden by forced row-level security.
SELECT set_config('app.role', 'system', false);--> statement-breakpoint

-- ---- Audit retention -----------------------------------------------------------
-- The retention job deletes old audit rows as 'system', and the immutability
-- trigger allows that, but with no DELETE policy Postgres hid every row from
-- the delete, so nothing was ever removed. Only 'system' may delete.
CREATE POLICY audit_events_retention ON public.audit_events FOR DELETE USING (app.is_system());--> statement-breakpoint
CREATE POLICY audit_logs_retention ON public.audit_logs FOR DELETE USING (app.is_system());--> statement-breakpoint

-- ---- Tenant policies keyed on the agency id ------------------------------------
-- The policies compared tenants.agency_type with the caller's agency. An agency
-- created by an administrator is stored with agency_type 'custom', so its staff
-- could neither see nor create their own tenant. short_name is the agency id.
DROP POLICY tenants_scope ON public.tenants;--> statement-breakpoint
CREATE POLICY tenants_scope ON public.tenants FOR ALL
  USING (app.is_admin() OR (app.is_staff() AND lower(short_name) = app.caller_agency()))
  WITH CHECK (app.is_admin() OR (app.is_staff() AND lower(short_name) = app.caller_agency()));--> statement-breakpoint

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['agency_units','case_types','cases','duty_sessions','users'] LOOP
    EXECUTE format('DROP POLICY %1$s_tenant_scope ON public.%1$I', t);
    EXECUTE format($f$
      CREATE POLICY %1$s_tenant_scope ON public.%1$I FOR ALL
        USING (app.is_admin() OR (app.is_staff() AND tenant_id IN (
          SELECT t.id FROM public.tenants t WHERE lower(t.short_name) = app.caller_agency())))
        WITH CHECK (app.is_admin() OR (app.is_staff() AND tenant_id IN (
          SELECT t.id FROM public.tenants t WHERE lower(t.short_name) = app.caller_agency())))
    $f$, t);
  END LOOP;
END $$;--> statement-breakpoint

DROP POLICY referrals_parties ON public.referrals;--> statement-breakpoint
CREATE POLICY referrals_parties ON public.referrals FOR ALL
  USING (app.is_admin() OR (app.is_staff() AND (
    from_tenant_id IN (SELECT t.id FROM public.tenants t WHERE lower(t.short_name) = app.caller_agency())
    OR to_tenant_id IN (SELECT t.id FROM public.tenants t WHERE lower(t.short_name) = app.caller_agency()))))
  WITH CHECK (app.is_admin() OR (app.is_staff() AND (
    from_tenant_id IN (SELECT t.id FROM public.tenants t WHERE lower(t.short_name) = app.caller_agency())
    OR to_tenant_id IN (SELECT t.id FROM public.tenants t WHERE lower(t.short_name) = app.caller_agency()))));--> statement-breakpoint

DROP POLICY audit_logs_read ON public.audit_logs;--> statement-breakpoint
CREATE POLICY audit_logs_read ON public.audit_logs FOR SELECT USING (
  app.is_admin()
  OR (app.is_staff() AND tenant_id IN (SELECT t.id FROM public.tenants t WHERE lower(t.short_name) = app.caller_agency()))
);--> statement-breakpoint

-- ---- One open duty session per officer -----------------------------------------
-- Close all but the newest open session of each officer, then let the database
-- refuse a second one (two simultaneous starts could both pass the API check).
UPDATE public.duty_sessions d SET status = 'off_duty', ended_at = coalesce(d.ended_at, now())
WHERE d.status = 'on_duty' AND EXISTS (
  SELECT 1 FROM public.duty_sessions n
  WHERE n.officer_id = d.officer_id AND n.status = 'on_duty'
    AND (n.started_at > d.started_at OR (n.started_at = d.started_at AND n.id > d.id))
);--> statement-breakpoint
CREATE UNIQUE INDEX duty_sessions_one_open_idx ON public.duty_sessions (officer_id) WHERE status = 'on_duty';--> statement-breakpoint

-- ---- Indexes for the per-request lookups -----------------------------------------
-- Report tracking and staff detail compare references without regard to case.
CREATE INDEX citizen_reports_reference_lower_idx ON public.citizen_reports (lower(reference));--> statement-breakpoint
-- Agency lists and dashboards filter on the report's current agency, newest first.
CREATE INDEX citizen_reports_current_agency_idx
  ON public.citizen_reports (lower(coalesce(assigned_agency, suggested_agency)), submitted_at DESC);--> statement-breakpoint
CREATE INDEX citizen_notifications_reference_upper_idx ON public.citizen_notifications (upper(report_reference));--> statement-breakpoint
CREATE INDEX citizen_notifications_agency_created_idx ON public.citizen_notifications (audience, agency, created_at DESC);--> statement-breakpoint
CREATE INDEX agency_records_shared_kind_idx ON public.agency_records (shared_with, kind);--> statement-breakpoint
CREATE INDEX audit_events_created_idx ON public.audit_events (created_at DESC);--> statement-breakpoint

SELECT set_config('app.role', '', false);
