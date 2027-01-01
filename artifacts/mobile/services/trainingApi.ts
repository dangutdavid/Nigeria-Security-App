import { Platform } from "react-native";

import { mobileApiFetch } from "@/services/apiClient";
import { getMobileApiConfig, shouldUseApi } from "@/services/apiConfig";

/** E-learning courses, quizzes and e-certificates. The server marks every quiz. */

export interface CourseSummary {
  id: string;
  title: string;
  audience: string;
  summary: string;
  minutes: number;
  passMark: number;
  lessonCount: number;
  questionCount: number;
  /** Part of the signed-in user's own training (or the citizen course for the public). */
  required: boolean;
  /** False only for administrators looking at a switched-off course. */
  enabled: boolean;
}

export interface Course {
  id: string;
  title: string;
  audience: string;
  summary: string;
  minutes: number;
  passMark: number;
  lessons: Array<{ title: string; points: string[] }>;
  questions: Array<{ id: string; text: string; options: string[] }>;
}

export interface Certificate {
  id: string;
  courseId: string;
  courseTitle: string;
  holderName: string;
  role: string;
  agency: string | null;
  score: number;
  total: number;
  issuedAt: string;
}

export interface QuizResult {
  score: number;
  total: number;
  passed: boolean;
  results: Array<{ id: string; correct: boolean; answer: number; explain: string }>;
  certificate: Certificate | null;
  alreadyHeld: boolean;
}

export type Answer<T> = { ok: true; data: T } | { ok: false; error: string; status?: number };

const OFFLINE = "Training needs a connection to the server. Check your connection and try again.";

async function call<T>(options: Parameters<typeof mobileApiFetch>[0]): Promise<Answer<T>> {
  if (!shouldUseApi()) return { ok: false, error: OFFLINE };
  const result = await mobileApiFetch<T>(options);
  if (result.ok) return { ok: true, data: result.data };
  return { ok: false, error: result.status ? result.error : OFFLINE, status: result.status };
}

export const listCourses = (signedIn: boolean) =>
  call<{ courses: CourseSummary[] }>({ path: "/training/courses", requireAuth: signedIn });

export const getCourse = (id: string, signedIn: boolean) =>
  call<{ course: Course }>({ path: `/training/courses/${encodeURIComponent(id)}`, requireAuth: signedIn });

export const submitQuiz = (id: string, answers: number[], holderName: string | undefined, signedIn: boolean) =>
  call<QuizResult>({
    method: "POST",
    path: `/training/courses/${encodeURIComponent(id)}/attempts`,
    body: { answers, ...(holderName ? { holderName } : {}) },
    requireAuth: signedIn,
  });

export const myCertificates = () => call<{ certificates: Certificate[] }>({ path: "/training/my-certificates", requireAuth: true });

export const agencyCertificates = () => call<{ certificates: Certificate[] }>({ path: "/training/certificates", requireAuth: true });

export const verifyCertificate = (code: string) =>
  call<{ certificate: Certificate; signatory?: Signatory }>({
    path: `/training/certificates/${encodeURIComponent(code.trim().toUpperCase())}`,
  });

/** Who signs the programme's certificates; without a name they are signed electronically. */
export interface Signatory {
  name: string | null;
  title: string;
}

export const adminCourses = () =>
  call<{ courses: Array<{ id: string; title: string; audience: string; enabled: boolean; certificates: number }> }>({
    path: "/training/admin/courses",
    requireAuth: true,
  });

export const setCourseEnabled = (id: string, enabled: boolean) =>
  call<{ id: string; enabled: boolean }>({
    method: "PATCH",
    path: `/training/admin/courses/${encodeURIComponent(id)}`,
    body: { enabled },
    requireAuth: true,
  });

/** Where the app's web pages live, for links and the certificate's QR code. */
export function webOrigin(): string | null {
  if (Platform.OS === "web" && typeof window !== "undefined") return window.location.origin;
  return process.env.EXPO_PUBLIC_WEB_ORIGIN?.replace(/\/+$/, "") || null;
}

export function certificateLink(code: string): string | null {
  const origin = webOrigin();
  return origin ? `${origin}/certificate/${code}` : null;
}

/** The e-certificate PDF, made by the server. */
/** A full address for an API path, to open in the browser (a file download). */
export function absoluteApiUrl(path: string): string | null {
  const base = getMobileApiConfig().baseUrl;
  if (!base) return null;
  return `${base.startsWith("http") ? base : `${webOrigin() ?? ""}${base}`}${path}`;
}

export function certificatePdfUrl(code: string): string | null {
  const origin = webOrigin();
  return absoluteApiUrl(`/training/certificates/${encodeURIComponent(code)}/pdf${origin ? `?origin=${encodeURIComponent(origin)}` : ""}`);
}

export const AGENCY_NAMES: Record<string, string> = {
  frsc: "Federal Road Safety Corps",
  police: "Nigeria Police Force",
  vio: "Vehicle Inspection Officers",
  civil_defence: "Civil Defence (NSCDC)",
  admin: "Platform Administration",
};

export const ROLE_NAMES: Record<string, string> = {
  citizen: "Member of the public",
  officer: "Officer",
  supervisor: "Supervisor",
  commander: "Commander",
  admin: "Administrator",
  super_admin: "Super Administrator",
};
