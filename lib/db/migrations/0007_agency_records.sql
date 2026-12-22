CREATE TABLE "agency_records" (
	"agency" text NOT NULL,
	"kind" text NOT NULL,
	"id" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "agency_records_agency_kind_id_pk" PRIMARY KEY("agency","kind","id")
);
--> statement-breakpoint
-- Row-level security: staff read and write only their own agency's records;
-- admins see every agency. Deletion is a soft delete (an UPDATE), so no row
-- is ever removed through the app role.
ALTER TABLE "agency_records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agency_records" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY agency_records_read ON public.agency_records FOR SELECT
  USING (app.can_see_agency(agency));--> statement-breakpoint
CREATE POLICY agency_records_create ON public.agency_records FOR INSERT
  WITH CHECK (app.can_see_agency(agency));--> statement-breakpoint
CREATE POLICY agency_records_update ON public.agency_records FOR UPDATE
  USING (app.can_see_agency(agency))
  WITH CHECK (app.can_see_agency(agency));--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON public.agency_records TO nsa_app;
