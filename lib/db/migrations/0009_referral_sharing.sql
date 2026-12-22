ALTER TABLE "agency_records" ADD COLUMN "shared_with" text;--> statement-breakpoint
-- A referral belongs to the agency that sent it and is shared with the one
-- that receives it: both can read and update it. Only the owner creates it.
DROP POLICY agency_records_read ON public.agency_records;--> statement-breakpoint
DROP POLICY agency_records_update ON public.agency_records;--> statement-breakpoint
CREATE POLICY agency_records_read ON public.agency_records FOR SELECT
  USING (app.can_see_agency(agency) OR (shared_with IS NOT NULL AND app.can_see_agency(shared_with)));--> statement-breakpoint
CREATE POLICY agency_records_update ON public.agency_records FOR UPDATE
  USING (app.can_see_agency(agency) OR (shared_with IS NOT NULL AND app.can_see_agency(shared_with)))
  WITH CHECK (app.can_see_agency(agency) OR (shared_with IS NOT NULL AND app.can_see_agency(shared_with)));
