import { useTranslation } from "react-i18next";
import { LuPencil, LuTrash2 } from "react-icons/lu";
import { KindLabel, RowAction, RowActions } from "@/components/entity-page";
import { ProxyCheckButton } from "@/components/proxy-check-button";
import { proxyProtocolToken } from "@/lib/proxy-string";
import { canonicalProxyType } from "@/lib/proxy-type";
import type { StoredProxy } from "@/types";

/**
 * The connections of the VPN tab that are not WireGuard: share links and the
 * proxy clients of this computer. They are stored proxies, so they are on the
 * Proxies tab too, with its bulk actions.
 */
export function TunnelProxyList({
  proxies,
  usage,
  onEdit,
  onDelete,
}: {
  proxies: StoredProxy[];
  usage: Record<string, number>;
  onEdit: (proxy: StoredProxy) => void;
  onDelete: (proxy: StoredProxy) => void;
}) {
  const { t } = useTranslation();
  return (
    <section
      data-slot="tunnel-proxies"
      className="flex shrink-0 flex-col gap-2"
      aria-labelledby="tunnel-proxies-title"
    >
      <h3
        id="tunnel-proxies-title"
        className="text-xs font-medium text-muted-foreground"
      >
        {t("vpns.tunnels.title")}
      </h3>
      <ul className="max-h-60 overflow-y-auto">
        {proxies.map((proxy) => {
          const used = usage[proxy.id] ?? 0;
          const { proxy_type, host, port } = proxy.proxy_settings;
          return (
            <li
              key={proxy.id}
              data-proxy-id={proxy.id}
              className="flex items-center gap-3 rounded-lg px-2 py-1.5 text-sm hover:bg-foreground/5"
            >
              <span className="min-w-0 flex-1 truncate font-medium">
                {proxy.name}
              </span>
              <KindLabel className="uppercase">
                {proxyProtocolToken(canonicalProxyType(proxy_type))}
              </KindLabel>
              <span className="w-48 truncate font-mono text-xs text-muted-foreground">
                {host}:{port}
              </span>
              <ProxyCheckButton proxy={proxy} />
              <RowActions>
                <RowAction
                  label={t("proxies.management.editProxy")}
                  icon={<LuPencil />}
                  onClick={() => onEdit(proxy)}
                />
                <RowAction
                  label={t("proxies.management.deleteProxy")}
                  tooltip={
                    used > 0
                      ? t("proxies.management.cannotDelete", { count: used })
                      : undefined
                  }
                  icon={<LuTrash2 />}
                  tone="destructive"
                  disabled={used > 0}
                  onClick={() => onDelete(proxy)}
                />
              </RowActions>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
