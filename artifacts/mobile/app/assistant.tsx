import { Feather } from "@expo/vector-icons";
import React, { useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import type { ScrollViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ScreenHeader } from "@/components/ScreenHeader";
import { useColors } from "@/hooks/useColors";
import { AssistantMessage, sendAssistantMessage } from "@/services/assistantRepository";

const ACCENT = "#0F4C81";

// A notice is shown to the person but never sent to the assistant.
type ChatMessage = AssistantMessage & { notice?: boolean; guide?: boolean };

const GREETING: ChatMessage = {
  role: "assistant",
  content:
    "Hi! I'm the safety assistant. I can help you report an incident, track a report by reference, or explain which agency handles what. For a life-threatening emergency, call 112.",
};

export default function AssistantScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollViewInstance>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([GREETING]);
  const [startOver, setStartOver] = useState(false);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);

  async function handleSend() {
    const text = input.trim();
    if (!text || sending) return;
    const next: ChatMessage[] = [...messages, { role: "user", content: text }];
    setMessages(next);
    setInput("");
    setSending(true);
    requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
    try {
      // Only forward the real conversation turns (skip the greeting and notices).
      const conversation = next
        .filter((m) => m !== GREETING && !m.notice)
        .map(({ role, content }) => ({ role, content }));
      const result = await sendAssistantMessage(conversation);
      if (result.source === "failed") {
        setStartOver(result.startOver);
        setMessages((prev) => [...prev, { role: "assistant", content: `${result.reason} For a life-threatening emergency, call 112.`, notice: true }]);
      } else {
        setStartOver(false);
        setMessages((prev) => [...prev, { role: "assistant", content: result.reply, guide: result.source === "guide" }]);
      }
    } catch {
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: "Sorry, something went wrong. Please try again.", notice: true },
      ]);
    } finally {
      setSending(false);
      requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
    }
  }

  return (
    <KeyboardAvoidingView
      style={[styles.root, { backgroundColor: colors.background }]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScreenHeader title="Safety Assistant" subtitle="Reporting & tracking help" color={ACCENT} />

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 16 }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
      >
        {messages.map((message, index) => (
          <View
            key={index}
            style={[
              styles.bubble,
              message.role === "user"
                ? [styles.userBubble, { backgroundColor: ACCENT }]
                : [styles.assistantBubble, message.notice
                  ? { backgroundColor: "#FDECEA", borderColor: "#E6A39B" }
                  : { backgroundColor: colors.card, borderColor: colors.border }],
            ]}
          >
            <Text style={[styles.bubbleText, { color: message.role === "user" ? "#fff" : message.notice ? "#8E1B10" : colors.text }]}>
              {message.content}
            </Text>
            {message.guide ? (
              <Text style={[styles.guideLabel, { color: colors.mutedForeground }]}>Built-in guide</Text>
            ) : null}
          </View>
        ))}
        {startOver && !sending ? (
          <TouchableOpacity
            style={[styles.bubble, styles.assistantBubble, { backgroundColor: ACCENT, borderColor: ACCENT }]}
            onPress={() => {
              setMessages([GREETING]);
              setStartOver(false);
            }}
          >
            <Text style={[styles.bubbleText, { color: "#fff" }]}>Start New Conversation</Text>
          </TouchableOpacity>
        ) : null}
        {sending ? (
          <View style={[styles.bubble, styles.assistantBubble, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <ActivityIndicator size="small" color={colors.mutedForeground} />
          </View>
        ) : null}
      </ScrollView>

      <View style={[styles.inputBar, { backgroundColor: colors.card, borderTopColor: colors.border, paddingBottom: insets.bottom + 10 }]}>
        <TextInput
          style={[styles.input, { backgroundColor: colors.muted, borderColor: colors.border, color: colors.text }]}
          value={input}
          onChangeText={setInput}
          maxLength={4000}
          placeholder="Ask about reporting or tracking…"
          placeholderTextColor={colors.mutedForeground}
          multiline
          onSubmitEditing={handleSend}
          returnKeyType="send"
        />
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Send"
          style={[styles.sendBtn, { backgroundColor: input.trim() && !sending ? ACCENT : colors.border }]}
          onPress={handleSend}
          disabled={!input.trim() || sending}
          activeOpacity={0.85}
        >
          <Feather name="send" size={18} color={input.trim() && !sending ? "#fff" : colors.mutedForeground} />
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { padding: 16, gap: 10 },
  bubble: { maxWidth: "86%", borderRadius: 16, paddingHorizontal: 14, paddingVertical: 10 },
  userBubble: { alignSelf: "flex-end", borderBottomRightRadius: 4 },
  assistantBubble: { alignSelf: "flex-start", borderWidth: 1, borderBottomLeftRadius: 4 },
  guideLabel: { fontSize: 12, fontFamily: "Inter_500Medium", marginTop: 6 },
  bubbleText: { fontSize: 14, fontFamily: "Inter_500Medium", lineHeight: 20 },
  inputBar: { flexDirection: "row", alignItems: "flex-end", gap: 10, paddingHorizontal: 12, paddingTop: 10, borderTopWidth: 1 },
  input: { flex: 1, maxHeight: 120, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, fontSize: 14, fontFamily: "Inter_500Medium" },
  sendBtn: { width: 44, height: 44, borderRadius: 14, alignItems: "center", justifyContent: "center" },
});
