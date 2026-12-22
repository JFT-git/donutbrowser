import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { LoadingButton } from "@/components/loading-button";
import { SegmentedControl } from "@/components/settings/settings-primitives";
import {
  type LocalClientFields,
  LocalClientFieldset,
  ShareLinkField,
} from "@/components/tunnel-forms";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RippleButton } from "@/components/ui/ripple";
import { ScrollArea } from "@/components/ui/scroll-area";
import { type ShareLinkSummary, useShareLink } from "@/hooks/use-share-link";
import { translateBackendError } from "@/lib/backend-errors";
import { clearCreateDraft, useCreateDraft } from "@/lib/create-drafts";
import { shareLinkName } from "@/lib/proxy-string";
import type { VpnConfig } from "@/types";

interface VpnFormDialogProps {
  isOpen: boolean;
  onClose: () => void;
  editingVpn?: VpnConfig | null;
}

interface WireGuardFormData {
  name: string;
  privateKey: string;
  address: string;
  dns: string;
  mtu: string;
  peerPublicKey: string;
  peerEndpoint: string;
  allowedIps: string;
  persistentKeepalive: string;
  presharedKey: string;
}

/** What the VPN form creates. The last two are saved as stored proxies. */
const VPN_KINDS = ["wireguard", "link", "local"] as const;
type VpnKind = (typeof VPN_KINDS)[number];

interface VpnDraft extends WireGuardFormData, LocalClientFields {
  kind: VpnKind;
  link: string;
}

/** The form's WireGuard values, as `get_vpn_config_fields` reads them. */
type WireGuardFields = Omit<WireGuardFormData, "name">;

const defaultWireGuardForm: WireGuardFormData = {
  name: "",
  privateKey: "",
  address: "",
  dns: "",
  mtu: "",
  peerPublicKey: "",
  peerEndpoint: "",
  allowedIps: "0.0.0.0/0, ::/0",
  persistentKeepalive: "",
  presharedKey: "",
};

const defaultDraft: VpnDraft = {
  ...defaultWireGuardForm,
  kind: "wireguard",
  link: "",
  localType: "socks5",
  localPort: "",
  localUsername: "",
  localPassword: "",
};

function buildWireGuardConfig(form: WireGuardFormData): string {
  const lines: string[] = ["[Interface]"];
  lines.push(`PrivateKey = ${form.privateKey.trim()}`);
  lines.push(`Address = ${form.address.trim()}`);
  if (form.dns.trim()) lines.push(`DNS = ${form.dns.trim()}`);
  if (form.mtu.trim()) lines.push(`MTU = ${form.mtu.trim()}`);
  lines.push("");
  lines.push("[Peer]");
  lines.push(`PublicKey = ${form.peerPublicKey.trim()}`);
  lines.push(`Endpoint = ${form.peerEndpoint.trim()}`);
  lines.push(`AllowedIPs = ${form.allowedIps.trim()}`);
  if (form.persistentKeepalive.trim())
    lines.push(`PersistentKeepalive = ${form.persistentKeepalive.trim()}`);
  if (form.presharedKey.trim())
    lines.push(`PresharedKey = ${form.presharedKey.trim()}`);
  return lines.join("\n");
}

export function VpnFormDialog({
  isOpen,
  onClose,
  editingVpn,
}: VpnFormDialogProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const handleClose = useCallback(() => {
    if (!busy) onClose();
  }, [busy, onClose]);

  return (
    <Dialog open={isOpen} onOpenChange={handleClose}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {editingVpn ? t("vpns.form.titleEdit") : t("vpns.form.titleCreate")}
          </DialogTitle>
          <DialogDescription>
            {editingVpn ? t("vpns.form.descEdit") : t("vpns.form.descCreate")}
          </DialogDescription>
        </DialogHeader>
        <VpnForm
          editingVpn={editingVpn}
          onDone={onClose}
          onCancel={handleClose}
          onBusyChange={setBusy}
        />
      </DialogContent>
    </Dialog>
  );
}

/**
 * The VPN fields and their footer, without a dialog: the VPN dialog and the
 * New surface both show it. A new VPN is a WireGuard tunnel, a share link or a
 * proxy client of this computer; its input is the session's draft.
 */
