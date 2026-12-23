import { Feather } from "@expo/vector-icons";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { useColors } from "@/hooks/useColors";

/** What a list shows when there is nothing in it: an icon, a line saying so, and what to do next. */
export function EmptyState({ icon, title, text }: { icon: React.ComponentProps<typeof Feather>["name"]; title: string; text?: string }) {
  const colors = useColors();
  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={[styles.iconWrap, { backgroundColor: colors.muted }]}>
        <Feather name={icon} size={22} color={colors.mutedForeground} />
      </View>
      <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
      {text ? <Text style={[styles.text, { color: colors.mutedForeground }]}>{text}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { alignItems: "center", borderWidth: 1, borderRadius: 16, paddingVertical: 24, paddingHorizontal: 20, marginTop: 12, gap: 6 },
  iconWrap: { width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  title: { fontSize: 15, fontFamily: "Inter_600SemiBold", textAlign: "center" },
  text: { fontSize: 13, fontFamily: "Inter_400Regular", textAlign: "center", lineHeight: 19 },
});
