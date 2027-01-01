CREATE TABLE "training_certificates" (
	"id" text PRIMARY KEY NOT NULL,
	"course_id" text NOT NULL,
	"course_title" text NOT NULL,
	"holder_name" text NOT NULL,
	"user_id" text,
	"role" text NOT NULL,
	"agency" text,
	"score" integer NOT NULL,
	"total" integer NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "training_course_settings" (
	"course_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "training_certificates_user_idx" ON "training_certificates" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "training_certificates_agency_idx" ON "training_certificates" USING btree ("agency");--> statement-breakpoint
-- Row-level security. A certificate is read by its holder, by administrators,
-- by supervisors and commanders of the holder's agency, and by anyone who has
-- its code (the public verification page sets that one code as a lookup). A
-- staff certificate can only be issued to the caller; a citizen's has no user.
-- Certificates are never changed once issued.
ALTER TABLE "training_certificates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "training_certificates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY training_certificates_read ON public.training_certificates FOR SELECT USING (
  app.is_admin()
  OR (user_id IS NOT NULL AND user_id = app.caller_user_id())
  OR (app.caller_role() IN ('supervisor', 'commander') AND agency = app.caller_agency())
  OR id = app.lookup('certificate_id')
);--> statement-breakpoint
CREATE POLICY training_certificates_issue ON public.training_certificates FOR INSERT WITH CHECK (
  (user_id IS NOT NULL AND user_id = app.caller_user_id())
  OR (user_id IS NULL AND role = 'citizen')
);--> statement-breakpoint
GRANT SELECT, INSERT ON public.training_certificates TO nsa_app;--> statement-breakpoint
-- Which courses are switched on is public; only administrators change it.
ALTER TABLE "training_course_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "training_course_settings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY training_course_settings_read ON public.training_course_settings FOR SELECT USING (true);--> statement-breakpoint
CREATE POLICY training_course_settings_admin ON public.training_course_settings FOR ALL
  USING (app.is_admin()) WITH CHECK (app.is_admin());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON public.training_course_settings TO nsa_app;
