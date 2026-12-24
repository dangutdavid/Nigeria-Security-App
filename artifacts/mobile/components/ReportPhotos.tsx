import { Feather } from "@expo/vector-icons";
import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Image, Modal, Pressable, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useColors } from "@/hooks/useColors";
import { listReportPhotos, reportPhotoUrl, type ReportPhoto } from "@/services/evidenceRepository";

const THUMB = 88;

type Loaded = { photo: ReportPhoto; url: string | null };
type State = { kind: "loading" } | { kind: "failed"; error: string } | { kind: "ready"; photos: Loaded[] };

/**
 * The photos a citizen attached to a report, for the staff handling it:
 * thumbnails that open a full-screen viewer.
 */
export function ReportPhotos({ reference, devicePhotoUri }: { reference: string; devicePhotoUri?: string }) {
  const colors = useColors();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [open, setOpen] = useState<number | null>(null);

  const load = useCallback(async () => {
    setState({ kind: "loading" });
    const list = await listReportPhotos(reference, devicePhotoUri).catch(() => ({ ok: false as const, error: "The photos could not be loaded." }));
    if (!list.ok) {
      setState({ kind: "failed", error: list.error });
      return;
    }
    const photos = await Promise.all(
      list.photos.map(async (photo) => ({ photo, url: await reportPhotoUrl(reference, photo).catch(() => null) })),
    );
    setState({ kind: "ready", photos });
  }, [reference, devicePhotoUri]);

  useEffect(() => {
    void load();
  }, [load]);

  /** A link that failed to load (expired, say) is asked for again. */
  const refresh = useCallback(
    async (index: number) => {
      if (state.kind !== "ready") return;
      const item = state.photos[index];
      if (!item) return;
      const url = await reportPhotoUrl(reference, item.photo, true).catch(() => null);
      setState((current) =>
        current.kind === "ready"
          ? { kind: "ready", photos: current.photos.map((p, i) => (i === index ? { ...p, url } : p)) }
          : current,
      );
    },
    [reference, state],
  );

  return (
    <View style={styles.section}>
      <Text style={[styles.title, { color: colors.text }]}>Photos</Text>
      {state.kind === "loading" ? (
        <View style={styles.slot} accessibilityLabel="Loading photos">
          <ActivityIndicator color={colors.mutedForeground} />
        </View>
      ) : state.kind === "failed" ? (
        <View style={styles.failed}>
          <Text style={[styles.message, { color: colors.fatal }]}>{state.error}</Text>
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => void load()}
            style={[styles.retry, { borderColor: colors.border }]}
          >
            <Feather name="refresh-cw" size={15} color={colors.text} />
            <Text style={[styles.retryText, { color: colors.text }]}>Try Again</Text>
          </TouchableOpacity>
        </View>
      ) : state.photos.length === 0 ? (
        <Text style={[styles.message, { color: colors.mutedForeground }]}>No photos were attached.</Text>
      ) : (
        <View style={styles.grid}>
          {state.photos.map((item, index) => (
            <Pressable
              key={item.photo.id}
              accessibilityRole="imagebutton"
              accessibilityLabel={`Photo ${index + 1} of ${state.photos.length}. Open full screen.`}
              onPress={() => setOpen(index)}
              style={[styles.thumb, { backgroundColor: colors.muted, borderColor: colors.border }]}
            >
              <Thumbnail url={item.url} />
            </Pressable>
          ))}
        </View>
      )}
      {state.kind === "ready" && open !== null ? (
        <PhotoViewer
          photos={state.photos}
          index={open}
          onIndex={setOpen}
          onClose={() => setOpen(null)}
          onRefresh={refresh}
        />
      ) : null}
    </View>
  );
}

function Thumbnail({ url }: { url: string | null }) {
  const colors = useColors();
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [url]);
  if (!url || broken) return <Feather name="image" size={22} color={colors.mutedForeground} />;
  return <Image source={{ uri: url }} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setBroken(true)} />;
}

