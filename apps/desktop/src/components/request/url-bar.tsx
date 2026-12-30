import { forwardRef, useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useTabStore, useActiveTab } from "@/stores/tab-store";
import { useEnvironmentStore } from "@/stores/environment-store";
import type { HttpMethod } from "@apiark/types";
import { Loader2, Send, ChevronDown } from "lucide-react";
import * as Popover from "@radix-ui/react-popover";
import { HintTooltip } from "@/components/ui/hint-tooltip";
import { useVariableSuggestions } from "@/lib/variables";
import { useVariableAutocomplete } from "@/hooks/use-variable-autocomplete";
import { VariableSuggestionList } from "@/components/ui/variable-suggestion-list";
import { VariableChip } from "@/components/ui/variable-chip";

const METHODS: HttpMethod[] = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
];

const METHOD_COLORS: Record<HttpMethod, string> = {
  GET: "text-emerald-400",
  POST: "text-amber-400",
  PUT: "text-blue-400",
  PATCH: "text-purple-400",
  DELETE: "text-red-400",
  HEAD: "text-cyan-400",
  OPTIONS: "text-gray-400",
};

const METHOD_BG: Record<HttpMethod, string> = {
  GET: "bg-emerald-500/10",
  POST: "bg-amber-500/10",
  PUT: "bg-blue-500/10",
  PATCH: "bg-purple-500/10",
  DELETE: "bg-red-500/10",
  HEAD: "bg-cyan-500/10",
  OPTIONS: "bg-gray-500/10",
};

/** Extract all {{variableName}} references from a tab's fields */
function extractVariableRefs(tab: {
  url: string;
  headers: { key: string; value: string }[];
  params: { key: string; value: string }[];
  body: { content: string };
}): string[] {
  const text = [
    tab.url,
    ...tab.headers.flatMap((h) => [h.key, h.value]),
    ...tab.params.flatMap((p) => [p.key, p.value]),
    tab.body.content,
  ].join(" ");

  const matches = text.match(/\{\{([^}]+)\}\}/g);
  if (!matches) return [];
  return [...new Set(matches.map((m) => m.slice(2, -2)))];
}

/** Split a URL string into segments of plain text and {{variable}} references */
function splitUrlSegments(url: string): { type: "text" | "var"; value: string }[] {
  const segments: { type: "text" | "var"; value: string }[] = [];
  const regex = /\{\{([^}]+)\}\}/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(url)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: "text", value: url.slice(lastIndex, match.index) });
    }
    segments.push({ type: "var", value: match[1] });
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < url.length) {
    segments.push({ type: "text", value: url.slice(lastIndex) });
  }
  return segments;
}

type UrlBarProps = {
  /** Extra buttons to render between the URL input and the Send button */
  extraActions?: React.ReactNode;
  /** Override the Send button entirely (used by WS/SSE for Connect/Disconnect) */
  sendButton?: React.ReactNode;
  /** Disable URL input (e.g. while WS is connected) */
  urlDisabled?: boolean;
};

