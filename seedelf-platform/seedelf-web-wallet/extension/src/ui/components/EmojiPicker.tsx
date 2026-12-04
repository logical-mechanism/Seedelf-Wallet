// The message box's emoji (the owner, 2026-12-03): a fixed set of the system's own, drawn by its emoji font, so the
// wallet ships these characters and nothing else, no image and no library. A pick goes into the text as text: a
// message with one is a text message like any other (protocol.md §18), padded as every message is (§9).

import { useEffect, useId, useRef, useState } from "react";

import { useT } from "../../i18n";
import { SmileIcon } from "./Icons";

/**
 * The set, in the order the grid shows it: greetings and hands, faces, then things. Each is from Unicode 11 (2018) or
 * earlier, one character or one with its emoji variation selector (U+FE0F), with no joiner and no skin tone, so a
 * wallet on any system that draws emoji draws each as one.
 */
export const EMOJI = [
  "👋", "👍", "👎", "👏", "🙏", "🙌", "🤝", "✌️",
  "😀", "😂", "🙂", "😉", "😊", "😍", "😘", "🤗",
  "🤔", "😅", "😮", "😢", "😭", "😡", "😎", "🥳",
  "❤️", "🔥", "🎉", "✅", "❌", "💯", "🚀", "👀",
] as const;

/**
 * A round button that opens the set over the box, and closes it at a pick, a press elsewhere, or Escape. A pick is
 * handed to `onPick`, which puts it in the text.
 */
export function EmojiPicker({ onPick, disabled }: { onPick: (emoji: string) => void; disabled?: boolean }) {
  const t = useT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      toggle.current?.focus();
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <div className="emoji" ref={wrap}>
      <button
        type="button"
        ref={toggle}
        className="composer__emoji"
        onClick={() => setOpen(!open)}
        disabled={disabled}
        aria-label={t("messages.emoji")}
        title={t("messages.emoji")}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-testid="composer-emoji"
      >
        <SmileIcon size={19} />
      </button>
      {open && (
        <div className="emoji__grid" id={id} role="group" aria-label={t("messages.emoji")} data-testid="emoji-grid">
          {EMOJI.map((emoji) => (
            <button
              type="button"
              key={emoji}
              className="emoji__pick"
              onClick={() => {
                setOpen(false);
                onPick(emoji);
              }}
            >
              {emoji}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
