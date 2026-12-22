-- A citizen who presents their report reference can already read that report's
-- notifications (citizen_notifications_read). Let the same caller mark them
-- read, so "Mark all read" works for people without an account.
DROP POLICY citizen_notifications_mark_read ON public.citizen_notifications;--> statement-breakpoint
CREATE POLICY citizen_notifications_mark_read ON public.citizen_notifications FOR UPDATE USING (
  app.is_admin()
  OR (audience = 'agency' AND app.can_see_agency(agency))
  OR (user_id IS NOT NULL AND user_id = app.caller_user_id())
  OR (audience = 'citizen' AND upper(report_reference) = upper(app.lookup('reference')))
) WITH CHECK (true);
