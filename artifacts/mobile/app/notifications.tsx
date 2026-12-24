import React from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { NotificationCenter } from "@/components/NotificationCenter";
import { ScreenHeader } from "@/components/ScreenHeader";
import { useAgency } from "@/context/AgencyContext";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";

export default function NotificationsScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const { getAgencyById } = useAgency();
  // Staff see their agency's colour; the public see the app's blue.
  const color = user ? getAgencyById(user.agency)?.primaryColor ?? colors.primary : "#0F4C81";

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <ScreenHeader
        title={user ? "Notification Centre" : "Notifications"}
        subtitle={user ? "Alerts for you and your agency." : "Updates on a report you have sent."}
        color={color}
      />
      <NotificationCenter bottomPadding={insets.bottom + 30} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});
