CREATE TABLE "stolen_vehicles" (
	"id" text PRIMARY KEY NOT NULL,
	"plate" text NOT NULL,
	"make" text DEFAULT '' NOT NULL,
	"model" text DEFAULT '' NOT NULL,
	"color" text DEFAULT '' NOT NULL,
	"year" text DEFAULT '' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"latitude" double precision,
	"longitude" double precision,
	"status" text DEFAULT 'active' NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"reporter_name" text,
	"contact_phone" text,
	"citizen_report_reference" text,
	"reported_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "stolen_vehicles_plate_idx" ON "stolen_vehicles" USING btree ("plate");--> statement-breakpoint
-- Row-level security. Anyone may read reports police have confirmed and that
-- are still active; staff read everything; a reporter reads their own report
-- by the id their device holds. Anyone may file a report, but only staff can
-- file one that is already confirmed. Only police and admins change a report.
ALTER TABLE "stolen_vehicles" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stolen_vehicles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY stolen_vehicles_read ON public.stolen_vehicles FOR SELECT USING (
  (verified AND status = 'active')
  OR app.is_staff()
  OR id = ANY (string_to_array(coalesce(app.lookup('stolen_vehicle_ids'), ''), ','))
);--> statement-breakpoint
CREATE POLICY stolen_vehicles_report ON public.stolen_vehicles FOR INSERT WITH CHECK (
  app.is_staff() OR (verified = false AND status = 'active')
);--> statement-breakpoint
CREATE POLICY stolen_vehicles_update ON public.stolen_vehicles FOR UPDATE
  USING (app.is_admin() OR (app.is_staff() AND app.caller_agency() = 'police'))
  WITH CHECK (app.is_admin() OR (app.is_staff() AND app.caller_agency() = 'police'));--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON public.stolen_vehicles TO nsa_app;
