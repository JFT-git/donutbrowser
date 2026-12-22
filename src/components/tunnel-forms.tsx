import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LuCheck, LuLaptop, LuRefreshCw } from "react-icons/lu";
import { SegmentedControl } from "@/components/settings/settings-primitives";
import { Button } from "@/components/ui/button";
import { FOCUS_RING } from "@/components/ui/focus-ring";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

/** What the VPN form can make besides a WireGuard tunnel. */
export type LocalProxyType = "socks5" | "http";

/** A proxy client `detect_local_proxies` found running on this computer. */
interface LocalProxy {
  app: string | null;
  host: string;
  port: number;
  proxy_type: LocalProxyType;
  needs_auth: boolean;
}

export interface LocalClientFields {
  localType: LocalProxyType;
  localPort: string;
  localUsername: string;
  localPassword: string;
}

export function ShareLinkField({
  value,
  onChange,
  error,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  error: string | null;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-2">
      <Label htmlFor="vpn-share-link">{t("proxies.form.vlessUri")}</Label>
      <Textarea
        id="vpn-share-link"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={t("proxies.form.vlessUriPlaceholder", {
          scheme: "vless",
        })}
        disabled={disabled}
        aria-invalid={error !== null}
        aria-describedby="vpn-share-link-help"
        autoCapitalize="none"
        autoComplete="off"
        spellCheck={false}
        className="min-h-28 resize-y font-mono text-xs leading-relaxed"
      />
      <p
        id="vpn-share-link-help"
        className={cn(
          "text-xs",
          error ? "text-destructive-text" : "text-muted-foreground",
        )}
        role={error ? "alert" : undefined}
      >
        {error ?? t("vpns.form.linkHint")}
      </p>
    </div>
  );
}

/** The clients running now, one click each, over the fields for any other. */
export function LocalClientFieldset({
  value,
  onChange,
  onPickName,
  disabled,
}: {
  value: LocalClientFields;
  onChange: (value: Partial<LocalClientFields>) => void;
  /** The found client's name, for a form whose name is still empty. */
  onPickName: (name: string) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const [found, setFound] = useState<LocalProxy[] | null>(null);
  const [searching, setSearching] = useState(true);

  const search = useCallback(async () => {
    setSearching(true);
    try {
      setFound(await invoke<LocalProxy[]>("detect_local_proxies"));
    } catch (error) {
      console.error("Failed to look for local proxy clients:", error);
      setFound([]);
    } finally {
      setSearching(false);
    }
  }, []);

  useEffect(() => {
    void search();
  }, [search]);

  const nameOf = (proxy: LocalProxy) =>
    proxy.app ?? t("vpns.form.localSystemProxy");

  return (
    <div className="grid gap-4">
      <div className="grid gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">
            {t("vpns.form.localFound")}
          </span>
          <Button
            type="button"
            variant="subtle"
            size="sm"
            className="h-7 gap-1.5 text-xs"
            disabled={searching || disabled}
            onClick={() => void search()}
          >
            <LuRefreshCw
              className={cn(
                "size-3.5",
                searching && "animate-spin motion-reduce:animate-none",
              )}
              aria-hidden="true"
            />
            {t("vpns.form.localSearch")}
          </Button>
        </div>
        {found && found.length > 0 ? (
          <ul className="grid gap-1">
            {found.map((proxy) => {
              const chosen =
                value.localPort === String(proxy.port) &&
                value.localType === proxy.proxy_type;
              return (
                <li key={proxy.port}>
                  <button
                    type="button"
                    data-slot="local-proxy"
                    data-port={proxy.port}
                    aria-pressed={chosen}
                    disabled={disabled}
                    onClick={() => {
                      onChange({
                        localType: proxy.proxy_type,
                        localPort: String(proxy.port),
                      });
                      onPickName(nameOf(proxy));
                    }}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors",
                      chosen
                        ? "bg-primary/10"
                        : "bg-foreground/5 hover:bg-foreground/8",
                      FOCUS_RING,
                    )}
                  >
                    {chosen ? (
                      <LuCheck className="size-4 shrink-0" aria-hidden="true" />
                    ) : (
                      <LuLaptop
                        className="size-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    )}
                    <span className="min-w-0 flex-1 truncate">
                      {nameOf(proxy)}
                    </span>
                    {proxy.needs_auth && (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {t("vpns.form.localNeedsAuth")}
                      </span>
                    )}
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">
                      {proxy.proxy_type.toUpperCase()} :{proxy.port}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p
            className="text-xs text-pretty text-muted-foreground"
            role="status"
          >
            {searching || found === null
              ? t("vpns.form.localSearching")
              : t("vpns.form.localNone")}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <div className="grid gap-2">
          <span className="text-sm font-medium">{t("proxies.form.type")}</span>
          <SegmentedControl
            label={t("proxies.form.type")}
            value={value.localType}
            onValueChange={(localType) => onChange({ localType })}
            options={[
              { value: "socks5", label: "SOCKS5" },
              { value: "http", label: "HTTP" },
            ]}
          />
        </div>
        <div className="grid min-w-32 flex-1 gap-2">
          <Label htmlFor="vpn-local-port">{t("proxies.form.port")}</Label>
          <Input
            id="vpn-local-port"
            type="number"
            min="1"
            max="65535"
            value={value.localPort}
            onChange={(event) => onChange({ localPort: event.target.value })}
            placeholder="7890"
            disabled={disabled}
          />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div className="grid gap-2">
          <Label htmlFor="vpn-local-username">
            {t("proxies.form.username")}
          </Label>
          <Input
            id="vpn-local-username"
            value={value.localUsername}
            onChange={(event) =>
              onChange({ localUsername: event.target.value })
            }
            placeholder={t("proxies.form.usernamePlaceholder")}
            autoComplete="off"
            disabled={disabled}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="vpn-local-password">
            {t("proxies.form.password")}
          </Label>
          <Input
            id="vpn-local-password"
            type="password"
            value={value.localPassword}
            onChange={(event) =>
              onChange({ localPassword: event.target.value })
            }
            placeholder={t("proxies.form.passwordPlaceholder")}
            autoComplete="off"
            disabled={disabled}
          />
        </div>
      </div>
      <p className="text-xs text-pretty text-muted-foreground">
        {t("vpns.form.localHint")}
      </p>
    </div>
  );
}
