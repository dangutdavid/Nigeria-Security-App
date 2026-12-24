import { Feather } from "@expo/vector-icons";
import React from "react";
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from "react-native";

import { useColors } from "@/hooks/useColors";

/**
 * The end of a list that is read page by page. It keeps one fixed-height slot
 * while more can be loaded, so the list does not jump as it changes between
 * the spinner, the Load More button and the Try Again message.
 *
 * `button`: show a Load More button (screens that scroll a ScrollView, where
 * the end of the list cannot be detected). Without it the slot shows the
 * spinner only, for lists that load the next page as they reach the end.
 */
export function LoadMoreFooter({
  hasMore,
  loading,
  failed,
  onLoadMore,
  button = false,
  color,
}: {
  hasMore: boolean;
  loading: boolean;
  failed: boolean;
  onLoadMore: () => void;
  button?: boolean;
  /** Text colour of the button (an agency's readable brand colour). */
  color?: string;
}) {
  const colors = useColors();
  if (!hasMore && !failed) return null;
  const accent = color ?? colors.text;

  let content: React.ReactNode = null;
  if (loading) {
    content = <ActivityIndicator color={colors.mutedForeground} accessibilityLabel="Loading more" />;
  } else if (failed) {
    content = (
      <View style={styles.row}>
        <Text style={[styles.message, { color: colors.mutedForeground }]}>Could not load more.</Text>
        <TouchableOpacity accessibilityRole="button" onPress={onLoadMore} style={[styles.button, { borderColor: colors.border }]} activeOpacity={0.84}>
          <Feather name="refresh-cw" size={15} color={accent} />
          <Text style={[styles.buttonText, { color: accent }]}>Try Again</Text>
        </TouchableOpacity>
      </View>
    );
  } else if (button) {
    content = (
      <TouchableOpacity accessibilityRole="button" onPress={onLoadMore} style={[styles.button, { borderColor: colors.border }]} activeOpacity={0.84}>
        <Feather name="chevron-down" size={16} color={accent} />
        <Text style={[styles.buttonText, { color: accent }]}>Load More</Text>
      </TouchableOpacity>
    );
  }
  return <View style={styles.slot}>{content}</View>;
}

const styles = StyleSheet.create({
  slot: { height: 64, alignItems: "center", justifyContent: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  message: { fontSize: 13, fontFamily: "Inter_500Medium" },
  button: { minHeight: 44, paddingHorizontal: 16, borderRadius: 12, borderWidth: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  buttonText: { fontSize: 14, fontFamily: "Inter_700Bold" },
});
