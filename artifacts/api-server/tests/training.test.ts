import { describe, expect, it } from "vitest";
import request from "supertest";
import { app, loginAs } from "./helpers";
import { findCourse, TRAINING_COURSES } from "../src/lib/trainingCourses";

const rightAnswers = (id: string) => findCourse(id)!.questions.map((question) => question.answer);
const wrongAnswers = (id: string) => findCourse(id)!.questions.map((question) => (question.answer + 1) % question.options.length);
const bearer = async (badge: string, agency?: string) => ({ Authorization: `Bearer ${await loginAs(badge, "1234", agency)}` });

describe("e-learning and e-certificates", () => {
  it("every course has lessons, valid answers and a quiz that can be passed", () => {
    for (const course of TRAINING_COURSES) {
      expect(course.lessons.length, course.id).toBeGreaterThan(0);
      expect(course.questions.length, course.id).toBeGreaterThanOrEqual(8);
      for (const question of course.questions) {
        expect(question.answer, `${course.id} ${question.id}`).toBeLessThan(question.options.length);
      }
      expect(new Set(course.questions.map((question) => question.id)).size).toBe(course.questions.length);
    }
  });

  it("the public sees the citizen course only, without the answers", async () => {
    const list = await request(app).get("/api/training/courses");
    expect(list.status).toBe(200);
    expect(list.body.courses.map((course: { id: string }) => course.id)).toEqual(["citizen"]);

    const detail = await request(app).get("/api/training/courses/citizen");
    expect(detail.status).toBe(200);
    expect(JSON.stringify(detail.body)).not.toMatch(/"answer"|"explain"/);
    expect((await request(app).get("/api/training/courses/admin")).status).toBe(404);
  });

  it("a citizen who passes gets an e-certificate anyone can verify, with a PDF", async () => {
    const noName = await request(app).post("/api/training/courses/citizen/attempts").send({ answers: rightAnswers("citizen") });
    expect(noName.status).toBe(400);

    const failed = await request(app)
      .post("/api/training/courses/citizen/attempts")
      .send({ answers: wrongAnswers("citizen"), holderName: "Ngozi Okeke" });
    expect(failed.status).toBe(200);
    expect(failed.body).toMatchObject({ passed: false, score: 0, certificate: null });
    expect(failed.body.results[0]).toHaveProperty("explain");

    const passed = await request(app)
      .post("/api/training/courses/citizen/attempts")
      .send({ answers: rightAnswers("citizen"), holderName: "Ngozi Okeke" });
    expect(passed.body.passed).toBe(true);
    const code = passed.body.certificate.id as string;
    expect(code).toMatch(/^CERT-[2-9A-HJ-NP-Z]{10}$/);

    const verified = await request(app).get(`/api/training/certificates/${code.toLowerCase()}`);
    expect(verified.status).toBe(200);
    expect(verified.body.certificate).toMatchObject({ id: code, holderName: "Ngozi Okeke", courseId: "citizen", role: "citizen" });
    expect(verified.body.certificate).not.toHaveProperty("userId");
    expect(verified.body.signatory).toEqual({ name: null, title: "Head of Training" });

    const pdf = await request(app)
      .get(`/api/training/certificates/${code}/pdf?origin=${encodeURIComponent("https://app.example.org")}`)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => done(null, Buffer.concat(chunks)));
      });
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    const text = (pdf.body as Buffer).toString("latin1");
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text).toContain("Ngozi Okeke");
    expect(text).toContain(`https://app.example.org/certificate/${code}`);

    // An address that is not a plain origin is not printed.
    const odd = await request(app).get(`/api/training/certificates/${code}/pdf?origin=${encodeURIComponent("javascript:alert(1)")}`);
    expect(odd.text ?? "").not.toContain("javascript");

    expect((await request(app).get("/api/training/certificates/CERT-AAAAAAAAAA")).status).toBe(404);
    expect((await request(app).get("/api/training/certificates/not-a-code")).status).toBe(404);
  });

  it("an FRSC officer takes the staff and FRSC courses, and keeps one certificate per course", async () => {
    const headers = await bearer("FO-001", "frsc");
    const list = await request(app).get("/api/training/courses").set(headers);
    const required = list.body.courses.filter((course: { required: boolean }) => course.required).map((course: { id: string }) => course.id);
    expect(required).toEqual(["staff-essentials", "frsc-field"]);
    // The citizen course is open to staff too, as optional.
    expect(list.body.courses.map((course: { id: string }) => course.id)).toEqual(["citizen", "staff-essentials", "frsc-field"]);
    expect((await request(app).get("/api/training/courses/npf-field").set(headers)).status).toBe(404);

    const first = await request(app)
      .post("/api/training/courses/frsc-field/attempts")
      .set(headers)
      .send({ answers: rightAnswers("frsc-field"), holderName: "Someone Else" });
    expect(first.body.passed).toBe(true);
    const me = await request(app).get("/api/auth/me").set(headers);
    expect(first.body.certificate.holderName).toBe(me.body.user?.name ?? me.body.name);
    expect(first.body.certificate.agency).toBe("frsc");

    const again = await request(app).post("/api/training/courses/frsc-field/attempts").set(headers).send({ answers: rightAnswers("frsc-field") });
    expect(again.body).toMatchObject({ alreadyHeld: true });
    expect(again.body.certificate.id).toBe(first.body.certificate.id);

    const mine = await request(app).get("/api/training/my-certificates").set(headers);
    expect(mine.body.certificates.map((item: { id: string }) => item.id)).toContain(first.body.certificate.id);
  });

  it("an 80% pass mark: 8 of 10 passes, 7 does not", async () => {
    const headers = await bearer("FO-001", "frsc");
    const answers = rightAnswers("staff-essentials");
    const wrong = wrongAnswers("staff-essentials");
    const seven = answers.map((answer, index) => (index < 3 ? wrong[index] : answer));
    const eight = answers.map((answer, index) => (index < 2 ? wrong[index] : answer));
    const low = await request(app).post("/api/training/courses/staff-essentials/attempts").set(headers).send({ answers: seven });
    expect(low.body).toMatchObject({ score: 7, passed: false });
    const high = await request(app).post("/api/training/courses/staff-essentials/attempts").set(headers).send({ answers: eight });
    expect(high.body).toMatchObject({ score: 8, passed: true });
    const short = await request(app).post("/api/training/courses/staff-essentials/attempts").set(headers).send({ answers: [0, 1] });
    expect(short.status).toBe(400);
  });

  it("a supervisor sees their agency's certificates; officers cannot switch courses", async () => {
    const supervisor = await bearer("SV-042", "frsc");
    const records = await request(app).get("/api/training/certificates").set(supervisor);
    expect(records.status).toBe(200);
    expect(records.body.certificates.length).toBeGreaterThan(0);
    expect(records.body.certificates.every((item: { agency: string }) => item.agency === "frsc")).toBe(true);

    const officer = await bearer("FO-001", "frsc");
    expect((await request(app).patch("/api/training/admin/courses/citizen").set(officer).send({ enabled: false })).status).toBe(403);
  });

  it("a switched-off course disappears and takes no answers, while certificates still verify", async () => {
    const admin = await bearer("ADMIN-001");
    const citizen = await request(app)
      .post("/api/training/courses/citizen/attempts")
      .send({ answers: rightAnswers("citizen"), holderName: "Ada Obi" });
    const code = citizen.body.certificate.id as string;

    const off = await request(app).patch("/api/training/admin/courses/citizen").set(admin).send({ enabled: false });
    expect(off.body).toEqual({ id: "citizen", enabled: false });
    try {
      expect((await request(app).get("/api/training/courses")).body.courses).toEqual([]);
      expect((await request(app).get("/api/training/courses/citizen")).status).toBe(404);
      const refused = await request(app)
        .post("/api/training/courses/citizen/attempts")
        .send({ answers: rightAnswers("citizen"), holderName: "Ada Obi" });
      expect(refused.status).toBe(404);
      expect((await request(app).get(`/api/training/certificates/${code}`)).status).toBe(200);

      const adminView = await request(app).get("/api/training/admin/courses").set(admin);
      expect(adminView.body.courses.find((course: { id: string }) => course.id === "citizen")).toMatchObject({ enabled: false });
      const adminList = await request(app).get("/api/training/courses").set(admin);
      expect(adminList.body.courses.find((course: { id: string }) => course.id === "citizen")).toMatchObject({ enabled: false });
    } finally {
      await request(app).patch("/api/training/admin/courses/citizen").set(admin).send({ enabled: true });
    }
    expect((await request(app).get("/api/training/courses")).body.courses).toHaveLength(1);
  });
});
