import { forwardRef, useEffect, useRef, useState } from "react";
import { Mic } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The ask bar (Tim, 11 and 14 Dec; boards T1 and SW1): "What do you feel like
 * doing?", Ask, and a microphone where the browser can listen. One bar for
 * the whole site: the homepage and the Swipe tab both use this one.
 *
 * The bar only holds the words. The page decides what Ask does: on Swipe it
 * filters the cards, on the homepage it opens Swipe with the words.
 */

export const ASK_PLACEHOLDER = "What do you feel like doing?";

/** Where the homepage's ask goes: the Swipe tab, with the words. */
export function swipeAskHref(words: string): string {
  const text = words.trim();
  return text ? `/swipe?q=${encodeURIComponent(text.slice(0, 200))}` : "/swipe";
}

/** The browser's speech recognition, where there is one (Chrome, Safari, the app's web view on newer phones). */
function speechRecognitionClass(): any {
  if (typeof window === "undefined") return null;
  return (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition || null;
}

function useVoiceInput(onText: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const recognition = useRef<any>(null);
  const supported = !!speechRecognitionClass();

  useEffect(() => () => recognition.current?.abort?.(), []);

  const toggle = () => {
    const Recognition = speechRecognitionClass();
    if (!Recognition) return;
    if (listening) {
      recognition.current?.stop?.();
      return;
    }
    const instance = new Recognition();
    instance.lang = (typeof navigator !== "undefined" && navigator.language) || "en-GB";
    instance.interimResults = true;
    instance.maxAlternatives = 1;
    instance.onresult = (event: any) => {
      const text = Array.from(event.results ?? [])
        .map((result: any) => result?.[0]?.transcript ?? "")
        .join("")
        .trim();
      if (text) onText(text);
    };
    instance.onend = () => setListening(false);
    instance.onerror = () => setListening(false);
    recognition.current = instance;
    try {
      instance.start();
      setListening(true);
    } catch {
      setListening(false);
    }
  };

  return { supported, listening, toggle };
}

export type AskBarProps = {
  value: string;
  /** Typed or said: the words now in the bar. */
  onChange: (text: string) => void;
  /** Enter or Ask. */
  onAsk: (text: string) => void;
  /** The microphone started or stopped listening. */
  onListeningChange?: (listening: boolean) => void;
  /** Test ids: `${testId}`, `${testId}-input`, `${testId}-mic`, `${testId}-submit`. */
  testId?: string;
  className?: string;
};

export const AskBar = forwardRef<HTMLInputElement, AskBarProps>(function AskBar(
  { value, onChange, onAsk, onListeningChange, testId = "ask-bar", className },
  ref,
) {
  const voice = useVoiceInput(onChange);

  useEffect(() => {
    onListeningChange?.(voice.listening);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice.listening]);

  return (
    <form
      role="search"
      aria-label={ASK_PLACEHOLDER}
      onSubmit={(event) => {
        event.preventDefault();
        onAsk(value);
      }}
      className={className}
      data-testid={testId}
    >
      <div className="flex items-center gap-2 rounded-[26px] border-2 border-primary bg-white py-1.5 pl-4 pr-1.5 dark:bg-gray-900">
        <input
          ref={ref}
          type="search"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={ASK_PLACEHOLDER}
          aria-label={ASK_PLACEHOLDER}
          enterKeyHint="search"
          className="h-10 min-w-0 flex-1 bg-transparent text-sm font-bold text-gray-950 outline-none placeholder:text-gray-500 dark:text-white [&::-webkit-search-cancel-button]:hidden"
          data-testid={`${testId}-input`}
        />
        {voice.supported && (
          <button
            type="button"
            onClick={voice.toggle}
            aria-pressed={voice.listening}
            aria-label={voice.listening ? "Stop listening" : "Say it"}
            className={cn(
              "flex h-10 w-10 shrink-0 items-center justify-center rounded-full",
              voice.listening
                ? "animate-pulse bg-red-100 text-red-600"
                : "text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800",
            )}
            data-testid={`${testId}-mic`}
          >
            <Mic className="h-5 w-5" />
          </button>
        )}
        <button
          type="submit"
          className="h-10 shrink-0 rounded-full bg-primary px-4 text-sm font-extrabold text-white hover:bg-primary/90"
          data-testid={`${testId}-submit`}
        >
          Ask
        </button>
      </div>
    </form>
  );
});
