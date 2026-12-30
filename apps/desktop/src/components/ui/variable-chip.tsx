import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertCircle, Check, Loader2 } from "lucide-react";
import * as Popover from "@radix-ui/react-popover";
import { useEnvironmentStore } from "@/stores/environment-store";
import { saveEnvironment } from "@/lib/tauri-api";
import { DYNAMIC_VARIABLES } from "@/lib/variables";
import type { EnvironmentData } from "@apiark/types";

/** Persist a variable value to the active environment and refresh store state. */
export async function saveVariableToActiveEnvironment(
  varName: string,
  value: string,
): Promise<Record<string, string>> {
  const { activeCollectionPath, activeEnvironmentName, environments } =
    useEnvironmentStore.getState();
  if (!activeCollectionPath || !activeEnvironmentName) {
    return useEnvironmentStore.getState().getResolvedVariables();
  }

  const env = environments.find((e) => e.name === activeEnvironmentName);
  if (!env) {
    return useEnvironmentStore.getState().getResolvedVariables();
  }

  const updatedEnv: EnvironmentData = {
    ...env,
    variables: { ...env.variables, [varName]: value },
  };
  await saveEnvironment(activeCollectionPath, updatedEnv);
  await useEnvironmentStore.getState().loadEnvironments(activeCollectionPath);
  return useEnvironmentStore.getState().getResolvedVariables();
}

/**
 * Clickable `{{variable}}` chip — same popover UX as the URL bar.
 * Opens immediately on click (no native title-tooltip delay).
 */
export function VariableChip({
  varName,
  resolved,
  onSaved,
}: {
  varName: string;
  resolved: string | undefined;
  onSaved?: (resolved: Record<string, string>) => void;
}) {
  const { t } = useTranslation();
  const activeEnvName = useEnvironmentStore((s) => s.activeEnvironmentName);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(resolved ?? "");
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const isDynamic = varName.startsWith("$");
  const dynamicMeta = isDynamic
    ? DYNAMIC_VARIABLES.find((d) => d.name === varName)
    : undefined;
  const isUnresolved = !isDynamic && resolved === undefined;

  useEffect(() => {
    if (!open) setDraft(resolved ?? "");
  }, [resolved, open]);

  useEffect(() => {
    if (open && !isDynamic) {
      const timer = setTimeout(() => inputRef.current?.focus(), 50);
      return () => clearTimeout(timer);
    }
  }, [open, isDynamic]);

  const handleSave = async () => {
    if (isDynamic) {
      setOpen(false);
      return;
    }
    if (draft === (resolved ?? "") && resolved !== undefined) {
      setOpen(false);
      return;
    }
    setSaving(true);
    try {
      const next = await saveVariableToActiveEnvironment(varName, draft);
      onSaved?.(next);
      setOpen(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={`inline rounded px-0.5 font-mono transition-colors ${
            isUnresolved
              ? "text-(--color-warning) bg-(--color-warning)/10 hover:bg-(--color-warning)/20"
              : "text-(--color-accent) bg-(--color-accent)/10 hover:bg-(--color-accent)/20"
          }`}
        >
          {`{{${varName}}}`}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="z-50 w-72 rounded-xl border border-(--color-border) bg-(--color-elevated) p-3 shadow-xl"
          sideOffset={6}
          align="start"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
        >
          <p className="mb-1.5 text-xs font-medium text-(--color-text-secondary)">
            <span className="font-mono text-(--color-accent)">{`{{${varName}}}`}</span>
            {isDynamic && (
              <span className="ml-1.5 rounded bg-(--color-card) px-1 py-0.5 text-[10px] font-normal text-(--color-text-muted)">
                dynamic
              </span>
            )}
          </p>

          {isDynamic ? (
            <p className="text-xs text-(--color-text-secondary)">
              {dynamicMeta?.description ?? "Resolved automatically at send time."}
            </p>
          ) : !activeEnvName ? (
            <div className="flex items-start gap-2 rounded-lg bg-(--color-warning)/10 px-2.5 py-2 text-xs text-(--color-text-secondary)">
              <AlertCircle className="mt-0.5 h-3 w-3 shrink-0 text-(--color-warning)" />
              <span>Select an environment from the header dropdown first.</span>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <input
                ref={inputRef}
                type="text"
                value={draft}
                placeholder="Set a value…"
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleSave();
                  }
                  if (e.key === "Escape") {
                    setOpen(false);
                  }
                }}
                disabled={saving}
                className="flex-1 rounded border border-(--color-border) bg-(--color-bg) px-2 py-1.5 text-xs text-(--color-text-primary) placeholder-(--color-text-dimmed) outline-none transition-colors focus:border-(--color-accent)/50 disabled:opacity-50"
              />
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className="shrink-0 rounded-md bg-(--color-accent) p-1.5 text-white transition-colors hover:bg-(--color-accent-hover) disabled:opacity-50"
                title={t("common.save")}
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          )}

          {!isDynamic && activeEnvName && (
            <p className="mt-2 text-[10px] text-(--color-text-dimmed)">
              Saves to <span className="font-mono">{activeEnvName}</span> environment. Press Enter to
              save.
            </p>
          )}
          <Popover.Arrow className="fill-(--color-border)" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