export function VpnForm({
  editingVpn,
  onDone,
  onCancel,
  onBusyChange,
}: {
  editingVpn?: VpnConfig | null;
  onDone: () => void;
  onCancel: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [wireGuardForm, setWireGuardForm] = useCreateDraft<VpnDraft>(
    editingVpn ? null : "vpn",
    editingVpn ? { ...defaultDraft, name: editingVpn.name } : defaultDraft,
  );
  const { kind } = wireGuardForm;
  const { summary: linkSummary, error: linkError } = useShareLink(
    wireGuardForm.link,
    kind === "link",
  );
  const linkName =
    shareLinkName(wireGuardForm.link) ||
    (linkSummary ? `${linkSummary.host}:${linkSummary.port}` : "");
  const [loadingFields, setLoadingFields] = useState(Boolean(editingVpn));
  const disabled = isSubmitting || loadingFields;

  useEffect(() => {
    if (!editingVpn) return;
    let live = true;
    setLoadingFields(true);
    invoke<WireGuardFields>("get_vpn_config_fields", { vpnId: editingVpn.id })
      .then((fields) => {
        if (live)
          setWireGuardForm({
            ...defaultDraft,
            ...fields,
            name: editingVpn.name,
          });
      })
      .catch((error: unknown) => {
        if (live)
          toast.error(
            t("errors.loadVpnConfigsFailed", {
              error: error instanceof Error ? error.message : String(error),
            }),
          );
      })
      .finally(() => {
        if (live) setLoadingFields(false);
      });
    return () => {
      live = false;
    };
  }, [editingVpn, setWireGuardForm, t]);

  useEffect(() => {
    onBusyChange?.(isSubmitting);
  }, [isSubmitting, onBusyChange]);

  const handleClose = onCancel;

  /** A share link or a local client: a stored proxy, not a WireGuard config. */
  const submitProxy = async (
    name: string,
    proxySettings: Record<string, unknown>,
  ) => {
    setIsSubmitting(true);
    try {
      await invoke("create_stored_proxy", { name, proxySettings });
      toast.success(t("vpns.form.connectionCreated"));
      clearCreateDraft("vpn");
      onDone();
    } catch (error) {
      toast.error(
        t("vpns.form.createFailed", {
          error: translateBackendError(t, error),
        }),
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const submitLink = async () => {
    const link = wireGuardForm.link.trim();
    if (!link) {
      toast.error(t("proxies.form.vlessUriRequired"));
      return;
    }
    // Create can be pressed before the answer about a fresh paste is in.
    let summary = linkSummary;
    try {
      summary ??= await invoke<ShareLinkSummary>("validate_vless_uri", {
        uri: link,
      });
    } catch (error) {
      toast.error(translateBackendError(t, error));
      return;
    }
    await submitProxy(
      wireGuardForm.name.trim() ||
        shareLinkName(link) ||
        `${summary.host}:${summary.port}`,
      { ...summary, vless_uri: link },
    );
  };

  const submitLocal = async () => {
    const port = Number(wireGuardForm.localPort);
    if (!wireGuardForm.name.trim()) {
      toast.error(t("vpns.form.nameRequired"));
      return;
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      toast.error(t("vpns.form.localPortInvalid"));
      return;
    }
    await submitProxy(wireGuardForm.name.trim(), {
      proxy_type: wireGuardForm.localType,
      host: "127.0.0.1",
      port,
      username: wireGuardForm.localUsername.trim() || undefined,
      password: wireGuardForm.localPassword || undefined,
    });
  };

  const submitWireGuard = useCallback(async () => {
    const { name, privateKey, address, peerPublicKey, peerEndpoint } =
      wireGuardForm;

    if (!name.trim()) {
      toast.error(t("vpns.form.nameRequired"));
      return;
    }
    if (!privateKey.trim()) {
      toast.error(t("vpns.form.privateKeyRequired"));
      return;
    }
    if (!address.trim()) {
      toast.error(t("vpns.form.addressRequired"));
      return;
    }
    if (!peerPublicKey.trim()) {
      toast.error(t("vpns.form.peerPublicKeyRequired"));
      return;
    }
    if (!peerEndpoint.trim()) {
      toast.error(t("vpns.form.peerEndpointRequired"));
      return;
    }

    setIsSubmitting(true);
    try {
      if (editingVpn) {
        const {
          name: _name,
          kind: _kind,
          link: _link,
          localType: _localType,
          localPort: _localPort,
          localUsername: _localUsername,
          localPassword: _localPassword,
          ...fields
        } = wireGuardForm;
        await invoke("update_vpn_config", {
          vpnId: editingVpn.id,
          name: name.trim(),
          fields,
        });
        await emit("vpn-configs-changed");
        toast.success(t("vpns.form.updated"));
      } else {
        await invoke("create_vpn_config_manual", {
          name: name.trim(),
          vpnType: "WireGuard",
          configData: buildWireGuardConfig(wireGuardForm),
        });
        await emit("vpn-configs-changed");
        toast.success(t("vpns.form.created"));
        clearCreateDraft("vpn");
      }
      onDone();
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      toast.error(
        editingVpn
          ? t("vpns.form.updateFailed", { error: errorMessage })
          : t("vpns.form.createFailed", { error: errorMessage }),
      );
    } finally {
      setIsSubmitting(false);
    }
  }, [editingVpn, wireGuardForm, onDone, t]);

  const updateWireGuard = useCallback(
    (field: keyof WireGuardFormData, value: string) => {
      setWireGuardForm((prev) => ({ ...prev, [field]: value }));
    },
    [setWireGuardForm],
  );

  return (
    <>
      {/* Above the scroll area: the kind stays in view in a low window. */}
      {!editingVpn && (
        <div className="flex">
          {" "}
          <SegmentedControl
            label={t("vpns.form.kind")}
            value={kind}
            onValueChange={(next) =>
              setWireGuardForm((prev) => ({ ...prev, kind: next }))
            }
            options={VPN_KINDS.map((each) => ({
              value: each,
              label: t(`vpns.form.kinds.${each}`),
            }))}
            slot="vpn-kind"
          />
        </div>
      )}
      <ScrollArea className="max-h-[min(60vh,calc(100vh-17.5rem))] overflow-y-auto pr-4">
        <div className="grid gap-4 py-2">
          <div className="grid gap-2">
            <Label htmlFor="wg-name">{t("vpns.form.name")}</Label>
            <Input
              id="wg-name"
              value={wireGuardForm.name}
              onChange={(e) => {
                updateWireGuard("name", e.target.value);
              }}
              placeholder={
                kind === "link" && linkName
                  ? linkName
                  : t("vpns.form.namePlaceholder")
              }
              disabled={disabled}
            />
          </div>

          {kind === "link" && (
            <ShareLinkField
              value={wireGuardForm.link}
              onChange={(link) =>
                setWireGuardForm((prev) => ({ ...prev, link }))
              }
              error={linkError}
              disabled={disabled}
            />
          )}
          {kind === "local" && (
            <LocalClientFieldset
              value={wireGuardForm}
              onChange={(next) =>
                setWireGuardForm((prev) => ({ ...prev, ...next }))
              }
              onPickName={(name) =>
                setWireGuardForm((prev) =>
                  prev.name.trim() ? prev : { ...prev, name },
                )
              }
              disabled={disabled}
            />
          )}
          {kind === "wireguard" && (
            <>
              <div className="grid gap-2">
                <Label htmlFor="wg-private-key">
                  {t("vpns.form.privateKey")}
                </Label>
                <Input
                  id="wg-private-key"
                  value={wireGuardForm.privateKey}
                  onChange={(e) => {
                    updateWireGuard("privateKey", e.target.value);
                  }}
                  placeholder={t("vpns.form.privateKeyPlaceholder")}
                  disabled={disabled}
                />
              </div>

              <div className="grid gap-2">
                <Label htmlFor="wg-address">{t("vpns.form.address")}</Label>
                <Input
                  id="wg-address"
                  value={wireGuardForm.address}
                  onChange={(e) => {
                    updateWireGuard("address", e.target.value);
                  }}
                  placeholder={t("vpns.form.addressPlaceholder")}
                  disabled={disabled}
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="grid gap-2">
                  <Label htmlFor="wg-dns">{t("vpns.form.dnsOptional")}</Label>
                  <Input
                    id="wg-dns"
                    value={wireGuardForm.dns}
                    onChange={(e) => {
                      updateWireGuard("dns", e.target.value);
                    }}
                    placeholder={t("vpns.form.dnsPlaceholder")}
                    disabled={disabled}
                  />
                </div>

                <div className="grid gap-2">
                  <Label htmlFor="wg-mtu">{t("vpns.form.mtuOptional")}</Label>
                  <Input
                    id="wg-mtu"
                    type="number"
                    value={wireGuardForm.mtu}
                    onChange={(e) => {
                      updateWireGuard("mtu", e.target.value);
                    }}
                    placeholder={t("vpns.form.mtuPlaceholder")}
                    disabled={disabled}
                  />
                </div>
              </div>

              <div className="grid gap-2">
                <Label htmlFor="wg-peer-public-key">
                  {t("vpns.form.peerPublicKey")}
                </Label>
                <Input
                  id="wg-peer-public-key"
                  value={wireGuardForm.peerPublicKey}
                  onChange={(e) => {
                    updateWireGuard("peerPublicKey", e.target.value);
                  }}
                  placeholder={t("vpns.form.peerPublicKeyPlaceholder")}
                  disabled={disabled}
                />
              </div>

              <div className="grid gap-2">
                <Label htmlFor="wg-peer-endpoint">
                  {t("vpns.form.peerEndpoint")}
                </Label>
                <Input
                  id="wg-peer-endpoint"
                  value={wireGuardForm.peerEndpoint}
                  onChange={(e) => {
                    updateWireGuard("peerEndpoint", e.target.value);
                  }}
                  placeholder={t("vpns.form.peerEndpointPlaceholder")}
                  disabled={disabled}
                />
              </div>

              <div className="grid gap-2">
                <Label htmlFor="wg-allowed-ips">
                  {t("vpns.form.allowedIps")}
                </Label>
                <Input
                  id="wg-allowed-ips"
                  value={wireGuardForm.allowedIps}
                  onChange={(e) => {
                    updateWireGuard("allowedIps", e.target.value);
                  }}
                  placeholder={t("vpns.form.allowedIpsPlaceholder")}
                  disabled={disabled}
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="grid gap-2">
                  <Label htmlFor="wg-keepalive">
                    {t("vpns.form.keepaliveOptional")}
                  </Label>
                  <Input
                    id="wg-keepalive"
                    type="number"
                    value={wireGuardForm.persistentKeepalive}
                    onChange={(e) => {
                      updateWireGuard("persistentKeepalive", e.target.value);
                    }}
                    placeholder={t("vpns.form.keepalivePlaceholder")}
                    disabled={disabled}
                  />
                </div>

                <div className="grid gap-2">
                  <Label htmlFor="wg-preshared-key">
                    {t("vpns.form.presharedKeyOptional")}
                  </Label>
                  <Input
                    id="wg-preshared-key"
                    value={wireGuardForm.presharedKey}
                    onChange={(e) => {
                      updateWireGuard("presharedKey", e.target.value);
                    }}
                    placeholder={t("vpns.form.presharedKeyPlaceholder")}
                    disabled={disabled}
                  />
                </div>
              </div>
            </>
          )}
        </div>
      </ScrollArea>

      <DialogFooter>
        <RippleButton
          variant="outline"
          onClick={handleClose}
          disabled={isSubmitting}
        >
          {t("common.buttons.cancel")}
        </RippleButton>
        <LoadingButton
          isLoading={isSubmitting}
          disabled={loadingFields}
          onClick={() =>
            void (kind === "link"
              ? submitLink()
              : kind === "local"
                ? submitLocal()
                : submitWireGuard())
          }
        >
          {editingVpn
            ? t("vpns.form.updateButton")
            : t("vpns.form.createButton")}
        </LoadingButton>
      </DialogFooter>
    </>
  );
}
