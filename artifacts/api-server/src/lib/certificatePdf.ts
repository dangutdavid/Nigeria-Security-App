import QRCode from "qrcode";
import { EMBLEM_JPEG, EMBLEM_SIZE } from "./certificateEmblem";
import type { TrainingCertificate } from "./trainingStore";

/**
 * A one-page A4 landscape e-certificate as a PDF, written directly (the
 * standard Helvetica fonts need no embedding). The QR code and the printed
 * address open the public verification page for the certificate's code.
 *
 * The signature block names who issues certificates for the programme:
 * CERTIFICATE_SIGNATORY_NAME and CERTIFICATE_SIGNATORY_TITLE. Without a name
 * it reads "Signed electronically" over the title: the certificate is proven
 * by its code, not by a handwritten signature.
 */

export function signatory(): { name: string | null; title: string } {
  const name = pdfText(process.env["CERTIFICATE_SIGNATORY_NAME"] ?? "");
  const title = pdfText(process.env["CERTIFICATE_SIGNATORY_TITLE"] ?? "") || "Head of Training";
  return { name: name || null, title };
}

// Widths of ASCII 32..126 in 1/1000 em (Adobe core font metrics).
const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556,
  556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334,
  260, 334, 584,
];
const HELVETICA_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611,
  556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389,
  280, 389, 584,
];

/** Plain ASCII for the standard fonts: accents are dropped ("Ọlá" becomes "Ola"). */
export function pdfText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "")
    .trim();
}

function width(text: string, size: number, bold: boolean): number {
  const table = bold ? HELVETICA_BOLD : HELVETICA;
  let sum = 0;
  for (const ch of text) sum += table[ch.charCodeAt(0) - 32] ?? 556;
  return (sum * size) / 1000;
}

const escape = (text: string) => text.replace(/[\\()]/g, (ch) => `\\${ch}`);
const rgb = (hex: string) =>
  [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(3)).join(" ");

const W = 842;
const H = 595;

export function certificatePdf(certificate: TrainingCertificate, verifyUrl: string | null): Buffer {
  const ops: string[] = [];
  const fill = (hex: string) => ops.push(`${rgb(hex)} rg`);
  const stroke = (hex: string) => ops.push(`${rgb(hex)} RG`);
  const text = (
    value: string,
    size: number,
    y: number,
    opts: { bold?: boolean; italic?: boolean; color?: string; x?: number; centre?: number } = {},
  ) => {
    const clean = pdfText(value);
    const bold = !!opts.bold;
    // Helvetica-Oblique has the same widths as Helvetica.
    const x = opts.x ?? (opts.centre ?? W / 2) - width(clean, size, bold) / 2;
    fill(opts.color ?? "#1C2733");
    const font = bold ? "F2" : opts.italic ? "F3" : "F1";
    ops.push(`BT /${font} ${size} Tf ${x.toFixed(1)} ${y.toFixed(1)} Td (${escape(clean)}) Tj ET`);
  };
  /** Shrinks the size until the text fits the width. */
  const fitted = (value: string, size: number, maxWidth: number, bold: boolean) => {
    let s = size;
    while (s > 12 && width(pdfText(value), s, bold) > maxWidth) s -= 1;
    return s;
  };

  // Page, frame and header band.
  fill("#FFFFFF");
  ops.push(`0 0 ${W} ${H} re f`);
  stroke("#0F1B2D");
  ops.push(`4 w 24 24 ${W - 48} ${H - 48} re S`);
  stroke("#C8960C");
  ops.push(`1.5 w 34 34 ${W - 68} ${H - 68} re S`);
  fill("#0F1B2D");
  ops.push(`34 ${H - 112} ${W - 68} 78 re f`);
  // The emblem sits at the left of the band, the same navy as the band.
  ops.push(`q 60 0 0 60 52 ${H - 103} cm /Em Do Q`);
  text("SAFETY & SECURITY PLATFORM", 13, H - 66, { bold: true, color: "#FFFFFF" });
  text("E-Learning Programme", 11, H - 86, { color: "#D9E2EC" });

  text("Certificate of Completion", 34, H - 178, { bold: true, color: "#0F1B2D" });
  text("This certifies that", 14, H - 218, { color: "#4A5868" });
  const nameSize = fitted(certificate.holderName, 30, W - 160, true);
  text(certificate.holderName, nameSize, H - 262, { bold: true, color: "#0F4C81" });
  stroke("#C8960C");
  ops.push(`1 w 220 ${H - 276} m ${W - 220} ${H - 276} l S`);
  text("has successfully completed the e-learning course", 14, H - 306, { color: "#4A5868" });
  const titleSize = fitted(certificate.courseTitle, 21, W - 160, true);
  text(certificate.courseTitle, titleSize, H - 340, { bold: true });

  const percent = Math.round((certificate.score / certificate.total) * 100);
  const issued = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "Africa/Lagos" }).format(
    new Date(certificate.issuedAt),
  );
  text(`Score ${certificate.score} of ${certificate.total} (${percent}%)   -   Issued ${issued}`, 13, H - 374, { color: "#1C2733" });

  // Signature block, centred above the foot.
  const who = signatory();
  if (who.name) text(who.name, 16, 166, { italic: true, color: "#0F1B2D" });
  else text("Signed electronically", 12, 168, { italic: true, color: "#4A5868" });
  stroke("#1C2733");
  ops.push(`0.8 w ${W / 2 - 120} 158 m ${W / 2 + 120} 158 l S`);
  text(who.title, 11, 144, { bold: true, color: "#1C2733" });
  text("Safety & Security Platform", 10, 130, { color: "#4A5868" });

  // Code, verification and QR code at the foot.
  const left = 70;
  text("Certificate code", 10, 118, { x: left, color: "#4A5868" });
  text(certificate.id, 18, 96, { x: left, bold: true, color: "#0F1B2D" });
  if (verifyUrl) {
    text("Check it is genuine at", 10, 74, { x: left, color: "#4A5868" });
    text(verifyUrl, 10, 60, { x: left, bold: true, color: "#0F4C81" });
  }
  if (verifyUrl) {
    const qr = QRCode.create(verifyUrl, { errorCorrectionLevel: "M" });
    const n = qr.modules.size;
    const size = 104;
    const cell = size / n;
    const x0 = W - 70 - size;
    const y0 = 52;
    fill("#000000");
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (qr.modules.data[y * n + x]) {
          ops.push(`${(x0 + x * cell).toFixed(2)} ${(y0 + size - (y + 1) * cell).toFixed(2)} ${cell.toFixed(2)} ${cell.toFixed(2)} re`);
        }
      }
    }
    ops.push("f");
  }

  const stream = ops.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 4 0 R /F2 5 0 R /F3 8 0 R >> /XObject << /Em 9 0 R >> >> /Contents 6 0 R >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`,
    `<< /Title (${escape(pdfText(`${certificate.courseTitle} - ${certificate.id}`))}) /Producer (Safety & Security Platform) >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>",
    `<< /Type /XObject /Subtype /Image /Width ${EMBLEM_SIZE} /Height ${EMBLEM_SIZE} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${EMBLEM_JPEG.length} >>\nstream\n${EMBLEM_JPEG.toString("latin1")}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
