import QRCode from "qrcode";
import React, { useMemo } from "react";
import { View } from "react-native";

/**
 * QR code drawn with plain Views (no react-native-svg), so it works in Expo Go
 * and in already-installed builds without a native rebuild. Consecutive dark
 * modules in a row are merged into one View to keep the element count low.
 */
export function QrCode({
  value,
  size = 200,
  label = "QR code for your authenticator app",
}: {
  value: string;
  size?: number;
  label?: string;
}) {
  const rows = useMemo(() => {
    const qr = QRCode.create(value, { errorCorrectionLevel: "M" });
    const n = qr.modules.size;
    const data = qr.modules.data;
    const out: Array<Array<{ start: number; length: number }>> = [];
    for (let y = 0; y < n; y++) {
      const runs: Array<{ start: number; length: number }> = [];
      let x = 0;
      while (x < n) {
        if (data[y * n + x]) {
          const start = x;
          while (x < n && data[y * n + x]) x++;
          runs.push({ start, length: x - start });
        } else x++;
      }
      out.push(runs);
    }
    return { n, out };
  }, [value]);

  const quiet = 4; // quiet-zone modules required by scanners
  // Whole-pixel modules: fractional ones blur their edges, which some
  // scanners cannot read. The code may come out a little smaller than `size`.
  const cell = Math.max(1, Math.floor(size / (rows.n + quiet * 2)));
  const side = cell * (rows.n + quiet * 2);
  return (
    <View
      accessible
      accessibilityLabel={label}
      style={{ width: side, height: side, backgroundColor: "#FFFFFF", padding: cell * quiet }}
    >
      {rows.out.map((runs, y) => (
        <View key={y} style={{ height: cell, flexDirection: "row" }}>
          {runs.map((run) => (
            <View
              key={run.start}
              style={{ position: "absolute", left: run.start * cell, width: run.length * cell, height: cell, backgroundColor: "#000000" }}
            />
          ))}
        </View>
      ))}
    </View>
  );
}
