"use client";

import { useCallback, useEffect, useState } from "react";
import { KeyRound, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { format } from "date-fns";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { OpenKeyRequest } from "@/lib/key-release/staff";

const RECHECK_MS = 15_000;

interface KeyReleaseBannerProps {
  conversationId: string;
  /** Changes when the thread gets a message or is refreshed, to re-check. */
  refreshKey: string;
  /** Called after a release, so the thread shows the reply that was sent. */
  onReleased?: () => void;
}

/**
 * Activation keys in this conversation that the key-release bot would not
 * free on its own. Renders nothing when none are waiting.
 */
export function KeyReleaseBanner({ conversationId, refreshKey, onReleased }: KeyReleaseBannerProps) {
  const t = useTranslations("Inbox.keyRelease");
  const [loaded, setLoaded] = useState<{ conversationId: string; requests: OpenKeyRequest[] } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch(`/api/key-releases?conversation_id=${conversationId}`, { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((body: { requests: OpenKeyRequest[] } | null) => {
          if (alive && body) setLoaded({ conversationId, requests: body.requests });
        })
        .catch(() => {});
    void load();
    // The message reaches the inbox before the bot has checked the key.
    const recheck = setTimeout(load, RECHECK_MS);
    return () => {
      alive = false;
      clearTimeout(recheck);
    };
  }, [conversationId, refreshKey]);

  const decide = useCallback(
    async (request: OpenKeyRequest, action: "release" | "dismiss") => {
      setBusyId(request.id);
      try {
        const res = await fetch(`/api/key-releases/${request.id}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        });
        const body = (await res.json().catch(() => null)) as { replied?: boolean } | null;
        if (!res.ok && res.status !== 409) {
          toast.error(t("failed"));
          return;
        }
        setLoaded((current) =>
          current && { ...current, requests: current.requests.filter((r) => r.id !== request.id) },
        );
        if (res.status === 409) toast.info(t("gone"));
        else if (action === "dismiss") toast.success(t("dismissed"));
        else {
          if (body?.replied) toast.success(t("released"));
          else toast.warning(t("releasedNoReply"));
          onReleased?.();
        }
      } catch {
        toast.error(t("failed"));
      } finally {
        setBusyId(null);
      }
    },
    [onReleased, t],
  );

  if (!loaded || loaded.conversationId !== conversationId || loaded.requests.length === 0) return null;

  return (
    <div className="border-t border-border bg-muted/40">
      {loaded.requests.map((request) => (
        <div
          key={request.id}
          className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 text-xs sm:px-4"
        >
          <KeyRound className="h-4 w-4 flex-shrink-0 text-primary" aria-hidden />
          <div className="min-w-0 flex-1 basis-48">
            <p className="font-medium text-foreground">{t("title", { key: request.key })}</p>
            <p className="text-muted-foreground">
              {t(`reasons.${request.reason}`, {
                when: request.lastActivityAt
                  ? format(new Date(request.lastActivityAt), "yyyy-MM-dd HH:mm")
                  : "",
              })}
            </p>
          </div>
          <div className="flex flex-shrink-0 items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={busyId !== null}
              onClick={() => decide(request, "dismiss")}
            >
              {t("dismiss")}
            </Button>
            {request.canRelease && (
              <Button size="sm" disabled={busyId !== null} onClick={() => decide(request, "release")}>
                {busyId === request.id && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
                {t("release")}
              </Button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
