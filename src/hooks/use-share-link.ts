import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { translateBackendError } from "@/lib/backend-errors";

/** What `validate_vless_uri` reads out of a share link the app can use. */
export interface ShareLinkSummary {
  proxy_type: string;
  host: string;
  port: number;
}

/** The backend's answer for one exact link. */
interface ShareLinkValidation {
  link: string;
  summary: ShareLinkSummary | null;
  error: string | null;
}

/**
 * Asks the Rust parser about a share link while it is being typed: VMess
 * hides its server in base64, and whether a transport or a security layer is
 * usable is the parser's call. The answer is kept with the link it is for, so
 * an answer for an older link never counts.
 *
 * `enabled` is false while the form is on another protocol: a link left in it
 * is not this proxy.
 */
export function useShareLink(
  uri: string,
  enabled: boolean,
): { summary: ShareLinkSummary | null; error: string | null } {
  const { t } = useTranslation();
  const [validation, setValidation] = useState<ShareLinkValidation | null>(
    null,
  );
  const link = uri.trim();

  // Nothing is set here synchronously. Clearing the answer on every keystroke
  // made the textarea lose about one typed character in 50.
  useEffect(() => {
    if (!enabled || link.length === 0) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void invoke<ShareLinkSummary>("validate_vless_uri", { uri: link })
        .then((summary) => {
          if (!cancelled) setValidation({ link, summary, error: null });
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          setValidation({
            link,
            summary: null,
            error: translateBackendError(t, error),
          });
        });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [enabled, link, t]);

  const current = enabled && validation?.link === link ? validation : null;
  return { summary: current?.summary ?? null, error: current?.error ?? null };
}