export const UrlBar = forwardRef<HTMLInputElement, UrlBarProps>(function UrlBar(
  { extraActions, sendButton, urlDisabled },
  ref,
) {
  const { t } = useTranslation();
  const tab = useActiveTab();
  const { setMethod, setUrl, send } = useTabStore();
  const [resolvedVars, setResolvedVars] = useState<Record<string, string>>({});
  const [inputFocused, setInputFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // Merge forwarded ref with local ref
  const setRefs = useCallback(
    (el: HTMLInputElement | null) => {
      (inputRef as React.MutableRefObject<HTMLInputElement | null>).current = el;
      if (typeof ref === "function") ref(el);
      else if (ref) (ref as React.MutableRefObject<HTMLInputElement | null>).current = el;
    },
    [ref],
  );

  const variableRefs = useMemo(
    () => (tab ? extractVariableRefs(tab) : []),
    [tab?.url, tab?.headers, tab?.params, tab?.body.content],
  );

  const activeEnvName = useEnvironmentStore((s) => s.activeEnvironmentName);

  // Autocomplete for `{{` variable references while typing the URL.
  const variableSuggestions = useVariableSuggestions();
  const {
    isOpen: suggestOpen,
    filtered: suggestFiltered,
    highlightIndex: suggestHighlight,
    setHighlightIndex: setSuggestHighlight,
    handleValueChange: handleUrlAutocompleteChange,
    handleKeyDown: handleSuggestKeyDown,
    select: selectSuggestion,
  } = useVariableAutocomplete({
    value: tab?.url ?? "",
    onChange: setUrl,
    suggestions: variableSuggestions,
    inputRef,
  });

  // Resolve variables eagerly
  useEffect(() => {
    if (variableRefs.length === 0) {
      setResolvedVars({});
      return;
    }
    useEnvironmentStore
      .getState()
      .getResolvedVariables()
      .then(setResolvedVars)
      .catch(() => setResolvedVars({}));
  }, [variableRefs, activeEnvName]);

  // URL segments for the overlay
  const urlSegments = useMemo(() => (tab ? splitUrlSegments(tab.url) : []), [tab?.url]);
  const hasVariablesInUrl = urlSegments.some((s) => s.type === "var");

  const sendBtnRef = useRef<HTMLButtonElement>(null);

  const flashSendButton = useCallback((success: boolean) => {
    const btn = sendBtnRef.current;
    if (!btn) return;
    const cls = success ? "animate-flash-green" : "animate-flash-red";
    btn.classList.add(cls);
    const onEnd = () => { btn.classList.remove(cls); btn.removeEventListener("animationend", onEnd); };
    btn.addEventListener("animationend", onEnd);
  }, []);

  // Watch for response/error changes to flash the send button
  useEffect(() => {
    if (!tab || tab.loading) return;
    if (tab.response) flashSendButton(tab.response.status < 400);
    else if (tab.error) flashSendButton(false);
  }, [tab?.response, tab?.error, tab?.loading, flashSendButton]);

  if (!tab) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (handleSuggestKeyDown(e)) return;
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      send();
    }
  };

  // NOTE: Global Cmd/Ctrl+Enter is handled centrally in App.tsx via the shortcuts store.
  // A duplicate handler here was causing double-sends. Removed.

  const controlH = "h-8";
  const protocolBadgeClass =
    `inline-flex ${controlH} shrink-0 items-center justify-center rounded-md px-2.5 text-xs font-bold leading-none`;

  return (
    <div data-tour="url-bar" className="flex items-center gap-2 bg-(--color-card) px-4 py-2.5">
      {/* Method selector — show static badge for non-HTTP protocols */}
      {tab.protocol === "graphql" ? (
        <span className={`${protocolBadgeClass} bg-violet-500/15 text-violet-400`}>
          GQL
        </span>
      ) : tab.protocol === "websocket" ? (
        <span className={`${protocolBadgeClass} bg-cyan-500/15 text-cyan-400`}>
          WS
        </span>
      ) : tab.protocol === "sse" ? (
        <span className={`${protocolBadgeClass} bg-orange-500/15 text-orange-400`}>
          SSE
        </span>
      ) : tab.protocol === "grpc" ? (
        <span className={`${protocolBadgeClass} bg-green-500/15 text-green-400`}>
          gRPC
        </span>
      ) : (
        <MethodSelect value={tab.method} onChange={setMethod} />
      )}

      {/* URL input with variable highlighting overlay */}
      <div className="relative min-w-0 flex-1 self-center">
        <input
          ref={setRefs}
          type="text"
          value={tab.url}
          onChange={(e) =>
            handleUrlAutocompleteChange(e.target.value, e.target.selectionStart ?? e.target.value.length)
          }
          onKeyDown={handleKeyDown}
          onFocus={() => setInputFocused(true)}
          onBlur={() => setInputFocused(false)}
          disabled={urlDisabled}
          placeholder={t("request.urlPlaceholder")}
          className={`box-border ${controlH} w-full rounded-md border border-(--color-border) bg-(--color-elevated) px-3 text-sm leading-none outline-none transition-all focus:border-(--color-accent)/50 focus:ring-2 focus:ring-(--color-accent)/20 disabled:opacity-60 ${
            hasVariablesInUrl && !inputFocused
              ? "text-transparent caret-(--color-text-primary)"
              : "text-(--color-text-primary)"
          } placeholder-(--color-text-dimmed)`}
        />
        {suggestOpen && (
          <VariableSuggestionList
            suggestions={suggestFiltered}
            highlightIndex={suggestHighlight}
            onHighlight={setSuggestHighlight}
            onSelect={selectSuggestion}
          />
        )}
        {/* Colored overlay — visible when input is NOT focused and URL has variables */}
        {hasVariablesInUrl && !inputFocused && (
          <div
            className="pointer-events-none absolute inset-0 flex items-center px-3 text-sm leading-none"
            aria-hidden="true"
          >
            <div className="flex items-center overflow-hidden whitespace-nowrap">
              {urlSegments.map((seg, i) =>
                seg.type === "text" ? (
                  <span key={i} className="text-(--color-text-primary)">
                    {seg.value}
                  </span>
                ) : (
                  <span key={i} className="pointer-events-auto">
                    <VariableChip
                      varName={seg.value}
                      resolved={resolvedVars[seg.value]}
                      onSaved={setResolvedVars}
                    />
                  </span>
                ),
              )}
            </div>
          </div>
        )}
      </div>

      {/* Extra protocol-specific actions */}
      {extraActions}

      {/* Send button (or custom override for WS/SSE) */}
      {sendButton ?? (
        <div className="relative shrink-0 self-center">
          <button
            ref={sendBtnRef}
            data-tour="send-btn"
            onClick={send}
            disabled={tab.loading || !tab.url.trim()}
            className={`box-border flex ${controlH} items-center gap-1.5 rounded-md bg-(--color-accent) px-4 text-xs font-semibold leading-none text-white transition-all hover:bg-(--color-accent-hover) disabled:cursor-not-allowed disabled:opacity-50 active:scale-[0.98]`}
          >
            {tab.loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            {t("request.send")}
          </button>
          <HintTooltip hintId="send-shortcut" message="Tip: Press Ctrl+Enter to send requests quickly" />
        </div>
      )}
    </div>
  );
});

function MethodSelect({
  value,
  onChange,
}: {
  value: HttpMethod;
  onChange: (method: HttpMethod) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label="HTTP method"
          className={`${METHOD_COLORS[value]} ${METHOD_BG[value]} box-border inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md px-2.5 text-xs font-bold leading-none outline-none transition-colors hover:brightness-110 focus-visible:ring-2 focus-visible:ring-(--color-accent)/50`}
        >
          <span className="min-w-[3.25rem] text-center">{value}</span>
          <ChevronDown className="h-3 w-3 opacity-70" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          className="z-50 min-w-[7.5rem] overflow-hidden rounded-md border border-(--color-border) bg-(--color-elevated) p-1 shadow-lg"
        >
          {METHODS.map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => {
                onChange(m);
                setOpen(false);
              }}
              className={`flex w-full items-center rounded px-2.5 py-1.5 text-xs font-bold leading-none transition-colors hover:bg-(--color-card) ${
                METHOD_COLORS[m]
              } ${m === value ? METHOD_BG[m] : ""}`}
            >
              {m}
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