function PhotoViewer({
  photos,
  index,
  onIndex,
  onClose,
  onRefresh,
}: {
  photos: Loaded[];
  index: number;
  onIndex: (index: number) => void;
  onClose: () => void;
  onRefresh: (index: number) => Promise<void>;
}) {
  const insets = useSafeAreaInsets();
  const [status, setStatus] = useState<"loading" | "shown" | "failed">("loading");
  const [retrying, setRetrying] = useState(false);
  const item = photos[index];
  const many = photos.length > 1;
  const url = item?.url ?? null;

  useEffect(() => setStatus(url ? "loading" : "failed"), [url, index]);

  async function tryAgain() {
    setRetrying(true);
    await onRefresh(index);
    setRetrying(false);
  }

  const go = (step: number) => onIndex((index + step + photos.length) % photos.length);

  return (
    <Modal visible animationType="fade" onRequestClose={onClose} transparent={false} supportedOrientations={["portrait", "landscape"]}>
      <View style={[styles.viewer, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 12 }]}>
        <View style={styles.viewerBar}>
          <Text style={styles.viewerCount} accessibilityLiveRegion="polite">
            {many ? `Photo ${index + 1} of ${photos.length}` : "Photo"}
          </Text>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close Photo" onPress={onClose} style={styles.viewerButton}>
            <Feather name="x" size={24} color="#fff" />
          </TouchableOpacity>
        </View>

        <View style={styles.stage}>
          {url ? (
            <Image
              key={url}
              source={{ uri: url }}
              style={styles.full}
              resizeMode="contain"
              accessibilityLabel={`Photo ${index + 1} attached to the report`}
              onLoad={() => setStatus("shown")}
              onError={() => setStatus("failed")}
            />
          ) : null}
          {status === "loading" ? (
            <View style={styles.overlay} pointerEvents="none">
              <ActivityIndicator color="#fff" size="large" />
            </View>
          ) : null}
          {status === "failed" ? (
            <View style={styles.overlay}>
              <Feather name="image" size={32} color="#fff" />
              <Text style={styles.viewerMessage}>This photo could not be shown.</Text>
              <TouchableOpacity
                accessibilityRole="button"
                onPress={() => void tryAgain()}
                disabled={retrying}
                style={[styles.viewerRetry, retrying && { opacity: 0.6 }]}
              >
                <View style={styles.iconSlot}>
                  {retrying ? <ActivityIndicator color="#fff" size="small" /> : <Feather name="refresh-cw" size={16} color="#fff" />}
                </View>
                <Text style={styles.viewerRetryText}>Try Again</Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </View>

        {many ? (
          <View style={styles.viewerNav}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Previous Photo" onPress={() => go(-1)} style={styles.viewerButton}>
              <Feather name="chevron-left" size={28} color="#fff" />
            </TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Next Photo" onPress={() => go(1)} style={styles.viewerButton}>
              <Feather name="chevron-right" size={28} color="#fff" />
            </TouchableOpacity>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  section: { gap: 10 },
  title: { fontSize: 15, fontFamily: "Inter_700Bold" },
  slot: { height: THUMB, alignItems: "center", justifyContent: "center" },
  failed: { gap: 10, alignItems: "flex-start" },
  message: { fontSize: 13, fontFamily: "Inter_400Regular", lineHeight: 19 },
  retry: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14 },
  retryText: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  thumb: { width: THUMB, height: THUMB, borderRadius: 10, borderWidth: 1, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  viewer: { flex: 1, backgroundColor: "#000" },
  viewerBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12 },
  viewerCount: { color: "#fff", fontSize: 15, fontFamily: "Inter_600SemiBold", paddingLeft: 4 },
  viewerButton: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.16)" },
  stage: { flex: 1, alignItems: "center", justifyContent: "center" },
  full: { width: "100%", height: "100%" },
  overlay: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
  viewerMessage: { color: "#fff", fontSize: 15, fontFamily: "Inter_500Medium", textAlign: "center" },
  viewerRetry: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 12, paddingHorizontal: 16, borderWidth: 1, borderColor: "rgba(255,255,255,0.6)" },
  iconSlot: { width: 18, height: 18, alignItems: "center", justifyContent: "center" },
  viewerRetryText: { color: "#fff", fontSize: 14, fontFamily: "Inter_600SemiBold" },
  viewerNav: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 20, paddingTop: 12 },
});
