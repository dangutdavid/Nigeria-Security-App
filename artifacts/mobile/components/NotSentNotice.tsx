import React from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";

import { useColors } from "@/hooks/useColors";
import type { UnsentRecord } from "@/services/agencyRecordQueue";
import { confirmAction } from "@/utils/confirm";

/**
 * Says that this device's change to a record has not reached the server, and
 * why. When someone else changed the record first, the officer chooses which
 * version stays. Shows nothing while the change is simply waiting to upload.
 */
export function NotSentNotice({
  info,
  onTakeTheirs,
  onSendMine,
}: {
  info: UnsentRecord | undefined;
  onTakeTheirs: () => void;
  onSendMine: () => void;
}) {
  const colors = useColors();
  if (!info?.problem) return null;
  return (
    <View style={[styles.box, { backgroundColor: colors.warningLight, borderColor: colors.warning + "40" }]}>
      <Text style={[styles.title, { color: colors.warning }]}>Not Sent</Text>
      <Text style={[styles.text, { color: colors.text }]}>{info.problem}</Text>
      {info.conflict ? (
        <View style={styles.actions}>
          <TouchableOpacity
            accessibilityRole="button"
            onPress={onTakeTheirs}
            style={[styles.button, { borderColor: colors.border, backgroundColor: colors.card }]}
          >
            <Text style={[styles.buttonText, { color: colors.text }]}>Use Latest Version</Text>
          </TouchableOpacity>
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() =>
              confirmAction({
                title: "Send Your Version?",
                message: "Your copy replaces the newer one on the server. Changes others made since then will be lost.",
                confirmText: "Send Mine",
                destructive: true,
                onConfirm: onSendMine,
              })
            }
            style={[styles.button, { borderColor: colors.warning, backgroundColor: colors.card }]}
          >
            <Text style={[styles.buttonText, { color: colors.warning }]}>Send Mine</Text>
          </TouchableOpacity>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: 10, padding: 10, gap: 4, marginBottom: 10 },
  title: { fontSize: 12, fontFamily: "Inter_700Bold" },
  text: { fontSize: 12, fontFamily: "Inter_400Regular" },
  actions: { flexDirection: "row", gap: 8, marginTop: 6 },
  button: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 },
  buttonText: { fontSize: 12, fontFamily: "Inter_600SemiBold" },
});
