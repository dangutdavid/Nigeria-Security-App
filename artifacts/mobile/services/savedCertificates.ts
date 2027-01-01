import AsyncStorage from "@react-native-async-storage/async-storage";

import type { Certificate } from "@/services/trainingApi";

/**
 * E-certificates earned on this phone, so a citizen (who has no account) can
 * open them again. The server holds the certificate itself; this is a list of
 * what to show.
 */
const KEY = "@training_certificates_v1";

export type SavedCertificate = Pick<Certificate, "id" | "courseId" | "courseTitle" | "holderName" | "issuedAt">;

export async function savedCertificates(): Promise<SavedCertificate[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as SavedCertificate[]) : [];
  } catch {
    return [];
  }
}

export async function saveCertificate(certificate: Certificate): Promise<void> {
  const { id, courseId, courseTitle, holderName, issuedAt } = certificate;
  const others = (await savedCertificates()).filter((item) => item.id !== id);
  await AsyncStorage.setItem(KEY, JSON.stringify([{ id, courseId, courseTitle, holderName, issuedAt }, ...others].slice(0, 50))).catch(
    () => undefined,
  );
}
